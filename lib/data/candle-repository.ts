import 'server-only';

import type { Pool } from 'pg';
import { formatUnits } from 'viem';

import type { Candle, CandleGranularity } from './domain';
import { LruMap } from './lru-map';
import { readOnlyPoolOptions } from './metrics-repository';

export const CANDLE_GRANULARITIES: readonly CandleGranularity[] = [
  '1m',
  '5m',
  '15m',
  '1h',
  '4h',
  '1d',
  '1w',
] as const;

export const CANDLE_STEP_SECONDS: Readonly<Record<CandleGranularity, number>> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3_600,
  '4h': 14_400,
  '1d': 86_400,
  '1w': 604_800,
};

export type CandlePageResult = {
  candles: Candle[];
  hasMore: boolean;
  indexedThroughTs: number | null;
  source: 'db' | 'empty';
};

export type CandleQueryInput = {
  chainId: number;
  verseId: string;
  granularity: CandleGranularity;
  before?: number;
  limit?: number;
};

export function isCandleGranularity(value: string): value is CandleGranularity {
  return (CANDLE_GRANULARITIES as readonly string[]).includes(value);
}

/** Canonical page-size ladder so arbitrary `limit` values cannot bust the cache. */
const CANONICAL_LIMITS = [60, 120, 240, 300, 500] as const;

export function normalizeCandleLimit(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return 240;
  const clamped = Math.max(1, Math.min(500, Math.floor(raw)));
  for (const tier of CANONICAL_LIMITS) {
    if (clamped <= tier) return tier;
  }
  return 500;
}

/** Floor `before` onto the granularity's UTC bucket grid so `date_bin` never truncates a partial bin. */
export function alignBeforeToStep(
  before: number | undefined,
  granularity: CandleGranularity,
): number | undefined {
  if (before === undefined || !Number.isFinite(before) || before <= 0) return undefined;
  const step = CANDLE_STEP_SECONDS[granularity];
  const aligned = Math.floor(Math.floor(before) / step) * step;
  return aligned > 0 ? aligned : undefined;
}

/**
 * Pick an initial default granularity based on main-pool age:
 * - < 6h: 1m (captures the 15m opening fee-decay game and early discovery)
 * - 6h .. 3d: 15m
 * - > 3d or unknown: 1h
 */
export function pickDefaultGranularity(poolAgeSeconds: number | null): CandleGranularity {
  if (poolAgeSeconds == null || !Number.isFinite(poolAgeSeconds) || poolAgeSeconds < 0) {
    return '1h';
  }
  if (poolAgeSeconds < 6 * 3_600) return '1m';
  if (poolAgeSeconds < 3 * 86_400) return '15m';
  return '1h';
}

type CandleGlobal = typeof globalThis & { __outrunMetricsPool?: Pool };

async function getSharedReadOnlyPool(): Promise<Pool | null> {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  const scope = globalThis as CandleGlobal;
  if (!scope.__outrunMetricsPool) {
    try {
      const { Pool: PgPool } = await import('pg');
      const pool = new PgPool(readOnlyPoolOptions(url));
      pool.on('error', () => {});
      scope.__outrunMetricsPool = pool;
    } catch {
      return null;
    }
  }
  return scope.__outrunMetricsPool;
}

type CacheEntry = {
  value: CandlePageResult;
  expiresAt: number;
};

type SyncStateEntry = {
  value: number | null;
  expiresAt: number;
};

const CACHE_MAX = 256;
const SYNC_STATE_CACHE_MAX = 64;
const FINE_TTL_MS = 15_000;
const COARSE_TTL_MS = 60_000;
const HISTORICAL_TTL_MS = 300_000;
const SYNC_STATE_TTL_MS = 15_000;

let cacheGeneration = 0;
const candleCache = new LruMap<string, CacheEntry>(CACHE_MAX);
const inflight = new Map<string, Promise<CandlePageResult>>();
const syncStateCache = new LruMap<number, SyncStateEntry>(SYNC_STATE_CACHE_MAX);
const syncStateInflight = new Map<number, Promise<number | null>>();

export function clearCandleCache(): void {
  cacheGeneration += 1;
  candleCache.clear();
  inflight.clear();
  syncStateCache.clear();
  syncStateInflight.clear();
}

function cacheTtlFor(
  granularity: CandleGranularity,
  alignedBefore: number | undefined,
  result: CandlePageResult,
): number {
  const stepSec = CANDLE_STEP_SECONDS[granularity];
  if (
    alignedBefore !== undefined &&
    result.candles.length > 0 &&
    result.indexedThroughTs !== null &&
    alignedBefore < result.indexedThroughTs - stepSec
  ) {
    return HISTORICAL_TTL_MS;
  }
  return granularity === '1m' || granularity === '5m' || granularity === '15m'
    ? FINE_TTL_MS
    : COARSE_TTL_MS;
}

function putCache(key: string, value: CandlePageResult, ttlMs: number): void {
  candleCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

async function getIndexedThroughTs(pool: Pool, chainId: number): Promise<number | null> {
  const cached = syncStateCache.get(chainId);
  if (cached) {
    if (Date.now() < cached.expiresAt) return cached.value;
    syncStateCache.delete(chainId);
  }

  const pending = syncStateInflight.get(chainId);
  if (pending) return pending;

  const generation = cacheGeneration;
  const promise = pool
    .query<{ last_swap_ts: string }>(
      'SELECT last_swap_ts::text AS last_swap_ts FROM candle_sync_state WHERE chain_id = $1',
      [chainId],
    )
    .then((syncRes) => {
      const rawSyncTs = syncRes.rows[0]?.last_swap_ts;
      const indexedThroughTs =
        rawSyncTs !== undefined && Number.isFinite(Number(rawSyncTs)) && Number(rawSyncTs) > 0
          ? Number(rawSyncTs)
          : null;
      if (generation === cacheGeneration) {
        syncStateCache.set(chainId, {
          value: indexedThroughTs,
          expiresAt: Date.now() + SYNC_STATE_TTL_MS,
        });
      }
      return indexedThroughTs;
    })
    .finally(() => {
      if (generation === cacheGeneration) {
        syncStateInflight.delete(chainId);
      }
    });

  syncStateInflight.set(chainId, promise);
  return promise;
}

type RawDbRow = {
  bucket_sec: string;
  open_price: number;
  high_price: number;
  low_price: number;
  close_price: number;
  volume_uasset: string;
  uasset_decimals?: number;
};

const BIN_CONFIG: Partial<Record<CandleGranularity, { interval: string; factor: number }>> = {
  '5m': { interval: '5 minutes', factor: 5 },
  '15m': { interval: '15 minutes', factor: 15 },
  '4h': { interval: '4 hours', factor: 4 },
  '1d': { interval: '1 day', factor: 24 },
  '1w': { interval: '7 days', factor: 168 },
};

export function parseVolumeToDisplay(raw: string, decimals: number): number {
  try {
    const wei = BigInt(raw);
    if (wei <= 0n) return 0;
    const parsed = Number(formatUnits(wei, decimals));
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function buildCandleQuery(input: CandleQueryInput): {
  sql: string;
  params: unknown[];
  limit: number;
  alignedBefore: number | undefined;
} {
  const limit = normalizeCandleLimit(input.limit);
  const fetchLimit = limit + 1;
  const alignedBefore = alignBeforeToStep(input.before, input.granularity);
  const isMinuteSource =
    input.granularity === '1m' || input.granularity === '5m' || input.granularity === '15m';
  const table = isMinuteSource ? 'verse_candle_1m' : 'verse_candle_1h';
  const bin = BIN_CONFIG[input.granularity];

  const params: unknown[] = [input.chainId, input.verseId];
  let beforeClause = '';
  if (alignedBefore !== undefined) {
    params.push(alignedBefore);
    beforeClause = `AND bucket_start < TIMESTAMPTZ 'epoch' + $${params.length}::bigint * INTERVAL '1 second'`;
  }

  if (bin === undefined) {
    params.push(fetchLimit);
    const limitParam = `$${params.length}`;
    return {
      limit,
      alignedBefore,
      params,
      sql: `SELECT EXTRACT(EPOCH FROM bucket_start)::bigint::text AS bucket_sec,
                   open_price, high_price, low_price, close_price,
                   volume_uasset::text AS volume_uasset,
                   uasset_decimals::int AS uasset_decimals
            FROM ${table}
            WHERE chain_id = $1 AND verse_id = $2::numeric ${beforeClause}
            ORDER BY bucket_start DESC
            LIMIT ${limitParam}`,
    };
  }

  // Each non-empty bin holds at most `bin.factor` source rows, so scanning at most
  // `(limit + 1) * bin.factor` newest source rows via PK backward scan is mathematically
  // guaranteed to capture every row of the newest `limit` complete bins + exact `hasMore`.
  const rawSliceLimit = fetchLimit * bin.factor;
  params.push(rawSliceLimit);
  const rawLimitParam = `$${params.length}`;
  params.push(fetchLimit);
  const limitParam = `$${params.length}`;

  return {
    limit,
    alignedBefore,
    params,
    sql: `SELECT EXTRACT(EPOCH FROM bin_start)::bigint::text AS bucket_sec,
                 (ARRAY_AGG(open_price ORDER BY bucket_start ASC))[1] AS open_price,
                 MAX(high_price) AS high_price,
                 MIN(low_price) AS low_price,
                 (ARRAY_AGG(close_price ORDER BY bucket_start DESC))[1] AS close_price,
                 SUM(volume_uasset)::text AS volume_uasset,
                 MAX(uasset_decimals)::int AS uasset_decimals
          FROM (
            SELECT date_bin(INTERVAL '${bin.interval}', bucket_start, TIMESTAMPTZ 'epoch') AS bin_start,
                   bucket_start, open_price, high_price, low_price, close_price,
                   volume_uasset, uasset_decimals
            FROM ${table}
            WHERE chain_id = $1 AND verse_id = $2::numeric ${beforeClause}
            ORDER BY bucket_start DESC
            LIMIT ${rawLimitParam}
          ) sub
          GROUP BY bin_start
          ORDER BY bin_start DESC
          LIMIT ${limitParam}`,
  };
}

async function fetchCandlesFromDb(input: CandleQueryInput): Promise<CandlePageResult> {
  const empty: CandlePageResult = {
    candles: [],
    hasMore: false,
    indexedThroughTs: null,
    source: 'empty',
  };
  const pool = await getSharedReadOnlyPool();
  if (!pool) return empty;

  const { sql, params, limit } = buildCandleQuery(input);

  try {
    const [candlesRes, indexedThroughTs] = await Promise.all([
      pool.query<RawDbRow>(sql, params),
      getIndexedThroughTs(pool, input.chainId),
    ]);

    const hasMore = candlesRes.rows.length > limit;
    const trimmed = (hasMore ? candlesRes.rows.slice(0, limit) : candlesRes.rows).reverse();
    const rawCandles: Candle[] = trimmed
      .map((row) => ({
        t: new Date(Number(row.bucket_sec) * 1000).toISOString(),
        o: row.open_price,
        h: row.high_price,
        l: row.low_price,
        c: row.close_price,
        v: parseVolumeToDisplay(row.volume_uasset, row.uasset_decimals ?? 18),
      }))
      .filter(
        (c) =>
          Number.isFinite(c.o) &&
          Number.isFinite(c.h) &&
          Number.isFinite(c.l) &&
          Number.isFinite(c.c) &&
          c.c > 0,
      );

    return {
      candles: rawCandles,
      hasMore,
      indexedThroughTs,
      source: 'db',
    };
  } catch {
    return empty;
  }
}

export async function getVerseCandles(input: CandleQueryInput): Promise<CandlePageResult> {
  const normalizedLimit = normalizeCandleLimit(input.limit);
  const alignedBefore = alignBeforeToStep(input.before, input.granularity);
  const key = [
    input.chainId,
    input.verseId,
    input.granularity,
    alignedBefore ?? 'latest',
    normalizedLimit,
  ].join(':');

  const cached = candleCache.get(key);
  if (cached) {
    if (Date.now() < cached.expiresAt) return cached.value;
    candleCache.delete(key);
  }

  const pending = inflight.get(key);
  if (pending) return pending;

  const generation = cacheGeneration;
  const promise = fetchCandlesFromDb({
    ...input,
    before: alignedBefore,
    limit: normalizedLimit,
  })
    .then((result) => {
      if (result.source === 'db' && generation === cacheGeneration) {
        putCache(key, result, cacheTtlFor(input.granularity, alignedBefore, result));
      }
      return result;
    })
    .finally(() => {
      if (generation === cacheGeneration) {
        inflight.delete(key);
      }
    });

  inflight.set(key, promise);
  return promise;
}
