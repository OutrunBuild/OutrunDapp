import 'server-only';

type Bucket = { start: number; count: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;
const DEFAULT_PER_IP_MAX = 60;
export const DEFAULT_GLOBAL_MAX = 1200;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_REDIS_TIMEOUT_MS = 2_000;

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '[::1]';
}

export class AirdropRateLimitBackendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AirdropRateLimitBackendError';
  }
}

const ATOMIC_FIXED_WINDOW_LUA = `
local key = KEYS[1]
local maxv = tonumber(ARGV[1])
local win = tonumber(ARGV[2])
local cur = tonumber(redis.call('GET', key) or '0')
if cur + 1 > maxv then
  local ttl = tonumber(redis.call('PTTL', key))
  if ttl < 1 then ttl = win end
  return {0, math.ceil(ttl / 1000)}
end
local nextv = redis.call('INCR', key)
if nextv == 1 then
  redis.call('PEXPIRE', key, win)
end
return {1, 0}
`;

// One EVAL for the per-IP and global buckets, in the same order the two-call path used:
// a rejected IP never touches the global bucket, while a global rejection keeps the IP
// count already incremented. Both keys carry the same {airdrop} hash tag for cluster EVAL.
const ATOMIC_PAIR_FIXED_WINDOW_LUA = `
local ipKey = KEYS[1]
local globalKey = KEYS[2]
local ipMax = tonumber(ARGV[1])
local globalMax = tonumber(ARGV[2])
local win = tonumber(ARGV[3])
local ipCur = tonumber(redis.call('GET', ipKey) or '0')
if ipCur + 1 > ipMax then
  local ttl = tonumber(redis.call('PTTL', ipKey))
  if ttl < 1 then ttl = win end
  return {0, math.ceil(ttl / 1000)}
end
local ipNext = redis.call('INCR', ipKey)
if ipNext == 1 then redis.call('PEXPIRE', ipKey, win) end
local globalCur = tonumber(redis.call('GET', globalKey) or '0')
if globalCur + 1 > globalMax then
  local ttl = tonumber(redis.call('PTTL', globalKey))
  if ttl < 1 then ttl = win end
  return {0, math.ceil(ttl / 1000)}
end
local globalNext = redis.call('INCR', globalKey)
if globalNext == 1 then redis.call('PEXPIRE', globalKey, win) end
return {1, 0}
`;

function prune(timestamp: number, windowMs: number): void {
  // Map order follows bucket start time because a window reset deletes and re-inserts the key.
  // Expired buckets therefore form a prefix: drop it in O(expired), then evict one oldest active
  // bucket if the table is still at capacity. This is O(1) amortized under an IP flood, whereas
  // scanning every active bucket per new key was O(N^2).
  for (const [key, bucket] of buckets) {
    if (timestamp - bucket.start < windowMs) break;
    buckets.delete(key);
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

function readRateLimitEnvLimits(): { max: number; windowMs: number } {
  return {
    max: positiveIntFromEnv(process.env.AIRDROP_PROXY_RATE_LIMIT_MAX, DEFAULT_PER_IP_MAX),
    windowMs: positiveIntFromEnv(process.env.AIRDROP_PROXY_RATE_WINDOW_MS, DEFAULT_WINDOW_MS),
  };
}

export interface RateLimitOptions {
  max?: number;
  windowMs?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export function checkAirdropRateLimit(
  key: string,
  options: RateLimitOptions = {},
): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const { max: envMax, windowMs: envWindowMs } = readRateLimitEnvLimits();
  const max = positiveFinite(options.max, envMax);
  const windowMs = positiveFinite(options.windowMs, envWindowMs);
  const now = options.now ?? (() => Date.now());
  const timestamp = now();
  const normalizedKey = key.length > 200 ? key.slice(0, 200) : key;
  const current = buckets.get(normalizedKey);
  if (current === undefined && buckets.size >= MAX_BUCKETS) prune(timestamp, windowMs);
  if (current === undefined || timestamp - current.start >= windowMs) {
    // Re-insert on window reset so Map iteration order tracks bucket start time for O(1) eviction.
    if (current !== undefined) buckets.delete(normalizedKey);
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

type RedisRestConfig = {
  url: string;
  token: string;
  fetchImpl: typeof fetch;
};

function resolveRedisRest(options: RateLimitOptions): RedisRestConfig | null {
  const redisUrl = process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL?.trim() ?? '';
  const redisToken = process.env.AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN?.trim() ?? '';
  if (redisUrl.length === 0 && redisToken.length === 0) {
    return null;
  }
  if (redisUrl.length === 0 || redisToken.length === 0) {
    throw new AirdropRateLimitBackendError('Incomplete Redis rate limit configuration');
  }
  let parsedRedisUrl: URL;
  try {
    parsedRedisUrl = new URL(redisUrl);
  } catch {
    throw new AirdropRateLimitBackendError('Redis rate limit store URL is invalid');
  }
  if (
    parsedRedisUrl.protocol !== 'https:' &&
    !(parsedRedisUrl.protocol === 'http:' && isLoopbackHostname(parsedRedisUrl.hostname))
  ) {
    throw new AirdropRateLimitBackendError(
      'Redis rate limit store must use HTTPS unless it targets loopback',
    );
  }
  return { url: redisUrl, token: redisToken, fetchImpl: options.fetchImpl ?? fetch };
}

function normalizeRedisKey(key: string): string {
  // {airdrop} keeps the per-IP and global keys in one Redis Cluster slot so one EVAL can
  // operate on both.
  return `outrun:dapp:rl:{airdrop}:${key.length > 200 ? key.slice(0, 200) : key}`;
}

async function runRedisEval(
  config: RedisRestConfig,
  script: string,
  keys: string[],
  args: string[],
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  let response: Response;
  try {
    response = await config.fetchImpl(config.url.replace(/\/+$/, ''), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(['EVAL', script, keys.length, ...keys, ...args]),
      cache: 'no-store',
      signal: AbortSignal.timeout(DEFAULT_REDIS_TIMEOUT_MS),
    });
  } catch {
    throw new AirdropRateLimitBackendError('Redis rate limit store request failed');
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new AirdropRateLimitBackendError('Redis rate limit store returned invalid JSON');
  }
  if (!response.ok || body === null || typeof body !== 'object' || 'error' in body) {
    throw new AirdropRateLimitBackendError('Redis rate limit store rejected command');
  }
  const result = (body as { result?: unknown }).result;
  if (!Array.isArray(result) || result.length < 2) {
    throw new AirdropRateLimitBackendError('Redis rate limit store returned unexpected result');
  }
  const allowed = Number(result[0]) === 1;
  const retryAfter = Number(result[1]);
  return {
    allowed,
    retryAfterSeconds: allowed ? 0 : Math.max(1, Number.isFinite(retryAfter) ? retryAfter : 1),
  };
}

export async function checkAirdropRateLimitAsync(
  key: string,
  options: RateLimitOptions = {},
): Promise<{
  allowed: boolean;
  retryAfterSeconds: number;
}> {
  const config = resolveRedisRest(options);
  if (config == null) return checkAirdropRateLimit(key, options);
  const { max: envMax, windowMs: envWindowMs } = readRateLimitEnvLimits();
  const max = Math.ceil(positiveFinite(options.max, envMax));
  const windowMs = Math.ceil(positiveFinite(options.windowMs, envWindowMs));
  return runRedisEval(
    config,
    ATOMIC_FIXED_WINDOW_LUA,
    [normalizeRedisKey(key)],
    [String(max), String(windowMs)],
  );
}

/** Per-IP + global buckets in one Redis command (or one local pair without Redis). */
export async function checkAirdropRateLimitPairAsync(
  ipKey: string,
  globalKey: string,
  options: RateLimitOptions & { globalMax?: number } = {},
): Promise<{
  allowed: boolean;
  retryAfterSeconds: number;
}> {
  const { max: envMax, windowMs: envWindowMs } = readRateLimitEnvLimits();
  const max = Math.ceil(positiveFinite(options.max, envMax));
  const windowMs = Math.ceil(positiveFinite(options.windowMs, envWindowMs));
  const globalMax = Math.ceil(
    positiveFinite(
      options.globalMax,
      positiveIntFromEnv(process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX, DEFAULT_GLOBAL_MAX),
    ),
  );
  const config = resolveRedisRest(options);
  if (config == null) {
    const perIp = checkAirdropRateLimit(ipKey, { ...options, max, windowMs });
    if (!perIp.allowed) return perIp;
    return checkAirdropRateLimit(globalKey, { ...options, max: globalMax, windowMs });
  }
  return runRedisEval(
    config,
    ATOMIC_PAIR_FIXED_WINDOW_LUA,
    [normalizeRedisKey(ipKey), normalizeRedisKey(globalKey)],
    [String(max), String(globalMax), String(windowMs)],
  );
}

export function resetAirdropRateLimit(): void {
  buckets.clear();
}
