import 'server-only';

import { randomUUID } from 'node:crypto';

import { AirdropServerError, airdropErrorResponse } from './server';
import {
  AirdropRateLimitBackendError,
  checkAirdropRateLimitPairAsync,
  checkAirdropRateLimit,
  DEFAULT_GLOBAL_MAX,
  positiveIntFromEnv,
} from './rate-limit';

const MAX_BODY_BYTES = 64 * 1024;
const REQUEST_ID_RE = /^[a-zA-Z0-9._-]{8,128}$/;

function invalidRequest(message: string, requestId?: string): AirdropServerError {
  return new AirdropServerError('INVALID_REQUEST', 400, message, requestId);
}

export function resolveAirdropRequestId(request: Request): string {
  const raw = request.headers.get('x-request-id')?.trim();
  if (raw !== undefined && REQUEST_ID_RE.test(raw)) return raw;
  return randomUUID();
}

/**
 * Resolve the trusted client address from proxy headers. The right-most entries are written by
 * the closest trusted proxies, so take the hop-count-th entry from the right to stop a client
 * from spoofing the left-most x-forwarded-for value.
 */
export function resolveAirdropCallerKey(request: Request): string {
  if (process.env.AIRDROP_TRUST_CLOUDFLARE?.trim() === 'true') {
    const cfIp = request.headers.get('cf-connecting-ip')?.trim();
    if (cfIp !== undefined && cfIp.length > 0) return cfIp;
  }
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

export interface EnforceRateLimitOptions {
  isWrite?: boolean;
  requestId?: string;
}

export async function enforceAirdropRateLimit(
  request: Request,
  options: EnforceRateLimitOptions = {},
): Promise<void> {
  const callerKey = resolveAirdropCallerKey(request);
  const globalMax = positiveIntFromEnv(
    process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX,
    DEFAULT_GLOBAL_MAX,
  );
  const globalKey = options.isWrite === true ? 'airdrop:global:write' : 'airdrop:global:read';
  const requestId = options.requestId ?? resolveAirdropRequestId(request);
  const runPair = async (
    check: (
      key: string,
      opts?: { max?: number },
    ) =>
      | { allowed: boolean; retryAfterSeconds: number }
      | Promise<{ allowed: boolean; retryAfterSeconds: number }>,
  ): Promise<void> => {
    const perIp = await check(`airdrop:ip:${callerKey}`);
    if (!perIp.allowed) {
      throw new AirdropServerError('RATE_LIMITED', 429, 'Too many requests', requestId, {
        retryAfter: perIp.retryAfterSeconds,
      });
    }
    const global = await check(globalKey, { max: globalMax });
    if (!global.allowed) {
      throw new AirdropServerError('RATE_LIMITED', 429, 'Too many requests', requestId, {
        retryAfter: global.retryAfterSeconds,
      });
    }
  };
  try {
    const limited = await checkAirdropRateLimitPairAsync(`airdrop:ip:${callerKey}`, globalKey, {
      globalMax,
    });
    if (!limited.allowed) {
      throw new AirdropServerError('RATE_LIMITED', 429, 'Too many requests', requestId, {
        retryAfter: limited.retryAfterSeconds,
      });
    }
  } catch (error) {
    if (error instanceof AirdropRateLimitBackendError) {
      if (options.isWrite === true) {
        throw new AirdropServerError(
          'RPC_UNAVAILABLE',
          503,
          'Rate limit backend unavailable',
          requestId,
        );
      }
      await runPair(checkAirdropRateLimit);
      return;
    }
    throw error;
  }
}

export function airdropJsonResponse(
  payload: unknown,
  status = 200,
  headers: Record<string, string> = {},
  requestId?: string,
): Response {
  return Response.json(payload, {
    status,
    headers: {
      'cache-control': 'no-store',
      ...(requestId === undefined ? {} : { 'x-request-id': requestId }),
      ...headers,
    },
  });
}

export function airdropErrorJson(error: unknown, requestId?: string): Response {
  const result = airdropErrorResponse(error, requestId);
  return airdropJsonResponse(result.body, result.status, result.headers ?? {}, result.requestId);
}

export async function readAirdropJsonBody(request: Request, requestId?: string): Promise<unknown> {
  const mediaType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mediaType !== 'application/json') {
    throw invalidRequest('Content type must be application/json', requestId);
  }
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const length = Number(contentLength);
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
      throw invalidRequest('Request body is too large', requestId);
    }
  }
  const body = request.body;
  if (body === null) {
    throw invalidRequest('Request body is required', requestId);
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
          throw invalidRequest('Request body is too large', requestId);
        }
        text += decoder.decode(value, { stream: true });
      }
    }
    text += decoder.decode();
  } catch (error) {
    if (error instanceof AirdropServerError) throw error;
    throw invalidRequest('Invalid request body', requestId);
  }
  if (text.trim().length === 0) {
    throw invalidRequest('Request body is required', requestId);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw invalidRequest('Invalid JSON body', requestId);
  }
}
