// Ranked verse repository contract: keyset cursors (per-asset segments), the three-way
// UNION ALL merge over raise_asset, the auto-mode backfill gate, the circuit breaker and the
// page/last-good LRUs. All DB behaviour is driven through a fake pool; the real SQL plan and
// ordering are covered by tests/integration/metrics-repository.test.ts.
import { describe, expect, it, vi } from 'vitest';

import {
  CURSOR_VERSION,
  decodeCursor,
  encodeCursor,
  verseListFingerprint,
} from '../../../lib/data/cursor';
import type { GraphPort, GraphResponse } from '../../../lib/data/graph/graph-port';
import { buildGraphRepository } from '../../../lib/data/graph/graph-repository';
import {
  createMetricsRepository,
  type MetricsPool,
  type RankedVerseParams,
} from '../../../lib/data/metrics-repository';
import { resolveOutrunChain } from '../../../lib/web3/chains';
import { sampleVerse } from '../../support/verse';

const CHAIN = 421614;
const STAGES = [421614, 84532, 11155111] as const;

const GRAPH_ENV = {
  ALCHEMY_KEY_ARB_SEPOLIA: 'k',
  INFURA_KEY_ARB_SEPOLIA: 'k',
  SUBGRAPH_ENDPOINT_ARB_SEPOLIA: 'https://graph.test/arb',
};

const CARD_ROW = {
  verseId: '1',
  name: 'Moon',
  symbol: 'MOON',
  description: null,
  stage: 'genesis',
  flashGenesis: false,
  uAsset: '0xuusd',
  memecoin: null,
  omnichainIds: ['421614'],
  communities: [],
  registeredAtTimestamp: '1768000000',
  endTime: '1770000000',
  unlockTime: '1801536000',
};

class CountingGraphPort implements GraphPort {
  requests: Array<{ document: string; variables: Record<string, unknown> }> = [];

  async query<T>(
    _endpoint: string,
    document: string,
    variables?: Record<string, unknown>,
  ): Promise<GraphResponse<T>> {
    this.requests.push({ document, variables: variables ?? {} });
    return {
      data: { verses: [CARD_ROW] } as unknown as T,
      meta: { block: { number: 1, hasIndexingErrors: false } },
    };
  }
}

type Call = { text: string; values: readonly unknown[] };
type Result = { rows: readonly Record<string, unknown>[] };

/** Only ranking statements alias their sort value; the unpriced-asset probe does not. */
const isRanking = (call: Call) => call.text.includes('AS sort_text');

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
    const ranking = calls.filter((call) => isRanking(call));
    expect(ranking).toHaveLength(1);
    expect(ranking[0]!.text.match(/UNION ALL/g)).toHaveLength(2);
    expect(ranking[0]!.text).toContain('* u.usd');
    expect(ranking[0]!.text).toContain('t.market_cap_uasset IS NOT NULL');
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

    const ranking = calls.find((call) => isRanking(call))!;
    expect(ranking.text).not.toContain('t.verse_id) < (');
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

    const ranking = calls.find((call) => isRanking(call))!;
    expect(ranking.text).toContain('t.verse_id) < (');
    expect(ranking.values).toContain('100');
    expect(ranking.values).toContain('9');
    // a null segment means "no more rows for this asset": that leg is not queried
    expect(ranking.text).not.toContain(`raise_asset = 'UETH'`);
  });

  it('uses a single index path with IS NOT NULL for every single-key sort', async () => {
    const columns: Record<string, { column: string; alias: 'm' | 't' }> = {
      createtime: { column: 'created_at', alias: 'm' },
      endtime: { column: 'ends_at', alias: 'm' },
      unlocktime: { column: 'unlocks_at', alias: 'm' },
      participants: { column: 'omni_holders', alias: 't' },
      progress: { column: 'progress_sort', alias: 'm' },
      stakingapr: { column: 'staking_apr', alias: 't' },
      treasury: { column: 'treasury_usd', alias: 't' },
    };
    for (const [sort, { column, alias }] of Object.entries(columns)) {
      const { repo, calls } = repository(() => ({ rows: [metricsRow()] }));
      await repo.getRankedVerseRows({ ...baseParams, sort });
      const ranking = calls.find((call) => isRanking(call))!;
      expect(ranking.text).not.toContain('UNION ALL');
      expect(ranking.text).toContain(`${alias}.${column} IS NOT NULL`);
      expect(ranking.text).toContain(
        alias === 't' ? 'FROM verse_totals t' : 'FROM verse_metrics m',
      );
      expect(ranking.text).toContain('JOIN');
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
    const ranking = calls.find((call) => isRanking(call))!;
    expect(ranking.text).toContain('m.verse_id) > (');
    expect(ranking.text).toContain('ASC');
  });

  it('filters fast/normal genesis modes and never applies the mode filter to other stages', async () => {
    const fast = repository(() => ({ rows: [metricsRow()] }));
    await fast.repo.getRankedVerseRows({ ...baseParams, sort: 'createtime', mode: 'fast' });
    const fastQuery = fast.calls.find((call) => isRanking(call))!;
    expect(fastQuery.text).toContain('t.flash_genesis = $');
    expect(fastQuery.values).toContain(true);

    const locked = repository(() => ({ rows: [metricsRow({ stage: 'locked' })] }));
    await locked.repo.getRankedVerseRows({
      ...baseParams,
      stage: 'locked',
      mode: 'fast',
      sort: 'createtime',
    });
    expect(locked.calls.find((call) => isRanking(call))!.text).not.toContain('flash_genesis = $');
  });

  it('serves the default order with one classified line when a derived sort page is empty but the stage has rows (spec §15)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // 40 rows ≥ limit + overfetch + 1, so the fallback query alone would emit a cursor
      const fallbackRows = Array.from({ length: 40 }, (_, i) =>
        metricsRow({ verse_id: String(i + 1), raise_asset: 'UUSD' }),
      );
      const { repo, calls } = repository((call) => {
        if (isRanking(call)) {
          // the derived key (market_cap) is NULL on every row: an empty page for this sort
          if (call.text.includes('t.market_cap_uasset IS NOT NULL')) return { rows: [] };
          return { rows: fallbackRows };
        }
        if (call.text.includes('SELECT 1 FROM verse_metrics m')) return { rows: [{ one: 1 }] };
        return { rows: [] };
      });

      const result = await repo.getRankedVerseRows({ ...baseParams, stage: 'locked' });

      expect(result.source).toBe('db');
      expect(result.rows).toHaveLength(baseParams.limit ?? 24);
      const rankings = calls.filter((call) => isRanking(call));
      expect(rankings).toHaveLength(2);
      expect(rankings[1]!.text).toContain('m.created_at IS NOT NULL');
      // first-page semantics: a created_at cursor must never enter this sort's pagination chain
      expect(result.nextCursor).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toBe(
        '[metrics] ranked sort empty on a non-empty stage: serving default order',
      );
      expect(warn.mock.calls[0]![1]).toMatchObject({
        chainId: CHAIN,
        stage: 'locked',
        sort: 'marketcap',
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the empty page when the stage itself has no rows: the fallback covers only derived-key gaps', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { repo, calls } = repository(() => ({ rows: [] }));

      const result = await repo.getRankedVerseRows({ ...baseParams, stage: 'locked' });

      expect(result).toEqual({ rows: [], nextCursor: null, source: 'db' });
      expect(calls.filter((call) => isRanking(call))).toHaveLength(1);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('never re-queries when the default order itself returns the empty page', async () => {
    const { repo, calls } = repository(() => ({ rows: [] }));

    const result = await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime' });

    expect(result).toEqual({ rows: [], nextCursor: null, source: 'db' });
    expect(calls.filter((call) => isRanking(call))).toHaveLength(1);
  });

  it('also serves the default order when every cross asset is unpriced and no leg has rows', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { repo } = repository(
        (call) => {
          if (isRanking(call)) {
            return { rows: [metricsRow({ verse_id: '5', raise_asset: 'UUSD' })] };
          }
          if (call.text.includes('SELECT 1 FROM verse_metrics m')) {
            return { rows: [{ one: 1 }] };
          }
          return { rows: [] };
        },
        { priceOf: async () => null },
      );

      const result = await repo.getRankedVerseRows({ ...baseParams, stage: 'locked' });

      expect(result.source).toBe('db');
      expect(result.rows.map((row) => row.id)).toEqual(['5']);
      expect(result.nextCursor).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('re-probes the stage after a write invalidation instead of serving the cached empty answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let stageEmpty = true;
      const { repo, calls } = repository((call) => {
        if (isRanking(call)) {
          if (call.text.includes('t.market_cap_uasset IS NOT NULL')) return { rows: [] };
          return { rows: [metricsRow({ verse_id: '9', raise_asset: 'UUSD' })] };
        }
        if (call.text.includes('SELECT 1 FROM verse_metrics m')) {
          return { rows: stageEmpty ? [] : [{ one: 1 }] };
        }
        return { rows: [] };
      });

      // empty stage: no fallback, and the probe answer enters the cache
      const empty = await repo.getRankedVerseRows({ ...baseParams, stage: 'locked' });
      expect(empty.rows).toHaveLength(0);
      expect(warn).not.toHaveBeenCalled();

      // the first verses of the stage land; the write hook must drop the stale probe answer,
      // or the 60 s probe cache keeps suppressing the fallback past the pages' freshness point
      stageEmpty = false;
      repo.invalidatePages();
      const page = await repo.getRankedVerseRows({ ...baseParams, stage: 'locked' });
      expect(page.source).toBe('db');
      expect(page.rows.map((row) => row.id)).toEqual(['9']);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(
        calls.filter((call) => call.text.includes('SELECT 1 FROM verse_metrics m')),
      ).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('scopes the unpriced-asset probe to the page mode: rows in another genesis mode do not degrade', async () => {
    const priceOf = async (symbol: string) => (symbol === 'UBNB' ? null : 1);
    const { repo, calls } = repository(
      (call) => {
        if (isRanking(call)) {
          return { rows: [metricsRow({ verse_id: '7', raise_asset: 'UUSD', size_uasset: '5' })] };
        }
        if (call.text.includes('SELECT 1 FROM verse_totals t')) {
          // the unpriced asset only has sort-key rows in the other genesis mode: the
          // mode-scoped probe must answer "not present", not degrade the whole page
          return { rows: call.text.includes('flash_genesis') ? [] : [metricsRow()] };
        }
        return { rows: [] };
      },
      { priceOf },
    );

    const result = await repo.getRankedVerseRows({ ...baseParams, sort: 'size', mode: 'fast' });

    expect(result.source).toBe('db');
    expect(result.rows.map((row) => row.id)).toEqual(['7']);
    const probe = calls.find((call) => call.text.includes('SELECT 1 FROM verse_totals t'))!;
    expect(probe.text).toContain('t.flash_genesis = $');
    expect(calls.filter((call) => isRanking(call))).toHaveLength(1);
  });

  it('caches the unpriced-asset probe per mode: fast and normal each get their own answer', async () => {
    const priceOf = async (symbol: string) => (symbol === 'UBNB' ? null : 1);
    const probes: boolean[] = [];
    const { repo } = repository(
      (call) => {
        if (isRanking(call)) return { rows: [] };
        if (call.text.includes('SELECT 1 FROM verse_totals t')) {
          probes.push(call.values.includes(true));
          return { rows: [] };
        }
        return { rows: [] };
      },
      { priceOf },
    );

    await repo.getRankedVerseRows({ ...baseParams, sort: 'size', mode: 'fast' });
    await repo.getRankedVerseRows({ ...baseParams, sort: 'size', mode: 'normal' });

    // same chain/stage/asset/column, different mode: two probes, not one cached answer
    expect(probes).toHaveLength(2);
    expect(probes[0]).toBe(true);
    expect(probes[1]).toBe(false);
  });

  it('hydrates the omni slots through the F-007 fallback and keeps an uncomputed size null', async () => {
    const { repo } = repository(() => ({
      rows: [
        metricsRow({ verse_id: '1', omni_raised: null, size_uasset: '3000000000000000000' }),
        metricsRow({ verse_id: '2', omni_raised: null, size_uasset: null }),
      ],
    }));

    const page = await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime' });
    const byId = new Map(page.rows.map((row) => [row.id, row]));

    expect(byId.get('1')!.omniRaised).toBe(3);
    expect(byId.get('2')!.omniRaised).toBeNull();
  });

  it('opens the breaker on the first database failure and recovers after a half-open probe', async () => {
    let now = 1_000;
    let fail = true;
    const { repo, calls } = repository(
      (call) => {
        if (isRanking(call)) {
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
    expect(calls.filter((call) => isRanking(call))).toHaveLength(1);

    now += 30_000;
    fail = false;
    const recovered = await repo.getRankedVerseRows(baseParams);
    expect(recovered.source).toBe('db');
    expect(recovered.rows.map((row) => row.id)).toEqual(['42']);
  });

  it('logs one classified line per breaker transition and never the raw database error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let now = 1_000;
      let fail = true;
      const { repo } = repository(
        (call) => {
          if (isRanking(call) && fail) {
            throw new Error('connection refused to db-host-1:5432');
          }
          return { rows: [metricsRow()] };
        },
        { sourceMode: 'db', now: () => now, pageCacheTtlMs: 0 },
      );

      await repo.getRankedVerseRows(baseParams);
      now += 30_000;
      fail = false;
      await repo.getRankedVerseRows(baseParams);

      const lines = warn.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.includes('breaker'));
      expect(lines).toHaveLength(3);
      expect(lines.map((line) => /source=(\S+)/.exec(line)?.[1])).toEqual([
        'ranked-page',
        'ranked-page',
        'ranked-page',
      ]);
      expect(lines.map((line) => /reason=(\S+)/.exec(line)?.[1])).toEqual([
        'query-failed',
        'cooldown-elapsed',
        'probe-ok',
      ]);
      expect(lines.every((line) => /ageMs=\d+/.test(line))).toBe(true);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('db-host-1');
    } finally {
      warn.mockRestore();
    }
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
    expect(calls.some((call) => isRanking(call))).toBe(false);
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
    expect(calls.some((call) => isRanking(call))).toBe(false);
  });

  it('serves the db page from the 10s page cache and refreshes after the TTL', async () => {
    let now = 1_000;
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '5' })] }), {
      now: () => now,
    });
    await repo.getRankedVerseRows(baseParams);
    await repo.getRankedVerseRows(baseParams);
    expect(calls.filter((call) => isRanking(call))).toHaveLength(1);

    now += 10_001;
    await repo.getRankedVerseRows(baseParams);
    expect(calls.filter((call) => isRanking(call))).toHaveLength(2);
  });

  it('falls back to the last-good page when live also fails, otherwise to none', async () => {
    let now = 1_000;
    let dbFails = false;
    let liveFails = false;
    const { repo } = repository(
      (call) => {
        if (isRanking(call) && dbFails) throw new Error('down');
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

  it('treats a forged numeric boundary as the first page and never opens the breaker', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '3' })] }), {
      pageCacheTtlMs: 0,
    });
    const forged = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor(),
      seg: { UUSD: { v: 'not-a-number', id: '3' }, UETH: null, UBNB: null },
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await repo.getRankedVerseRows({ ...baseParams, cursor: forged });
      expect(result.source).toBe('db');
    }
    const ranking = calls.filter((call) => isRanking(call));
    expect(ranking).toHaveLength(3);
    expect(ranking.every((call) => !call.text.includes('t.verse_id) < ('))).toBe(true);
  });

  it('treats a malformed timestamp boundary as the first page', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow()] }));
    const forged = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor({ sort: 'createtime' }),
      seg: { '*': { v: '2026-13-99T00:00:00.000000Z', id: '9' } },
    });
    const result = await repo.getRankedVerseRows({
      ...baseParams,
      sort: 'createtime',
      cursor: forged,
    });
    expect(result.source).toBe('db');
    const ranking = calls.find((call) => isRanking(call))!;
    expect(ranking.text).not.toContain('m.verse_id) < (');
  });

  it('retries from the first page on a SQLSTATE 22 data exception without tripping the breaker', async () => {
    const { repo, calls } = repository(
      (call) => {
        if (call.text.includes('t.verse_id) < (')) {
          const error = new Error('invalid input syntax') as Error & { code?: string };
          error.code = '22P02';
          throw error;
        }
        return { rows: [metricsRow({ verse_id: '8' })] };
      },
      { pageCacheTtlMs: 0 },
    );
    const cursor = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor(),
      seg: { UUSD: { v: '100', id: '9' }, UETH: null, UBNB: null },
    });

    const first = await repo.getRankedVerseRows({ ...baseParams, cursor });
    expect(first.source).toBe('db');
    expect(first.rows.map((row) => row.id)).toEqual(['8']);

    // still closed: a data exception is input, not a connection failure
    const second = await repo.getRankedVerseRows({ ...baseParams, cursor });
    expect(second.source).toBe('db');
    expect(calls.filter((call) => isRanking(call))).toHaveLength(4);
  });

  it('hydrates a card set with one verseId_in read instead of per-id point reads', async () => {
    const port = new CountingGraphPort();
    const graph = buildGraphRepository(
      port,
      (chainId) => resolveOutrunChain(chainId, GRAPH_ENV),
      60_000,
      () => 1_000,
      null,
    );
    const ids = Array.from({ length: 24 }, (_, index) => String(index + 1));
    const cards = await graph.getVerseCards(CHAIN, ids);
    if (cards.status !== 'ok') throw new Error('cards unavailable');

    expect(port.requests).toHaveLength(1);
    expect(port.requests[0]!.document).toContain('verseId_in');
    expect(port.requests[0]!.variables.ids).toEqual(ids);
    expect(cards.data[0]!.verseId).toBe(1n);
  });

  it('converts spec §6 base units to human amounts at the display boundary', async () => {
    const { repo } = repository(
      () => ({
        rows: [
          metricsRow({
            genesis_raised: '100000000000000000000', // 100 uAsset
            leverage_interest: '0',
            preorder_raised: '50000000000000000000', // 50 uAsset
            size_uasset: '100000000000000000000',
            omni_raised: '100000000000000000000',
            progress_sort: '50.000000',
            market_cap_uasset: '220000000000000000000', // 220 uAsset
            volume_uasset_24h: '7000000000000000000', // 7 uAsset
            staking_apr: '5.688000',
            treasury_usd: '1234.500000',
            sort_text: '220000000000000000000',
          }),
        ],
      }),
      { sourceMode: 'db', priceOf: async () => 1 },
    );

    const result = await repo.getRankedVerseRows(baseParams);
    const row = result.rows[0]!;
    expect(row.marketCapUsd).toBe(220);
    expect(row.volume24h).toBe(7);
    expect(row.omniRaised).toBe(100);
    expect(row.normalRaised).toBe(100);
    expect(row.preorderRaised).toBe(50);
    expect(row.participationSize).toBe(100);
    expect(row.minSuccessThreshold).toBe(200);
    expect(row.normalProgress).toBeCloseTo(50, 9);
    // same threshold formula as withListProgress: 50 / 200 × 100
    expect(row.preorderProgress).toBeCloseTo(25, 9);
    expect(row.stakingApr).toBeCloseTo(568.8, 9);
    expect(row.treasuryFundUsd).toBeCloseTo(1234.5, 9);
  });

  it('never fabricates a 0% preorder progress when the threshold is not derivable', async () => {
    const { repo } = repository(
      () => ({
        rows: [
          metricsRow({
            verse_id: '1',
            genesis_raised: '0',
            leverage_interest: '0',
            preorder_raised: '50000000000000000000',
            progress_sort: '0.000000',
          }),
          metricsRow({
            verse_id: '2',
            genesis_raised: '0',
            leverage_interest: '0',
            preorder_raised: '0',
            progress_sort: null,
          }),
        ],
      }),
      { sourceMode: 'db', pageCacheTtlMs: 0 },
    );

    const result = await repo.getRankedVerseRows(baseParams);
    expect(result.rows.map((row) => row.preorderProgress)).toEqual([null, null]);
  });

  it('clears the page cache after a write but keeps the last-good page', async () => {
    let now = 1_000;
    let marketCap = '220000000000000000000';
    const { repo, calls } = repository(
      () => ({ rows: [metricsRow({ market_cap_uasset: marketCap })] }),
      { sourceMode: 'db', now: () => now, priceOf: async () => 1 },
    );

    expect((await repo.getRankedVerseRows(baseParams)).rows[0]!.marketCapUsd).toBe(220);
    marketCap = '330000000000000000000';
    // still the cached page
    expect((await repo.getRankedVerseRows(baseParams)).rows[0]!.marketCapUsd).toBe(220);

    repo.invalidatePages();
    expect((await repo.getRankedVerseRows(baseParams)).rows[0]!.marketCapUsd).toBe(330);
    expect(calls.filter((call) => isRanking(call))).toHaveLength(2);

    // the last-good page (served during an outage) survives the page-cache clear
    let down = false;
    const outage = repository(
      (call) => {
        if (down && isRanking(call)) throw new Error('down');
        return { rows: [metricsRow()] };
      },
      { sourceMode: 'db', now: () => now, livePage: async () => Promise.reject(new Error('x')) },
    );
    expect((await outage.repo.getRankedVerseRows(baseParams)).source).toBe('db');
    now += 10_001;
    down = true;
    outage.repo.invalidatePages();
    expect((await outage.repo.getRankedVerseRows(baseParams)).source).toBe('db');
  });

  it('degrades to live once the worker heartbeat is older than the stale window', async () => {
    let now = Date.UTC(2026, 10, 3, 12, 0, 0);
    let beatAt = new Date(now - 10_000).toISOString();
    const ready = STAGES.map((chain_id) => ({ chain_id, backfill_done: true }));
    const { repo, calls } = repository(
      (call) => {
        if (call.text.includes('sync_state')) return { rows: ready };
        if (call.text.includes('service_heartbeat')) return { rows: [{ beat_at: beatAt }] };
        return { rows: [metricsRow({ verse_id: '99' })] };
      },
      { sourceMode: 'auto', now: () => now, staleMs: 60 * 60_000 },
    );

    expect((await repo.getRankedVerseRows(baseParams)).source).toBe('db');

    // the gate cadence re-reads the heartbeat after 30 s and observes a stopped worker
    now += 2 * 60 * 60_000;
    beatAt = new Date(now - 2 * 60 * 60_000).toISOString();
    const stale = await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime' });
    expect(stale.source).toBe('live');
    expect(calls.some((call) => call.text.includes('service_heartbeat'))).toBe(true);
  });

  it('honours a configurable METRICS_STALE_MS window', async () => {
    const now = Date.UTC(2026, 10, 3, 12, 0, 0);
    const ready = STAGES.map((chain_id) => ({ chain_id, backfill_done: true }));
    const { repo } = repository(
      (call) => {
        if (call.text.includes('sync_state')) return { rows: ready };
        if (call.text.includes('service_heartbeat')) {
          return { rows: [{ beat_at: new Date(now - 90_000).toISOString() }] };
        }
        return { rows: [metricsRow()] };
      },
      { sourceMode: 'auto', now: () => now, staleMs: 60_000 },
    );
    expect((await repo.getRankedVerseRows(baseParams)).source).toBe('live');
  });

  it('treats a missing heartbeat row as a stopped worker', async () => {
    const { repo } = repository(
      (call) =>
        call.text.includes('sync_state')
          ? { rows: STAGES.map((chain_id) => ({ chain_id, backfill_done: true })) }
          : call.text.includes('service_heartbeat')
            ? { rows: [] }
            : { rows: [metricsRow()] },
      { sourceMode: 'auto' },
    );
    expect((await repo.getRankedVerseRows(baseParams)).source).toBe('live');
  });

  it('asks the card loader exactly once for a whole page', async () => {
    let loads = 0;
    const { repo } = repository(
      () => ({ rows: [metricsRow({ verse_id: '1' }), metricsRow({ verse_id: '2' })] }),
      {
        loadCards: async (_chainId, ids) => {
          loads += 1;
          return cardsFor(ids);
        },
      },
    );
    await repo.getRankedVerseRows({ ...baseParams, limit: 24 });
    expect(loads).toBe(1);
  });

  it('never serves an authoritative db page when every unpriced asset has rows', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { repo, calls } = repository(() => ({ rows: [metricsRow()] }), {
      sourceMode: 'db',
      priceOf: async () => null,
      pageCacheTtlMs: 0,
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await repo.getRankedVerseRows({ ...baseParams, sort: 'size' });
      expect(result.source).toBe('live');
    }
    const ranked = calls.filter(isRanking);
    expect(ranked).toHaveLength(0);
    warn.mockRestore();
  });

  it('keeps the previous boundaries when a price read fails mid-pagination', async () => {
    let priceUp = true;
    const { repo, calls } = repository(
      () => ({ rows: [metricsRow({ verse_id: '1' }), metricsRow({ verse_id: '2' })] }),
      {
        sourceMode: 'db',
        pageCacheTtlMs: 0,
        priceOf: async (symbol) =>
          priceUp ? ({ UUSD: 1, UETH: 3000, UBNB: 600 }[symbol] ?? null) : null,
      },
    );

    const first = await repo.getRankedVerseRows({ ...baseParams, limit: 1 });
    expect(first.source).toBe('db');
    expect(first.nextCursor).not.toBeNull();

    priceUp = false;
    const degraded = await repo.getRankedVerseRows({
      ...baseParams,
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(degraded.source).toBe('none');
    expect(degraded.rows).toHaveLength(0);

    priceUp = true;
    const resumed = await repo.getRankedVerseRows({
      ...baseParams,
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(resumed.source).toBe('db');
    const ranking = calls.filter((call) => isRanking(call)).at(-1)!;
    expect(ranking.text).toContain('t.verse_id) < (');
  });

  it('serves the live first page for a stale cursor when the database is down', async () => {
    const { repo } = repository(
      (call) => {
        if (isRanking(call)) throw new Error('down');
        return { rows: [] };
      },
      { sourceMode: 'db', pageCacheTtlMs: 0 },
    );
    const stale = encodeCursor({
      v: CURSOR_VERSION,
      fp: 'deadbeef',
      seg: { UUSD: { v: '100', id: '9' }, UETH: null, UBNB: null },
    });
    const live = await repo.getRankedVerseRows({ ...baseParams, cursor: stale });
    expect(live.source).toBe('live');
    expect(live.rows.map((row) => row.id)).toEqual(['live']);

    // a still-valid second-page cursor must never be served as page one
    const valid = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor(),
      seg: { UUSD: { v: '100', id: '9' }, UETH: null, UBNB: null },
    });
    const pageTwo = await repo.getRankedVerseRows({ ...baseParams, cursor: valid });
    expect(pageTwo.source).toBe('none');
    expect(pageTwo.rows).toEqual([]);
  });

  it('defaults to the registration-time axis when no sort is given', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow()] }));
    await repo.getRankedVerseRows({ chainId: CHAIN, stage: 'genesis', mode: 'all', limit: 24 });
    const ranking = calls.find((call) => isRanking(call))!;
    expect(ranking.text).not.toContain('UNION ALL');
    expect(ranking.text).toContain('created_at IS NOT NULL');
  });

  it('keeps an unpriced asset out of the merge when it has no rows', async () => {
    const { repo, calls } = repository(
      (call) => {
        if (call.text.includes('SELECT 1 FROM verse_totals')) return { rows: [] };
        return {
          rows: [
            metricsRow({ verse_id: '1', raise_asset: 'UUSD' }),
            metricsRow({ verse_id: '2', raise_asset: 'UETH' }),
          ],
        };
      },
      {
        sourceMode: 'db',
        pageCacheTtlMs: 0,
        priceOf: async (symbol) => (symbol === 'UBNB' ? null : symbol === 'UETH' ? 3000 : 1),
      },
    );

    for (const sort of ['size', 'marketcap', 'volume']) {
      calls.length = 0;
      const result = await repo.getRankedVerseRows({ ...baseParams, sort });
      expect(result.source).toBe('db');
      expect(calls.some((call) => call.text.includes('SELECT 1 FROM verse_totals'))).toBe(true);
      const ranking = calls.find((call) => call.text.includes('UNION ALL'))!;
      expect(ranking.text.match(/UNION ALL/g)).toHaveLength(1);
      expect(ranking.values).not.toContain('UBNB');
      expect(ranking.values).toContain('UUSD');
      expect(ranking.values).toContain('UETH');
    }
  });

  it('degrades when an unpriced asset actually has rows competing in the sort', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { repo, calls } = repository(
      (call) =>
        call.text.includes('SELECT 1 FROM verse_totals')
          ? { rows: [{ '?column?': 1 }] }
          : { rows: [metricsRow()] },
      {
        sourceMode: 'db',
        pageCacheTtlMs: 0,
        priceOf: async (symbol) => (symbol === 'UBNB' ? null : symbol === 'UETH' ? 3000 : 1),
      },
    );

    const result = await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });

    expect(result.source).toBe('live');
    expect(calls.some((call) => call.text.includes('UNION ALL'))).toBe(false);
    expect(warn.mock.calls.some((args) => JSON.stringify(args).includes('UBNB'))).toBe(true);
    warn.mockRestore();
  });

  it('caches the unpriced-asset existence probe for 60 seconds', async () => {
    let now = 1_000;
    const { repo, calls } = repository(
      (call) =>
        call.text.includes('SELECT 1 FROM verse_totals')
          ? { rows: [] }
          : { rows: [metricsRow({ verse_id: '1' })] },
      {
        sourceMode: 'db',
        pageCacheTtlMs: 0,
        now: () => now,
        priceOf: async (symbol) => (symbol === 'UBNB' ? null : symbol === 'UETH' ? 3000 : 1),
      },
    );

    await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    const probes = () => calls.filter((call) => call.text.includes('SELECT 1 FROM verse_totals'));
    expect(probes()).toHaveLength(1);

    now += 60_001;
    await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    expect(probes()).toHaveLength(2);
  });

  it('recovers the three-legged db path once the unpriced asset is priced', async () => {
    let now = 1_000;
    let ubnbPriced = false;
    const { repo, calls } = repository(
      (call) =>
        call.text.includes('SELECT 1 FROM verse_totals')
          ? { rows: [metricsRow()] }
          : { rows: [metricsRow()] },
      {
        sourceMode: 'db',
        pageCacheTtlMs: 0,
        now: () => now,
        priceOf: async (symbol) =>
          symbol === 'UBNB' ? (ubnbPriced ? 600 : null) : symbol === 'UETH' ? 3000 : 1,
      },
    );

    const degraded = await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    expect(degraded.source).toBe('live');

    ubnbPriced = true;
    now += 60_001;
    const recovered = await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    expect(recovered.source).toBe('db');
    const ranking = calls.filter((call) => call.text.includes('UNION ALL')).at(-1)!;
    expect(ranking.text.match(/UNION ALL/g)).toHaveLength(2);
    expect(ranking.values).toContain('UBNB');
  });

  it('closes a half-open probe after a successful existence probe that degrades', async () => {
    let now = 1_000;
    let failRanking = true;
    let ubnbPriced = true;
    const { repo } = repository(
      (call) => {
        if (call.text.includes('SELECT 1 FROM verse_totals')) return { rows: [metricsRow()] };
        if (failRanking) {
          failRanking = false;
          throw new Error('down');
        }
        return { rows: [metricsRow()] };
      },
      {
        sourceMode: 'db',
        pageCacheTtlMs: 0,
        now: () => now,
        priceOf: async (symbol) =>
          symbol === 'UBNB' ? (ubnbPriced ? 600 : null) : symbol === 'UETH' ? 3000 : 1,
      },
    );

    const failed = await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    expect(failed.source).toBe('live');

    // half-open probe: the asset lost its price, the existence probe succeeds (and hits) so the
    // request degrades — but the probe success must close the breaker.
    ubnbPriced = false;
    now += 30_000;
    const degraded = await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    expect(degraded.source).toBe('live');

    // next request must reach db again (a stuck half-open probe would keep it on live)
    ubnbPriced = true;
    const recovered = await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    expect(recovered.source).toBe('db');
  });

  it('closes a half-open probe when the ranking query answers with a data exception', async () => {
    let now = 1_000;
    let mode: 'connection' | 'data' | 'ok' = 'connection';
    const { repo } = repository(
      (call) => {
        if (isRanking(call)) {
          if (mode === 'connection') throw new Error('down');
          if (mode === 'data') {
            const error = new Error('invalid input syntax') as Error & { code?: string };
            error.code = '22P02';
            throw error;
          }
        }
        return { rows: [metricsRow({ verse_id: '7' })] };
      },
      { sourceMode: 'db', pageCacheTtlMs: 0, now: () => now },
    );
    const cursor = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor({ sort: 'createtime' }),
      seg: { '*': { v: '2026-10-01T00:00:00.000000Z', id: '9' } },
    });

    const failed = await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime' });
    expect(failed.source).toBe('live');

    // half-open: boundary query and its first-page retry both raise 22P02
    now += 30_000;
    mode = 'data';
    const dataFail = await repo.getRankedVerseRows({
      ...baseParams,
      sort: 'createtime',
      cursor,
    });
    // a cursor page cannot be served by live: explicit degradation, not page one
    expect(dataFail.source).toBe('none');

    // the database answered, so the probe must be closed, not stuck
    mode = 'ok';
    const recovered = await repo.getRankedVerseRows({
      ...baseParams,
      sort: 'createtime',
      cursor,
    });
    expect(recovered.source).toBe('db');
    expect(recovered.rows.map((row) => row.id)).toEqual(['7']);
  });

  it('closes a half-open probe when the existence probe answers with a data exception', async () => {
    let now = 1_000;
    let mode: 'connection' | 'data' | 'ok' = 'connection';
    let ubnbPriced = false;
    const { repo } = repository(
      (call) => {
        if (call.text.includes('SELECT 1 FROM verse_totals') && mode === 'data') {
          const error = new Error('invalid input syntax') as Error & { code?: string };
          error.code = '22P02';
          throw error;
        }
        if (isRanking(call) && mode === 'connection') {
          throw new Error('down');
        }
        return { rows: [metricsRow()] };
      },
      {
        sourceMode: 'db',
        pageCacheTtlMs: 0,
        now: () => now,
        priceOf: async (symbol) =>
          symbol === 'UBNB' ? (ubnbPriced ? 600 : null) : symbol === 'UETH' ? 3000 : 1,
      },
    );

    const failed = await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime' });
    expect(failed.source).toBe('live');

    // half-open: the unpriced-asset probe raises 22P02
    now += 30_000;
    mode = 'data';
    const probeFail = await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    expect(probeFail.source).toBe('live');

    mode = 'ok';
    ubnbPriced = true;
    const recovered = await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });
    expect(recovered.source).toBe('db');
  });
});

describe('getMetricTotals', () => {
  const readyRows = STAGES.map((chain_id) => ({ chain_id, backfill_done: true }));
  // far-future beat: fresh under every test clock, so the gate decisions below stay about
  // backfill state rather than heartbeat age
  const heartbeatRow = { beat_at: '9999-12-31T00:00:00.000Z' };

  it('counts DISTINCT deployed verse ids from the index, not the Graph 1000-row window', async () => {
    const { repo, calls } = repository(
      (call) => {
        if (call.text.includes('sync_state')) return { rows: readyRows };
        if (call.text.includes('service_heartbeat')) return { rows: [heartbeatRow] };
        return { rows: [{ deployed_verse_count: 5000 }] };
      },
      { sourceMode: 'auto' },
    );

    expect(await repo.getMetricTotals()).toEqual({
      deployedVerseCount: 5000,
      source: 'db',
    });
    const count = calls.find((call) => call.text.includes('count(DISTINCT verse_id)'));
    expect(count?.text).toContain("stage IN ('locked', 'unlocked')");
  });

  it('returns null while any chain has not finished backfilling', async () => {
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
          : { rows: [{ deployed_verse_count: 5000 }] },
      { sourceMode: 'auto' },
    );

    expect(await repo.getMetricTotals()).toBeNull();
    expect(calls.some((call) => call.text.includes('count(DISTINCT verse_id)'))).toBe(false);
  });

  it('returns null on a database failure without throwing', async () => {
    const { repo } = repository(
      () => {
        throw new Error('down');
      },
      { sourceMode: 'db' },
    );
    await expect(repo.getMetricTotals()).resolves.toBeNull();
  });

  it('does not read the index in explicit live mode', async () => {
    const { repo, calls } = repository(() => ({ rows: [{ deployed_verse_count: 5000 }] }), {
      sourceMode: 'live',
    });
    expect(await repo.getMetricTotals()).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('serves a cache hit without issuing SQL for 60 s', async () => {
    let now = 1_000;
    let count = 5000;
    const { repo, calls } = repository(
      (call) => {
        if (call.text.includes('sync_state')) return { rows: readyRows };
        if (call.text.includes('service_heartbeat')) return { rows: [heartbeatRow] };
        return { rows: [{ deployed_verse_count: count }] };
      },
      { sourceMode: 'auto', now: () => now },
    );

    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 5000, source: 'db' });
    expect(calls).toHaveLength(3); // sync gate + heartbeat + aggregate

    now += 29_000; // inside both the 30 s gate cache and the 60 s aggregate cache
    count = 5001;
    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 5000, source: 'db' });
    expect(calls).toHaveLength(3);
  });

  it('retries after the 60 s TTL instead of serving the expired total', async () => {
    let now = 1_000;
    let count = 5000;
    const { repo, calls } = repository(
      (call) => {
        if (call.text.includes('sync_state')) return { rows: readyRows };
        if (call.text.includes('service_heartbeat')) return { rows: [heartbeatRow] };
        return { rows: [{ deployed_verse_count: count }] };
      },
      { sourceMode: 'auto', now: () => now },
    );

    await repo.getMetricTotals();
    now += 61_000;
    count = 5001;

    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 5001, source: 'db' });
    expect(calls.filter((call) => call.text.includes('count(DISTINCT verse_id)'))).toHaveLength(2);
  });

  it('invalidates the cached total immediately when the backfill gate flips', async () => {
    let now = 1_000;
    let backfillDone = true;
    const { repo, calls } = repository(
      (call) => {
        if (call.text.includes('sync_state')) {
          return { rows: STAGES.map((chain_id) => ({ chain_id, backfill_done: backfillDone })) };
        }
        if (call.text.includes('service_heartbeat')) return { rows: [heartbeatRow] };
        return { rows: [{ deployed_verse_count: 5000 }] };
      },
      { sourceMode: 'auto', now: () => now },
    );

    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 5000, source: 'db' });

    now += 30_000; // gate cache expires and observes the reset
    backfillDone = false;
    expect(await repo.getMetricTotals()).toBeNull();

    backfillDone = true;
    now += 30_000;
    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 5000, source: 'db' });
    expect(calls.filter((call) => call.text.includes('count(DISTINCT verse_id)'))).toHaveLength(2);
  });

  it('never serves an expired total when the refresh fails', async () => {
    let now = 1_000;
    let fail = false;
    const { repo } = repository(
      (call) => {
        if (call.text.includes('sync_state')) return { rows: readyRows };
        if (call.text.includes('service_heartbeat')) return { rows: [heartbeatRow] };
        if (fail) throw new Error('down');
        return { rows: [{ deployed_verse_count: 5000 }] };
      },
      { sourceMode: 'auto', now: () => now },
    );

    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 5000, source: 'db' });
    now += 61_000;
    fail = true;
    expect(await repo.getMetricTotals()).toBeNull();
    expect(await repo.getMetricTotals()).toBeNull();
  });

  it('a failed home aggregate does not open the ranked-list breaker', async () => {
    let now = 1_000;
    let fail = true;
    const { repo } = repository(
      (call) => {
        if (call.text.includes('count(DISTINCT verse_id)')) {
          if (fail) throw new Error('slow count');
          return { rows: [{ deployed_verse_count: 5000 }] };
        }
        return { rows: [metricsRow({ verse_id: '3' })] };
      },
      { sourceMode: 'db', pageCacheTtlMs: 0, now: () => now },
    );

    expect(await repo.getMetricTotals()).toBeNull();
    // the totals breaker is open, the ranked breaker is not
    const ranked = await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime' });
    expect(ranked.source).toBe('db');

    fail = false;
    now += 30_000;
    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 5000, source: 'db' });
  });

  it('an open ranked breaker does not block the home aggregate', async () => {
    const { repo } = repository(
      (call) => {
        if (call.text.includes('count(DISTINCT verse_id)')) {
          return { rows: [{ deployed_verse_count: 5000 }] };
        }
        throw new Error('ranked down');
      },
      { sourceMode: 'db', pageCacheTtlMs: 0 },
    );

    expect((await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime' })).source).toBe(
      'live',
    );
    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 5000, source: 'db' });
  });
});
