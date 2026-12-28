import 'server-only';

type Bucket = { start: number; count: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

function prune(timestamp: number, windowMs: number): void {
  for (const [key, bucket] of buckets) {
    if (timestamp - bucket.start >= windowMs) buckets.delete(key);
  }
  while (buckets.size >= MAX_BUCKETS) {
    const oldest = buckets.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

/** Parse a strictly positive base-10 integer env string; malformed/zero/negative values fall back. */
export function positiveIntFromEnv(raw: string | undefined, fallback: number): number {
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function positiveFinite(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

export interface RateLimitOptions {
  max?: number;
  windowMs?: number;
  now?: () => number;
}

export function checkAirdropRateLimit(
  key: string,
  options: RateLimitOptions = {},
): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const envMax = positiveIntFromEnv(process.env.AIRDROP_PROXY_RATE_LIMIT_MAX, 120);
  const envWindowMs = positiveIntFromEnv(process.env.AIRDROP_PROXY_RATE_WINDOW_MS, 60_000);
  const max = positiveFinite(options.max, envMax);
  const windowMs = positiveFinite(options.windowMs, envWindowMs);
  const now = options.now ?? (() => Date.now());
  const timestamp = now();
  const normalizedKey = key.length > 200 ? key.slice(0, 200) : key;
  const current = buckets.get(normalizedKey);
  if (current === undefined && buckets.size >= MAX_BUCKETS) prune(timestamp, windowMs);
  if (current === undefined || timestamp - current.start >= windowMs) {
    buckets.set(normalizedKey, { start: timestamp, count: 1 });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (current.count >= max) {
    const remainingMs = current.start + windowMs - timestamp;
    const seconds = Math.ceil(remainingMs / 1000);
    return {
      allowed: false,
      retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 1,
    };
  }
  current.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export function resetAirdropRateLimit(): void {
  buckets.clear();
}
