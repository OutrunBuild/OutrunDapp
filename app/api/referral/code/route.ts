import { z } from 'zod';

import {
  AirdropRateLimitBackendError,
  checkAirdropRateLimitPairAsync,
  positiveIntFromEnv,
} from '@/lib/airdrop/rate-limit';
import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';
import { resolveAirdropCallerKey, resolveAirdropRequestId } from '@/lib/airdrop/route';
import {
  createAccountReferralCode,
  lookupAccountReferralCode,
  ReferralServerError,
} from '@/lib/referral/server';

export const dynamic = 'force-dynamic';

const DEFAULT_WRITE_IP_MAX = 20;
const DEFAULT_WRITE_GLOBAL_MAX = 600;
const DEFAULT_READ_IP_MAX = 120;
const DEFAULT_READ_GLOBAL_MAX = 1_200;
const DEFAULT_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 16 * 1024;

const createBodySchema = z.object({
  account: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  appDomain: z.string().min(1).max(255),
  chainId: z.number().int().positive(),
  action: z.literal('CREATE_REFERRAL_CODE'),
  nonce: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  deadline: z.number().int().positive(),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});

function errorResponse(error: ReferralServerError): Response {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store',
    'x-request-id': error.requestId,
  };
  if (error.retryAfter !== undefined) {
    headers['Retry-After'] = String(error.retryAfter);
  }
  return Response.json(
    {
      error: {
        code: error.code,
        message: error.message,
      },
      requestId: error.requestId,
    },
    { status: error.status, headers },
  );
}

async function enforceReferralRateLimit(
  request: Request,
  kind: 'read' | 'write',
  requestId: string,
): Promise<void> {
  const callerKey = resolveAirdropCallerKey(request);
  const windowMs = positiveIntFromEnv(process.env.REFERRAL_PROXY_RATE_WINDOW_MS, DEFAULT_WINDOW_MS);
  const max =
    kind === 'write'
      ? positiveIntFromEnv(process.env.REFERRAL_PROXY_WRITE_RATE_LIMIT_MAX, DEFAULT_WRITE_IP_MAX)
      : positiveIntFromEnv(process.env.REFERRAL_PROXY_READ_RATE_LIMIT_MAX, DEFAULT_READ_IP_MAX);
  const globalMax =
    kind === 'write'
      ? positiveIntFromEnv(
          process.env.REFERRAL_PROXY_WRITE_GLOBAL_RATE_LIMIT_MAX,
          DEFAULT_WRITE_GLOBAL_MAX,
        )
      : positiveIntFromEnv(
          process.env.REFERRAL_PROXY_READ_GLOBAL_RATE_LIMIT_MAX,
          DEFAULT_READ_GLOBAL_MAX,
        );
  try {
    const decision = await checkAirdropRateLimitPairAsync(
      `referral:${kind}:ip:${callerKey}`,
      `referral:global:${kind}`,
      { max, windowMs, globalMax },
    );
    if (!decision.allowed) {
      throw new ReferralServerError(
        'RATE_LIMITED',
        429,
        'Too many requests',
        requestId,
        decision.retryAfterSeconds,
      );
    }
  } catch (error) {
    if (error instanceof ReferralServerError) throw error;
    if (error instanceof AirdropRateLimitBackendError) {
      if (kind === 'write') {
        throw new ReferralServerError(
          'RATE_LIMIT_UNAVAILABLE',
          503,
          'Rate limit backend unavailable',
          requestId,
        );
      }
      // Reads degrade open if Redis is temporarily unavailable; writes fail closed.
      return;
    }
    throw error;
  }
}

export async function GET(request: Request) {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  const requestId = resolveAirdropRequestId(request);
  const clientIp = resolveAirdropCallerKey(request);
  try {
    await enforceReferralRateLimit(request, 'read', requestId);
    const { searchParams } = new URL(request.url);
    const address = searchParams.get('address') ?? '';
    const result = await lookupAccountReferralCode(address, { requestId, clientIp });
    return Response.json(result, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        'x-request-id': requestId,
      },
    });
  } catch (error) {
    if (error instanceof ReferralServerError) return errorResponse(error);
    return errorResponse(
      new ReferralServerError(
        'SERVICE_UNAVAILABLE',
        503,
        'Referral service unavailable',
        requestId,
      ),
    );
  }
}

export async function POST(request: Request) {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  const requestId = resolveAirdropRequestId(request);
  const clientIp = resolveAirdropCallerKey(request);
  try {
    await enforceReferralRateLimit(request, 'write', requestId);
    const declared = Number(request.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      throw new ReferralServerError('INVALID_REQUEST', 413, 'Request body too large', requestId);
    }
    const rawText = await request.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_BODY_BYTES) {
      throw new ReferralServerError('INVALID_REQUEST', 413, 'Request body too large', requestId);
    }
    let body: unknown;
    try {
      body = rawText.trim().length > 0 ? JSON.parse(rawText) : null;
    } catch {
      throw new ReferralServerError('INVALID_REQUEST', 400, 'Invalid JSON body', requestId);
    }
    const parsed = createBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new ReferralServerError(
        'INVALID_REQUEST',
        400,
        'Invalid referral code request payload',
        requestId,
      );
    }
    const { status, result } = await createAccountReferralCode(parsed.data, {
      requestId,
      clientIp,
    });
    return Response.json(result, {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'x-request-id': requestId,
      },
    });
  } catch (error) {
    if (error instanceof ReferralServerError) return errorResponse(error);
    return errorResponse(
      new ReferralServerError(
        'SERVICE_UNAVAILABLE',
        503,
        'Referral service unavailable',
        requestId,
      ),
    );
  }
}
