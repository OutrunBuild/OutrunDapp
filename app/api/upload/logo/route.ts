import { resolveAirdropCallerKey } from '@/lib/airdrop/route';
import {
  AirdropRateLimitBackendError,
  checkAirdropRateLimitPairAsync,
  positiveIntFromEnv,
} from '@/lib/airdrop/rate-limit';
import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';
import { detectLogoImageFormat, LOGO_UPLOAD_MAX_BYTES } from '@/lib/storage/logo';
import { storeLogoObject } from '@/lib/storage/r2-logo-store';

export const dynamic = 'force-dynamic';

const DEFAULT_PER_IP_MAX = 30;
const DEFAULT_GLOBAL_MAX = 600;
const DEFAULT_WINDOW_MS = 60_000;

function jsonError(error: string, status: number, retryAfter?: number): Response {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  if (retryAfter !== undefined) headers['Retry-After'] = String(retryAfter);
  return Response.json({ error }, { status, headers });
}

async function enforceLogoUploadRateLimit(
  request: Request,
): Promise<{ ok: true } | { ok: false; response: Response }> {
  const callerKey = resolveAirdropCallerKey(request);
  const max = positiveIntFromEnv(process.env.LOGO_UPLOAD_RATE_LIMIT_MAX, DEFAULT_PER_IP_MAX);
  const windowMs = positiveIntFromEnv(process.env.LOGO_UPLOAD_RATE_WINDOW_MS, DEFAULT_WINDOW_MS);
  const globalMax = positiveIntFromEnv(
    process.env.LOGO_UPLOAD_GLOBAL_RATE_LIMIT_MAX,
    DEFAULT_GLOBAL_MAX,
  );
  try {
    const limited = await checkAirdropRateLimitPairAsync(
      `logo-upload:ip:${callerKey}`,
      'logo-upload:global',
      { max, windowMs, globalMax },
    );
    if (!limited.allowed) {
      return { ok: false, response: jsonError('rate_limited', 429, limited.retryAfterSeconds) };
    }
    return { ok: true };
  } catch (error) {
    // Writes fail closed when the shared rate-limit backend is unavailable: an open upload relay
    // would let anyone fill the bucket.
    if (error instanceof AirdropRateLimitBackendError) {
      return { ok: false, response: jsonError('storage_unavailable', 503) };
    }
    throw error;
  }
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  const body = request.body;
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Token-logo upload relay for /memeverse/launch: validates the image bytes, stores them in R2
 * under a content hash, and returns the HTTPS URL that rides the registration `uri`.
 */
export async function POST(request: Request) {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  const rateLimit = await enforceLogoUploadRateLimit(request);
  if (!rateLimit.ok) return rateLimit.response;
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > LOGO_UPLOAD_MAX_BYTES) {
    return jsonError('too_large', 413);
  }
  const bytes = await readBoundedBody(request, LOGO_UPLOAD_MAX_BYTES);
  if (bytes === null) return jsonError('too_large', 413);
  if (bytes.byteLength === 0) return jsonError('empty', 400);
  const format = detectLogoImageFormat(bytes);
  if (!format) return jsonError('unsupported_type', 415);
  const stored = await storeLogoObject({ bytes, format });
  if (stored.status === 'unconfigured') return jsonError('storage_unavailable', 503);
  if (stored.status === 'upstream-error') return jsonError('storage_unavailable', 502);
  return Response.json({ url: stored.url }, { headers: { 'Cache-Control': 'no-store' } });
}
