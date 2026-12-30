import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  alignBeforeToStep,
  buildCandleQuery,
  CANDLE_STEP_SECONDS,
  clearCandleCache,
  getVerseCandles,
  isCandleGranularity,
  normalizeCandleLimit,
  parseVolumeToDisplay,
  pickDefaultGranularity,
} from '@/lib/data/candle-repository';

describe('candle-repository helpers', () => {
  it('validates supported granularities', () => {
    for (const tf of ['1m', '5m', '15m', '1h', '4h', '1d', '1w']) {
      expect(isCandleGranularity(tf)).toBe(true);
    }
    expect(isCandleGranularity('2h')).toBe(false);
    expect(isCandleGranularity('')).toBe(false);
  });

  it('picks adaptive default granularity from pool age', () => {
    expect(pickDefaultGranularity(null)).toBe('1h');
    expect(pickDefaultGranularity(0)).toBe('1m');
    expect(pickDefaultGranularity(5 * 3600)).toBe('1m');
    expect(pickDefaultGranularity(6 * 3600)).toBe('15m');
    expect(pickDefaultGranularity(2 * 86_400)).toBe('15m');
    expect(pickDefaultGranularity(3 * 86_400)).toBe('1h');
    expect(pickDefaultGranularity(30 * 86_400)).toBe('1h');
  });

  it('snaps limit onto canonical tiers and floors before onto the granularity step grid', () => {
    expect(normalizeCandleLimit(undefined)).toBe(240);
    expect(normalizeCandleLimit(5)).toBe(60);
    expect(normalizeCandleLimit(120)).toBe(120);
    expect(normalizeCandleLimit(241)).toBe(300);
    expect(normalizeCandleLimit(9999)).toBe(500);

    // Mid-bin timestamp 1700003600 (not divisible by 14400) must floor to 1699992000 for 4h
    expect(alignBeforeToStep(1_700_003_600, '4h')).toBe(
      Math.floor(1_700_003_600 / CANDLE_STEP_SECONDS['4h']) * CANDLE_STEP_SECONDS['4h'],
    );
    expect(alignBeforeToStep(1_700_003_625, '1m')).toBe(1_700_003_580);
    expect(alignBeforeToStep(undefined, '1h')).toBeUndefined();
  });

  it('formats raw uAsset volumes accurately across 6-decimal and 18-decimal tokens', () => {
    expect(parseVolumeToDisplay('1500000', 6)).toBeCloseTo(1.5, 9);
    expect(parseVolumeToDisplay('2500000000000000000', 18)).toBeCloseTo(2.5, 9);
    expect(parseVolumeToDisplay('0', 18)).toBe(0);
    expect(parseVolumeToDisplay('-5', 18)).toBe(0);
    expect(parseVolumeToDisplay('not-a-number', 18)).toBe(0);
  });

  it('builds bounded backward-scan SQL for aggregated bins and direct SQL for 1m/1h', () => {
    const agg = buildCandleQuery({
      chainId: 421614,
      verseId: '42',
      granularity: '15m',
      before: 1_700_003_625,
      limit: 100,
    });
    expect(agg.limit).toBe(120);
    expect(agg.alignedBefore).toBe(1_700_002_800);
    expect(agg.sql).toContain('FROM verse_candle_1m');
    expect(agg.sql).toContain('ORDER BY bucket_start DESC');
    expect(agg.sql).toContain('uasset_decimals');
    // Inner scan bound = (120 + 1) * 15 = 1815 rows max; outer limit = 121
    expect(agg.params).toEqual([421614, '42', 1_700_002_800, 121 * 15, 121]);

    const direct = buildCandleQuery({
      chainId: 84532,
      verseId: '7',
      granularity: '1h',
      limit: 300,
    });
    expect(direct.sql).toContain('FROM verse_candle_1h');
    expect(direct.sql).not.toContain('date_bin');
    expect(direct.params).toEqual([84532, '7', 301]);
  });
});

type CandleScope = typeof globalThis & { __outrunMetricsPool?: Pool };

function createMockPool(options: {
  syncTsByChain?: Record<number, number | null>;
  emptyVerses?: Set<string>;
  failSyncOnce?: boolean;
}) {
  let totalQueries = 0;
  let candleQueries = 0;
  let syncQueries = 0;
  let shouldFailSync = options.failSyncOnce ?? false;
  const syncTsByChain = options.syncTsByChain ?? {};
  const emptyVerses = options.emptyVerses ?? new Set<string>();

  const query = vi.fn(async (sql: string, params: unknown[]) => {
    totalQueries += 1;
    if (sql.includes('candle_sync_state')) {
      syncQueries += 1;
      if (shouldFailSync) {
        shouldFailSync = false;
        throw new Error('sync_state query failed');
      }
      const chainId = Number(params[0]);
      const syncTs = syncTsByChain[chainId];
      if (syncTs === undefined || syncTs === null) {
        return { rows: [] };
      }
      return { rows: [{ last_swap_ts: String(syncTs) }] };
    }

    candleQueries += 1;
    const verseId = String(params[1]);
    if (emptyVerses.has(verseId)) {
      return { rows: [] };
    }
    return {
      rows: [
        {
          bucket_sec: '1740000000',
          open_price: 1.0,
          high_price: 1.2,
          low_price: 0.9,
          close_price: 1.1,
          volume_uasset: '1000000000000000000',
          uasset_decimals: 18,
        },
      ],
    };
  });

  return {
    pool: { query } as unknown as Pool,
    query,
    counts: () => ({ totalQueries, candleQueries, syncQueries }),
    resetCounts: () => {
      totalQueries = 0;
      candleQueries = 0;
      syncQueries = 0;
    },
    setSyncTs: (chainId: number, ts: number | null) => {
      syncTsByChain[chainId] = ts;
    },
  };
}

describe('candle-repository caching', () => {
  let prevDatabaseUrl: string | undefined;
  let prevPool: Pool | undefined;

  beforeEach(() => {
    clearCandleCache();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    prevDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgres://unit-test';
    const scope = globalThis as CandleScope;
    prevPool = scope.__outrunMetricsPool;
  });

  afterEach(() => {
    clearCandleCache();
    const scope = globalThis as CandleScope;
    if (prevPool === undefined) delete scope.__outrunMetricsPool;
    else scope.__outrunMetricsPool = prevPool;
    if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDatabaseUrl;
    vi.useRealTimers();
  });

  it('caches candle_sync_state per chain for 15s across distinct misses (10 -> 6 DB queries)', async () => {
    const mock = createMockPool({ syncTsByChain: { 84532: 1_740_005_000 } });
    (globalThis as CandleScope).__outrunMetricsPool = mock.pool;

    for (let verseIndex = 1; verseIndex <= 5; verseIndex += 1) {
      const res = await getVerseCandles({
        chainId: 84532,
        verseId: String(100 + verseIndex),
        granularity: '1m',
        limit: 60,
      });
      expect(res.source).toBe('db');
      expect(res.indexedThroughTs).toBe(1_740_005_000);
    }

    expect(mock.counts()).toEqual({ totalQueries: 6, candleQueries: 5, syncQueries: 1 });

    clearCandleCache();
    mock.resetCounts();

    const concurrent = await Promise.all(
      [201, 202, 203, 204, 205].map((verseId) =>
        getVerseCandles({
          chainId: 84532,
          verseId: String(verseId),
          granularity: '1m',
          limit: 60,
        }),
      ),
    );
    expect(concurrent.every((page) => page.indexedThroughTs === 1_740_005_000)).toBe(true);
    expect(mock.counts()).toEqual({ totalQueries: 6, candleQueries: 5, syncQueries: 1 });

    mock.setSyncTs(84532, 1_740_005_120);
    vi.advanceTimersByTime(15_000);
    mock.resetCounts();

    const refreshed = await getVerseCandles({
      chainId: 84532,
      verseId: '206',
      granularity: '1m',
      limit: 60,
    });
    expect(refreshed.indexedThroughTs).toBe(1_740_005_120);
    expect(mock.counts()).toEqual({ totalQueries: 2, candleQueries: 1, syncQueries: 1 });
  });

  it('isolates sync-state cache by chainId, resets on clearCandleCache, and does not cache sync errors', async () => {
    const mock = createMockPool({
      syncTsByChain: { 84532: 1_740_001_000, 421614: 1_740_002_000 },
      failSyncOnce: true,
    });
    (globalThis as CandleScope).__outrunMetricsPool = mock.pool;

    const failed = await getVerseCandles({
      chainId: 84532,
      verseId: '301',
      granularity: '1m',
      limit: 60,
    });
    expect(failed.source).toBe('empty');

    const recovered = await getVerseCandles({
      chainId: 84532,
      verseId: '301',
      granularity: '1m',
      limit: 60,
    });
    expect(recovered.source).toBe('db');
    expect(recovered.indexedThroughTs).toBe(1_740_001_000);

    const otherChain = await getVerseCandles({
      chainId: 421614,
      verseId: '301',
      granularity: '1m',
      limit: 60,
    });
    expect(otherChain.indexedThroughTs).toBe(1_740_002_000);

    mock.setSyncTs(84532, 1_740_009_999);
    clearCandleCache();
    const afterClear = await getVerseCandles({
      chainId: 84532,
      verseId: '301',
      granularity: '1m',
      limit: 60,
    });
    expect(afterClear.indexedThroughTs).toBe(1_740_009_999);
  });

  it('caches strictly historical before pages for 300s while keeping near-head/empty/null at 15s', async () => {
    const indexedThroughTs = 1_740_009_600;
    const mock = createMockPool({
      syncTsByChain: { 421614: indexedThroughTs, 97: null },
      emptyVerses: new Set(['202']),
    });
    (globalThis as CandleScope).__outrunMetricsPool = mock.pool;

    const historicalBefore = indexedThroughTs - 3_600;
    await getVerseCandles({
      chainId: 421614,
      verseId: '201',
      granularity: '1m',
      before: historicalBefore,
      limit: 60,
    });
    mock.resetCounts();

    vi.advanceTimersByTime(15_000);
    await getVerseCandles({
      chainId: 421614,
      verseId: '201',
      granularity: '1m',
      before: historicalBefore,
      limit: 60,
    });
    vi.advanceTimersByTime(284_000);
    await getVerseCandles({
      chainId: 421614,
      verseId: '201',
      granularity: '1m',
      before: historicalBefore,
      limit: 60,
    });
    expect(mock.counts().candleQueries).toBe(0);

    vi.advanceTimersByTime(1_000);
    await getVerseCandles({
      chainId: 421614,
      verseId: '201',
      granularity: '1m',
      before: historicalBefore,
      limit: 60,
    });
    expect(mock.counts().candleQueries).toBe(1);

    const boundaryBefore = indexedThroughTs - CANDLE_STEP_SECONDS['1m'];
    await getVerseCandles({
      chainId: 421614,
      verseId: '201',
      granularity: '1m',
      before: boundaryBefore,
      limit: 60,
    });
    await getVerseCandles({
      chainId: 421614,
      verseId: '202',
      granularity: '1m',
      before: historicalBefore,
      limit: 60,
    });
    await getVerseCandles({
      chainId: 97,
      verseId: '203',
      granularity: '1m',
      before: historicalBefore,
      limit: 60,
    });
    mock.resetCounts();

    vi.advanceTimersByTime(15_000);
    await getVerseCandles({
      chainId: 421614,
      verseId: '201',
      granularity: '1m',
      before: boundaryBefore,
      limit: 60,
    });
    await getVerseCandles({
      chainId: 421614,
      verseId: '202',
      granularity: '1m',
      before: historicalBefore,
      limit: 60,
    });
    await getVerseCandles({
      chainId: 97,
      verseId: '203',
      granularity: '1m',
      before: historicalBefore,
      limit: 60,
    });
    expect(mock.counts().candleQueries).toBe(3);
  });

  it('retains a hot key past 256 cold insertions via LRU eviction', async () => {
    const mock = createMockPool({ syncTsByChain: { 11155111: 1_740_010_000 } });
    (globalThis as CandleScope).__outrunMetricsPool = mock.pool;

    await getVerseCandles({
      chainId: 11155111,
      verseId: 'hot',
      granularity: '1h',
      limit: 60,
    });

    for (let coldIndex = 0; coldIndex < 200; coldIndex += 1) {
      await getVerseCandles({
        chainId: 11155111,
        verseId: `cold-${coldIndex}`,
        granularity: '1h',
        limit: 60,
      });
    }

    mock.resetCounts();
    await getVerseCandles({
      chainId: 11155111,
      verseId: 'hot',
      granularity: '1h',
      limit: 60,
    });
    expect(mock.counts().candleQueries).toBe(0);

    for (let coldIndex = 200; coldIndex < 300; coldIndex += 1) {
      await getVerseCandles({
        chainId: 11155111,
        verseId: `cold-${coldIndex}`,
        granularity: '1h',
        limit: 60,
      });
    }

    mock.resetCounts();
    await getVerseCandles({
      chainId: 11155111,
      verseId: 'hot',
      granularity: '1h',
      limit: 60,
    });
    expect(mock.counts().candleQueries).toBe(0);

    await getVerseCandles({
      chainId: 11155111,
      verseId: 'cold-0',
      granularity: '1h',
      limit: 60,
    });
    expect(mock.counts().candleQueries).toBe(1);
  });
});
