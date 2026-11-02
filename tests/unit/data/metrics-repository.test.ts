// Ranked verse repository contract: keyset cursors (per-asset segments), the three-way
// UNION ALL merge over raise_asset, the auto-mode backfill gate, the circuit breaker and the
// page/last-good LRUs. All DB behaviour is driven through a fake pool; the real SQL plan and
// ordering are covered by tests/integration/metrics-repository.test.ts.
import { describe, expect, it } from 'vitest';

import {
  CURSOR_VERSION,
  decodeCursor,
  encodeCursor,
  verseListFingerprint,
} from '../../../lib/data/cursor';
import {
  createMetricsRepository,
  type MetricsPool,
  type RankedVerseParams,
} from '../../../lib/data/metrics-repository';
import { sampleVerse } from '../../support/verse';

const CHAIN = 421614;
const STAGES = [421614, 84532, 11155111] as const;

type Call = { text: string; values: readonly unknown[] };
type Result = { rows: readonly Record<string, unknown>[] };

function fakePool(handler: (call: Call) => Result | Promise<Result>) {
  const calls: Call[] = [];
  const pool: MetricsPool = {
    async query(text: string, values: readonly unknown[] = []) {
      const call = { text, values: [...values] };
      calls.push(call);
      return handler(call);
    },
  };
  return { pool, calls };
}

function metricsRow(overrides: Record<string, unknown> = {}) {
  return {
    verse_id: '1',
    chain_id: CHAIN,
    stage: 'genesis',
    raise_asset: 'UUSD',
    flash_genesis: false,
    landed_chain_ids: [CHAIN],
    created_at: '2026-10-01T00:00:00.000Z',
    ends_at: '2026-11-01T00:00:00.000Z',
    unlocks_at: '2027-11-01T00:00:00.000Z',
    genesis_raised: '0',
    leverage_interest: '0',
    preorder_raised: '0',
    local_supply: null,
    local_holders: 0,
    local_market_value_uasset: null,
    chain_market_cap_uasset: null,
    size_uasset: '0',
    progress_sort: '0.000000',
    market_cap_uasset: '1000000000000000000',
    omni_raised: '0',
    omni_holders: 0,
    omni_supply: null,
    volume_uasset_24h: '0',
    staking_apr: '0.000000',
    treasury_assets: {},
    treasury_usd: '0.000000',
    omni_complete: false,
    omni_as_of: null,
    updated_at: '2026-10-01T00:00:00.000Z',
    sort_text: '1000000000000000000',
    ...overrides,
  };
}

function cardsFor(ids: readonly string[]) {
  return new Map(ids.map((id) => [id, sampleVerse({ id, name: `Verse ${id}` })]));
}

const baseParams: RankedVerseParams = {
  chainId: CHAIN,
  stage: 'genesis',
  mode: 'all',
  query: '',
  sort: 'marketcap',
  order: 'desc',
  cursor: null,
  limit: 24,
};

const fingerprintFor = (overrides: Partial<RankedVerseParams> = {}) =>
  verseListFingerprint({
    chainId: overrides.chainId ?? baseParams.chainId,
    stage: overrides.stage ?? baseParams.stage,
    mode: overrides.mode ?? baseParams.mode ?? 'all',
    query: overrides.query ?? baseParams.query ?? '',
    sort: overrides.sort ?? baseParams.sort ?? 'marketcap',
    order: overrides.order ?? baseParams.order ?? 'desc',
  });

function repository(
  handler: (call: Call) => Result | Promise<Result>,
  overrides: Partial<Parameters<typeof createMetricsRepository>[0]> = {},
) {
  const { pool, calls } = fakePool(handler);
  const repo = createMetricsRepository({
    pool,
    sourceMode: 'db',
    expectedChainIds: STAGES,
    priceOf: async (symbol) => ({ UUSD: 1, UETH: 3000, UBNB: 600 })[symbol] ?? null,
    loadCards: async (_chainId, ids) => cardsFor(ids),
    livePage: async () => [sampleVerse({ id: 'live' })],
    searchPage: async () => [sampleVerse({ id: 'search' })],
    ...overrides,
  });
  return { repo, calls };
}

describe('cursor', () => {
  it('round-trips verse ids beyond 2^53 without precision loss', () => {
    const id = (2n ** 200n).toString();
    const fp = fingerprintFor({ sort: 'marketcap' });
    const encoded = encodeCursor({
      v: CURSOR_VERSION,
      fp,
      seg: {
        UUSD: { v: '123.45', id },
        UETH: null,
        UBNB: { v: '0.98', id: (2n ** 200n - 1n).toString() },
      },
    });
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = decodeCursor(encoded);
    expect(decoded).toEqual({
      v: CURSOR_VERSION,
      fp,
      seg: {
        UUSD: { v: '123.45', id },
        UETH: null,
        UBNB: { v: '0.98', id: (2n ** 200n - 1n).toString() },
      },
    });
  });

  it('rejects malformed, wrong-version and non-decimal segments', () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor('')).toBeNull();
    expect(decodeCursor('not-base64-json')).toBeNull();
    expect(decodeCursor(encodeCursor({ v: 4, fp: 'abcdef12', seg: {} }))).toBeNull();
    const badId = Buffer.from(
      JSON.stringify({ v: 5, fp: 'abcdef12', seg: { '*': { v: '1', id: '1.5' } } }),
    ).toString('base64url');
    expect(decodeCursor(badId)).toBeNull();
  });
});

describe('ranked repository', () => {
  it('builds the three-way UNION ALL merge and multiplies each leg by its current USD price', async () => {
    const { repo, calls } = repository(() => ({
      rows: [
        metricsRow({
          verse_id: '3',
          raise_asset: 'UBNB',
          market_cap_uasset: '10',
          sort_text: '10',
        }),
        metricsRow({ verse_id: '2', raise_asset: 'UETH', market_cap_uasset: '1', sort_text: '1' }),
        metricsRow({
          verse_id: '1',
          raise_asset: 'UUSD',
          market_cap_uasset: '100',
          sort_text: '100',
        }),
      ],
    }));

    const result = await repo.getRankedVerseRows(baseParams);

    expect(result.source).toBe('db');
    expect(result.rows.map((row) => row.id)).toEqual(['3', '2', '1']);
    const ranking = calls.filter((call) => call.text.includes('FROM verse_metrics'));
    expect(ranking).toHaveLength(1);
    expect(ranking[0]!.text.match(/UNION ALL/g)).toHaveLength(2);
    expect(ranking[0]!.text).toContain('* u.usd');
    expect(ranking[0]!.text).toContain('m.market_cap_uasset IS NOT NULL');
    // one USD price parameter per priced asset
    expect(ranking[0]!.values).toContain('3000');
    expect(ranking[0]!.values).toContain('600');
  });

  it('treats a cursor whose fingerprint does not match the current axes as the first page', async () => {
    const { repo, calls } = repository(() => ({
      rows: [metricsRow({ verse_id: '9', raise_asset: 'UUSD' })],
    }));
    const mismatched = encodeCursor({
      v: CURSOR_VERSION,
      fp: 'deadbeef',
      seg: { UUSD: { v: '100', id: '9' }, UETH: null, UBNB: null },
    });

    await repo.getRankedVerseRows({ ...baseParams, cursor: mismatched });

    const ranking = calls.find((call) => call.text.includes('FROM verse_metrics'))!;
    expect(ranking.text).not.toContain('m.verse_id) < (');
  });

  it('applies the per-asset keyset boundary when the fingerprint matches', async () => {
    const { repo, calls } = repository(() => ({
      rows: [metricsRow({ verse_id: '8', raise_asset: 'UUSD' })],
    }));
    const cursor = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor(),
      seg: { UUSD: { v: '100', id: '9' }, UETH: null, UBNB: null },
    });

    await repo.getRankedVerseRows({ ...baseParams, cursor });

    const ranking = calls.find((call) => call.text.includes('FROM verse_metrics'))!;
    expect(ranking.text).toContain('m.verse_id) < (');
    expect(ranking.values).toContain('100');
    expect(ranking.values).toContain('9');
    // a null segment means "no more rows for this asset": that leg is not queried
    expect(ranking.text).not.toContain(`raise_asset = 'UETH'`);
  });

  it('uses a single index path with IS NOT NULL for every single-key sort', async () => {
    const columns: Record<string, string> = {
      createtime: 'created_at',
      endtime: 'ends_at',
      unlocktime: 'unlocks_at',
      participants: 'omni_holders',
      progress: 'progress_sort',
      stakingapr: 'staking_apr',
      treasury: 'treasury_usd',
    };
    for (const [sort, column] of Object.entries(columns)) {
      const { repo, calls } = repository(() => ({ rows: [metricsRow()] }));
      await repo.getRankedVerseRows({ ...baseParams, sort });
      const ranking = calls.find((call) => call.text.includes('FROM verse_metrics'))!;
      expect(ranking.text).not.toContain('UNION ALL');
      expect(ranking.text).toContain(`${column} IS NOT NULL`);
    }
  });

  it('uses a backward-compatible range predicate for ascending pages', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '7' })] }));
    const cursor = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor({ sort: 'createtime', order: 'asc' }),
      seg: { '*': { v: '2026-10-01T00:00:00.000000Z', id: '7' } },
    });
    await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime', order: 'asc', cursor });
    const ranking = calls.find((call) => call.text.includes('FROM verse_metrics'))!;
    expect(ranking.text).toContain('m.verse_id) > (');
    expect(ranking.text).toContain('ASC');
  });

  it('filters fast/normal genesis modes and never applies the mode filter to other stages', async () => {
    const fast = repository(() => ({ rows: [metricsRow()] }));
    await fast.repo.getRankedVerseRows({ ...baseParams, sort: 'createtime', mode: 'fast' });
    const fastQuery = fast.calls.find((call) => call.text.includes('FROM verse_metrics'))!;
    expect(fastQuery.text).toContain('m.flash_genesis = $');
    expect(fastQuery.values).toContain(true);

    const locked = repository(() => ({ rows: [metricsRow({ stage: 'locked' })] }));
    await locked.repo.getRankedVerseRows({
      ...baseParams,
      stage: 'locked',
      mode: 'fast',
      sort: 'createtime',
    });
    expect(
      locked.calls.find((call) => call.text.includes('FROM verse_metrics'))!.text,
    ).not.toContain('flash_genesis');
  });

  it('opens the breaker on the first database failure and recovers after a half-open probe', async () => {
    let now = 1_000;
    let fail = true;
    const { repo, calls } = repository(
      (call) => {
        if (call.text.includes('FROM verse_metrics')) {
          if (fail) throw new Error('connection refused');
          return { rows: [metricsRow({ verse_id: '42' })] };
        }
        return { rows: [] };
      },
      { now: () => now, pageCacheTtlMs: 0 },
    );

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await repo.getRankedVerseRows(baseParams);
      expect(result.source).toBe('live');
    }
    // open after the first failure: the next two calls never touch the ranking table
    expect(calls.filter((call) => call.text.includes('FROM verse_metrics'))).toHaveLength(1);

    now += 30_000;
    fail = false;
    const recovered = await repo.getRankedVerseRows(baseParams);
    expect(recovered.source).toBe('db');
    expect(recovered.rows.map((row) => row.id)).toEqual(['42']);
  });

  it('auto mode does not read the ranking table while any chain is still backfilling', async () => {
    const { repo, calls } = repository(
      (call) =>
        call.text.includes('sync_state')
          ? {
              rows: [
                { chain_id: 421614, backfill_done: true },
                { chain_id: 84532, backfill_done: false },
                { chain_id: 11155111, backfill_done: true },
              ],
            }
          : { rows: [metricsRow({ verse_id: '99' })] },
      { sourceMode: 'auto' },
    );

    const result = await repo.getRankedVerseRows(baseParams);

    expect(result.source).toBe('live');
    expect(calls.some((call) => call.text.includes('FROM verse_metrics'))).toBe(false);
  });

  it('auto mode treats a missing sync_state row as not backfilled', async () => {
    const { repo, calls } = repository(
      (call) =>
        call.text.includes('sync_state')
          ? { rows: [{ chain_id: 421614, backfill_done: true }] }
          : { rows: [metricsRow()] },
      { sourceMode: 'auto' },
    );
    const result = await repo.getRankedVerseRows(baseParams);
    expect(result.source).toBe('live');
    expect(calls.some((call) => call.text.includes('FROM verse_metrics'))).toBe(false);
  });

  it('serves the db page from the 10s page cache and refreshes after the TTL', async () => {
    let now = 1_000;
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '5' })] }), {
      now: () => now,
    });
    await repo.getRankedVerseRows(baseParams);
    await repo.getRankedVerseRows(baseParams);
    expect(calls.filter((call) => call.text.includes('FROM verse_metrics'))).toHaveLength(1);

    now += 10_001;
    await repo.getRankedVerseRows(baseParams);
    expect(calls.filter((call) => call.text.includes('FROM verse_metrics'))).toHaveLength(2);
  });

  it('falls back to the last-good page when live also fails, otherwise to none', async () => {
    let now = 1_000;
    let dbFails = false;
    let liveFails = false;
    const { repo } = repository(
      (call) => {
        if (call.text.includes('FROM verse_metrics') && dbFails) throw new Error('down');
        return { rows: [metricsRow({ verse_id: '11' })] };
      },
      {
        sourceMode: 'db',
        now: () => now,
        livePage: async () => {
          if (liveFails) throw new Error('graph down');
          return [sampleVerse({ id: 'live' })];
        },
      },
    );

    const warm = await repo.getRankedVerseRows(baseParams);
    expect(warm.source).toBe('db');

    now += 10_001;
    dbFails = true;
    liveFails = true;
    const lastGood = await repo.getRankedVerseRows(baseParams);
    expect(lastGood.rows.map((row) => row.id)).toEqual(['11']);
    expect(lastGood.source).toBe('db');

    const cold = createMetricsRepository({
      pool: {
        query: async () => {
          throw new Error('down');
        },
      },
      sourceMode: 'live',
      expectedChainIds: STAGES,
      livePage: async () => {
        throw new Error('graph down');
      },
    });
    const none = await cold.getRankedVerseRows(baseParams);
    expect(none).toEqual({ rows: [], nextCursor: null, source: 'none' });
  });

  it('caps the next cursor at the last hydrated row and never emits a boundary for null rows', async () => {
    const { repo } = repository(
      () => ({
        rows: [metricsRow({ verse_id: '10' }), metricsRow({ verse_id: '9' })],
      }),
      { loadCards: async (_chainId, ids) => cardsFor(ids.filter((id) => id !== '9')) },
    );
    const result = await repo.getRankedVerseRows({ ...baseParams, limit: 5 });
    expect(result.rows.map((row) => row.id)).toEqual(['10']);
    // the cursor stops at the last hydrated row (never at the card-less 9)
    expect(result.nextCursor).not.toBeNull();
    expect(decodeCursor(result.nextCursor!)?.seg.UUSD).toEqual({
      v: '1000000000000000000',
      id: '10',
    });
  });
});
