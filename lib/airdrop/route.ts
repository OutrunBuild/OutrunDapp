import 'server-only';

import { AirdropServerError, airdropErrorResponse } from './server';
import { checkAirdropRateLimit, positiveIntFromEnv } from './rate-limit';

const MAX_BODY_BYTES = 64 * 1024;

function invalidRequest(message: string): AirdropServerError {
  return new AirdropServerError('INVALID_REQUEST', 400, message);
}

/**
 * Resolve the trusted client address from proxy headers. The right-most entries are written by
 * the closest trusted proxies, so take the hop-count-th entry from the right to stop a client
 * from spoofing the left-most x-forwarded-for value.
 */
function resolveCallerKey(request: Request): string {
  const hops = positiveIntFromEnv(process.env.AIRDROP_TRUSTED_PROXY_HOPS, 1);
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded !== null) {
    const parts = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length > 0) {
      const index = Math.max(0, parts.length - hops);
      return parts[index] ?? parts[parts.length - 1]!;
    }
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp !== undefined && realIp.length > 0) return realIp;
  return 'unknown';
}

export function enforceAirdropRateLimit(request: Request, scope: string): void {
  const callerKey = resolveCallerKey(request);
  const scoped = checkAirdropRateLimit(`airdrop:${scope}:${callerKey}`);
  if (!scoped.allowed) {
    throw new AirdropServerError('RATE_LIMITED', 429, 'Too many requests', undefined, {
      retryAfter: scoped.retryAfterSeconds,
    });
  }
  const globalMax = positiveIntFromEnv(process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX, 6000);
  const global = checkAirdropRateLimit('airdrop:global', { max: globalMax });
  if (!global.allowed) {
    throw new AirdropServerError('RATE_LIMITED', 429, 'Too many requests', undefined, {
      retryAfter: global.retryAfterSeconds,
    });
  }
}

export function airdropJsonResponse(
  payload: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return Response.json(payload, {
    status,
    headers: { 'cache-control': 'no-store', ...headers },
  });
}

export function airdropErrorJson(error: unknown): Response {
  const result = airdropErrorResponse(error);
  return airdropJsonResponse(result.body, result.status, result.headers ?? {});
}

export async function readAirdropJsonBody(request: Request): Promise<unknown> {
  const mediaType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mediaType !== 'application/json') {
    throw invalidRequest('Content type must be application/json');
  }
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const length = Number(contentLength);
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
      throw invalidRequest('Request body is too large');
    }
  }
  const body = request.body;
  if (body === null) {
    throw invalidRequest('Request body is required');
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw invalidRequest('Request body is too large');
        }
        text += decoder.decode(value, { stream: true });
      }
    }
    text += decoder.decode();
  } catch (error) {
    if (error instanceof AirdropServerError) throw error;
    throw invalidRequest('Invalid request body');
  }
  if (text.trim().length === 0) {
    throw invalidRequest('Request body is required');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw invalidRequest('Invalid JSON body');
  }
}
