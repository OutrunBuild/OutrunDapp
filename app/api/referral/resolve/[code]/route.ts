import {
  AirdropRateLimitBackendError,
  checkAirdropRateLimitPairAsync,
  positiveIntFromEnv,
} from '@/lib/airdrop/rate-limit';
import { resolveAirdropCallerKey, resolveAirdropRequestId } from '@/lib/airdrop/route';
import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';
import { lookupReferralCode, ReferralServerError } from '@/lib/referral/server';
import { parseReferralShortCode } from '@/lib/web3/referral-storage';

export const dynamic = 'force-dynamic';

const DEFAULT_RESOLVE_IP_MAX = 120;
const DEFAULT_RESOLVE_GLOBAL_MAX = 2_400;
const DEFAULT_WINDOW_MS = 60_000;

export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  const requestId = resolveAirdropRequestId(request);
  const clientIp = resolveAirdropCallerKey(request);
  const { code: rawCode } = await context.params;
  const code = parseReferralShortCode(rawCode);
  if (!code) {
    return Response.json(
      { error: { code: 'INVALID_REQUEST', message: 'Invalid referral short code' }, requestId },
      { status: 400, headers: { 'Cache-Control': 'no-store', 'x-request-id': requestId } },
    );
  }

  try {
    const windowMs = positiveIntFromEnv(
      process.env.REFERRAL_PROXY_RATE_WINDOW_MS,
      DEFAULT_WINDOW_MS,
    );
    const max = positiveIntFromEnv(
      process.env.REFERRAL_PROXY_READ_RATE_LIMIT_MAX,
      DEFAULT_RESOLVE_IP_MAX,
    );
    const globalMax = positiveIntFromEnv(
      process.env.REFERRAL_PROXY_READ_GLOBAL_RATE_LIMIT_MAX,
      DEFAULT_RESOLVE_GLOBAL_MAX,
    );
    try {
      const decision = await checkAirdropRateLimitPairAsync(
        `referral:resolve:ip:${clientIp}`,
        'referral:global:read',
        { max, windowMs, globalMax },
      );
      if (!decision.allowed) {
        return Response.json(
          { error: { code: 'RATE_LIMITED', message: 'Too many requests' }, requestId },
          {
            status: 429,
            headers: {
              'Cache-Control': 'no-store',
              'Retry-After': String(decision.retryAfterSeconds),
              'x-request-id': requestId,
            },
          },
        );
      }
    } catch (rateErr) {
      if (!(rateErr instanceof AirdropRateLimitBackendError)) throw rateErr;
    }

    const found = await lookupReferralCode(code, { requestId, clientIp });
    if (!found) {
      return Response.json(
        { error: { code: 'NOT_FOUND', message: 'Referral short code not found' }, requestId },
        { status: 404, headers: { 'Cache-Control': 'no-store', 'x-request-id': requestId } },
      );
    }

    return Response.json(
      { code: found.code, address: found.address },
      {
        status: 200,
        headers: {
          'Cache-Control': 'public, max-age=3600',
          'x-request-id': requestId,
        },
      },
    );
  } catch (error) {
    const status = error instanceof ReferralServerError ? error.status : 503;
    const codeName = error instanceof ReferralServerError ? error.code : 'SERVICE_UNAVAILABLE';
    const message =
      error instanceof ReferralServerError ? error.message : 'Referral service unavailable';
    return Response.json(
      { error: { code: codeName, message }, requestId },
      { status, headers: { 'Cache-Control': 'no-store', 'x-request-id': requestId } },
    );
  }
}
