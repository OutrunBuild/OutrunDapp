// Ranked verse repository contract: keyset cursors (per-asset segments), the three-way
// UNION ALL merge over raise_asset, the auto-mode backfill gate, the circuit breaker and the
// page/last-good LRUs. All DB behaviour is driven through a fake pool; the real SQL plan and
// ordering are covered by tests/integration/metrics-repository.test.ts.
import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import {
  CURSOR_VERSION,
  cursorSigningKey,
  decodeCursor,
  encodeCursor,
  verseListFingerprint,
} from '../../../lib/data/cursor';
import type { GraphPort, GraphResponse } from '../../../lib/data/graph/graph-port';
import { buildGraphRepository } from '../../../lib/data/graph/graph-repository';
import {
  createMetricsRepository,
  readOnlyPoolOptions,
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

/** What pg raises when the server cancels a statement past `statement_timeout`. */
function statementTimeout(): Error & { code: string } {
  return Object.assign(new Error('canceling statement due to statement timeout'), {
    code: '57014',
  });
}

/** The sort-key existence probe (driven from the metrics side). The stage-rows probe and the
 *  genesis unpriced-asset probe both start with `SELECT 1 FROM verse_totals` / `FROM verse_metrics m`. */
const isKeyProbe = (call: Call) => call.text.startsWith('SELECT 1 AS ranked FROM verse_metrics m');
const isStageProbe = (call: Call) => call.text.includes('SELECT 1 FROM verse_metrics m');
const isTreasuryRank = (call: Call) => call.text.includes('t.treasury_usd::text AS sort_text');
const isDefaultOrderRank = (call: Call) => call.text.includes('m.created_at AT TIME ZONE');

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

/** A page-two cursor for the ascending created_at order on the base axes. */
const ascCursor = (value: string) =>
  encodeCursor({
    v: CURSOR_VERSION,
    fp: fingerprintFor({ sort: 'createtime', order: 'asc' }),
    seg: { '*': { v: value, id: '9' } },
  });

function repository(
  handler: (call: Call) => Result | Promise<Result>,
  overrides: Partial<Parameters<typeof createMetricsRepository>[0]> = {},
) {
  const { pool, calls } = fakePool(handler);
  const repo = createMetricsRepository({
    pool,
    sourceMode: 'db',
    // unsigned cursors unless a test opts into signing: the environment must not decide this
    cursorKey: null,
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

  it('verifies a signature keyed to this deployment and rejects any other key', () => {
    const cursor = {
      v: CURSOR_VERSION,
      fp: 'abcdef12',
      seg: { UUSD: { v: '5', id: '9' }, UETH: null, UBNB: { v: '1', id: '3' } },
    };

    const signed = encodeCursor(cursor, 'key-a');

    expect(decodeCursor(signed, 'key-a')).toEqual(cursor);
    expect(decodeCursor(signed, 'key-b')).toBeNull();
    // a reader without a key keeps the pre-signing behaviour
    expect(decodeCursor(signed)).toEqual(cursor);
  });

  it('rejects a cursor whose boundary was edited after signing', () => {
    const signed = encodeCursor(
      { v: CURSOR_VERSION, fp: 'abcdef12', seg: { '*': { v: '5', id: '9' } } },
      'key-a',
    );
    const envelope = JSON.parse(Buffer.from(signed, 'base64url').toString('utf8')) as {
      seg: Record<string, { v: string; id: string }>;
    };
    envelope.seg['*']!.v = '999';
    const tampered = Buffer.from(JSON.stringify(envelope)).toString('base64url');

    expect(decodeCursor(tampered, 'key-a')).toBeNull();
  });

  it('reads an empty CURSOR_SECRET as unset so a copied template placeholder falls back', () => {
    vi.stubEnv('CURSOR_SECRET', '');
    vi.stubEnv('DATABASE_URL', 'postgres://metrics.example');
    expect(cursorSigningKey()).toBe('postgres://metrics.example');
    vi.stubEnv('CURSOR_SECRET', 'rotate-me');
    expect(cursorSigningKey()).toBe('rotate-me');
    vi.unstubAllEnvs();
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
    // A null segment is "no row emitted this round", not exhaustion: UETH is priced, so its leg
    // is still built (whether an asset gets a leg is rankedAssets' call). The literal below can
    // never appear for any asset — every asset reaches the SQL as a $n parameter.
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
        // the probe answers "present" (a row landed since the answer was cached, say), so the
        // statement itself runs and comes back empty
        if (isKeyProbe(call)) return { rows: [{ one: 1 }] };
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
      // the probe says the key exists (a stale cached answer, say), but the statement finds nothing
      const { repo, calls } = repository((call) =>
        isKeyProbe(call) ? { rows: [{ one: 1 }] } : { rows: [] },
      );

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

  it('hydrates the omni slots through the null fallback and keeps an uncomputed size null', async () => {
    const { repo } = repository(() => ({
      rows: [
        metricsRow({ verse_id: '1', omni_raised: null, size_uasset: '3000000000000000000' }),
        metricsRow({ verse_id: '2', omni_raised: null, size_uasset: null }),
      ],
    }));

    const page = await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime' });
    const byId = new Map(page.rows.map((row) => [row.id, row]));

    expect(byId.get('1')!.omniRaised).toBe(3);
    expect(byId.get('1')!.participationSize).toBe(3);
    expect(byId.get('2')!.omniRaised).toBeNull();
    expect(byId.get('2')!.participationSize).toBeNull();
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

  it('keeps the threshold and both progress slots null when progress_sort is not derivable', async () => {
    const { repo } = repository(
      () => ({
        rows: [
          // Raised above zero, threshold unknown: the row must not claim "0% raised".
          metricsRow({
            verse_id: '1',
            genesis_raised: '70000000000000000000',
            leverage_interest: '10000000000000000000',
            progress_sort: null,
          }),
          // A zero ratio is indistinguishable from "no ratio": the inverse needs > 0.
          metricsRow({
            verse_id: '2',
            genesis_raised: '70000000000000000000',
            leverage_interest: '10000000000000000000',
            progress_sort: '0.000000',
          }),
        ],
      }),
      { sourceMode: 'db', pageCacheTtlMs: 0 },
    );

    const result = await repo.getRankedVerseRows(baseParams);
    expect(result.rows.map((row) => row.normalProgress)).toEqual([null, null]);
    expect(result.rows.map((row) => row.leverageProgress)).toEqual([null, null]);
    // A threshold of 0 would claim a readable "0 minimum"; the raised amounts stay real.
    expect(result.rows.map((row) => row.minSuccessThreshold)).toEqual([null, null]);
    expect(result.rows.map((row) => row.normalRaised)).toEqual([70, 70]);
    expect(result.rows.map((row) => row.leverageInterest)).toEqual([10, 10]);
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

  it('degrades when the worker note reports an unhealthy lane', async () => {
    const now = Date.UTC(2026, 10, 3, 12, 0, 0);
    const ready = STAGES.map((chain_id) => ({ chain_id, backfill_done: true }));
    const { repo } = repository(
      (call) => {
        if (call.text.includes('sync_state')) return { rows: ready };
        if (call.text.includes('service_heartbeat')) {
          return {
            rows: [
              {
                beat_at: new Date(now).toISOString(),
                note: JSON.stringify({ ok: false, reason: 'structure: stale' }),
              },
            ],
          };
        }
        return { rows: [metricsRow()] };
      },
      { sourceMode: 'auto', now: () => now },
    );
    expect((await repo.getRankedVerseRows(baseParams)).source).toBe('live');
  });

  it('matches the shared backend heartbeat-note fixture', async () => {
    const contract = JSON.parse(
      readFileSync(
        new URL('../../../contracts/outrun-backend/heartbeat-note.json', import.meta.url),
        'utf8',
      ),
    ) as { ok: unknown; failed: unknown };
    const now = Date.UTC(2026, 10, 3, 12, 0, 0);
    const ready = STAGES.map((chain_id) => ({ chain_id, backfill_done: true }));
    const withNote = (note: unknown) =>
      repository(
        (call) => {
          if (call.text.includes('sync_state')) return { rows: ready };
          if (call.text.includes('service_heartbeat')) {
            return {
              rows: [{ beat_at: new Date(now).toISOString(), note: JSON.stringify(note) }],
            };
          }
          return { rows: [metricsRow()] };
        },
        { sourceMode: 'auto', now: () => now },
      ).repo;

    expect((await withNote(contract.ok).getRankedVerseRows(baseParams)).source).toBe('db');
    expect((await withNote(contract.failed).getRankedVerseRows(baseParams)).source).toBe('live');
  });

  it('matches the shared backend schema fixture columns', () => {
    const contract = JSON.parse(
      readFileSync(
        new URL('../../../contracts/outrun-backend/schema.json', import.meta.url),
        'utf8',
      ),
    ) as { tables: Record<string, Record<string, string>> };
    expect(Object.keys(contract.tables.verse_metrics ?? {})).toEqual(
      expect.arrayContaining([
        'verse_id',
        'chain_id',
        'stage',
        'progress_sort',
        'created_at',
        'ends_at',
        'unlocks_at',
      ]),
    );
    expect(Object.keys(contract.tables.verse_totals ?? {})).toEqual(
      expect.arrayContaining([
        'verse_id',
        'raise_asset',
        'market_cap_uasset',
        'size_uasset',
        'volume_uasset_24h',
        'omni_holders',
        'staking_apr',
        'treasury_usd',
      ]),
    );
    expect(Object.keys(contract.tables.sync_state ?? {})).toEqual(
      expect.arrayContaining(['backfill_done', 'last_activity_ts']),
    );
    expect(Object.keys(contract.tables.service_heartbeat ?? {})).toEqual(
      expect.arrayContaining(['beat_at', 'note']),
    );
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
    expect(degraded.source).toBe('live');
    expect(degraded.rows.map((row) => row.id)).toEqual(['live']);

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

  it('serves the live first page for a stale cursor and passes a valid cursor to live when the database is down', async () => {
    const seenLiveCursors: Array<unknown> = [];
    const { repo } = repository(
      (call) => {
        if (isRanking(call)) throw new Error('down');
        return { rows: [] };
      },
      {
        sourceMode: 'db',
        pageCacheTtlMs: 0,
        livePage: async (_params, cursor) => {
          seenLiveCursors.push(cursor);
          return [sampleVerse({ id: cursor ? 'live-p2' : 'live' })];
        },
      },
    );
    const stale = encodeCursor({
      v: CURSOR_VERSION,
      fp: 'deadbeef',
      seg: { UUSD: { v: '100', id: '9' }, UETH: null, UBNB: null },
    });
    const live = await repo.getRankedVerseRows({ ...baseParams, cursor: stale });
    expect(live.source).toBe('live');
    expect(live.rows.map((row) => row.id)).toEqual(['live']);
    expect(seenLiveCursors[0]).toBeNull();

    // a still-valid second-page cursor forwards its anchor to live instead of serving page one
    const valid = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor(),
      seg: { UUSD: { v: '100', id: '9' }, UETH: null, UBNB: null },
    });
    const pageTwo = await repo.getRankedVerseRows({ ...baseParams, cursor: valid });
    expect(pageTwo.source).toBe('live');
    expect(pageTwo.rows.map((row) => row.id)).toEqual(['live-p2']);
    expect(seenLiveCursors[1]).toEqual({ kind: 'offset', offset: 0, anchorIds: ['9'] });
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
    // cursor page degrades to live with its boundary intact
    expect(dataFail.source).toBe('live');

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

describe('page cache identity', () => {
  const created = { ...baseParams, sort: 'createtime' };

  it('serves every unusable cursor from the first page entry instead of one per raw string', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '3' })] }));
    const otherAxes = encodeCursor({
      v: CURSOR_VERSION,
      fp: 'deadbeef',
      seg: { '*': { v: '1', id: '1' } },
    });

    for (const cursor of ['junk-a', 'junk-b', 'not-base64-json', otherAxes]) {
      const page = await repo.getRankedVerseRows({ ...created, cursor });
      expect(page.rows.map((row) => row.id)).toEqual(['3']);
    }
    const first = await repo.getRankedVerseRows(created);

    expect(first.rows.map((row) => row.id)).toEqual(['3']);
    expect(calls.filter(isRanking)).toHaveLength(1);
  });

  it('shares one entry between the raw variants of a usable cursor', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '8' })] }));
    const cursor = ascCursor('2026-10-01T00:00:00.000000Z');
    // same JSON, other whitespace: decodes to the same position
    const spaced = Buffer.from(
      `{ "v": ${CURSOR_VERSION}, "fp": "${fingerprintFor({ sort: 'createtime', order: 'asc' })}",` +
        ` "seg": { "*": { "v": "2026-10-01T00:00:00.000000Z", "id": "9" } } }`,
    ).toString('base64url');

    for (const variant of [cursor, ` ${cursor}`, `${cursor}!`, spaced]) {
      const page = await repo.getRankedVerseRows({ ...created, order: 'asc', cursor: variant });
      expect(page.rows.map((row) => row.id)).toEqual(['8']);
    }
    // another boundary is another page
    await repo.getRankedVerseRows({
      ...created,
      order: 'asc',
      cursor: ascCursor('2026-10-02T00:00:00.000000Z'),
    });

    expect(calls.filter(isRanking)).toHaveLength(2);
  });

  it('drops the cursor from the keyword-search entry: search never pages by cursor', async () => {
    let searches = 0;
    const { repo } = repository(() => ({ rows: [metricsRow()] }), {
      searchPage: async () => {
        searches += 1;
        return [sampleVerse({ id: 'search' })];
      },
    });
    const search = { ...baseParams, query: 'doge' };

    const plain = await repo.getRankedVerseRows({ ...search, cursor: null });
    const junk = await repo.getRankedVerseRows({ ...search, cursor: 'junk' });
    const shaped = await repo.getRankedVerseRows({
      ...search,
      cursor: encodeCursor({
        v: CURSOR_VERSION,
        fp: fingerprintFor({ query: 'doge' }),
        seg: { UUSD: null, UETH: null, UBNB: null },
      }),
    });

    expect([plain, junk, shaped].map((page) => page.source)).toEqual(['graph', 'graph', 'graph']);
    expect(searches).toBe(1);
  });

  it('keeps the first page in the last-good LRU across a flood of unusable cursors', async () => {
    let now = 1_000;
    let down = false;
    const { repo } = repository(
      (call) => {
        if (down && isRanking(call)) throw new Error('down');
        return { rows: [metricsRow({ verse_id: '11' })] };
      },
      { now: () => now, livePage: async () => Promise.reject(new Error('graph down')) },
    );

    expect((await repo.getRankedVerseRows(created)).source).toBe('db');
    // more than the 128-entry last-good LRU holds
    for (let index = 0; index < 200; index += 1) {
      await repo.getRankedVerseRows({ ...created, cursor: `junk-${index}` });
    }
    now += 10_001;
    down = true;
    const outage = await repo.getRankedVerseRows(created);

    expect(outage.source).toBe('db');
    expect(outage.rows.map((row) => row.id)).toEqual(['11']);
  });

  it('shares one entry between the accepted spellings of one numeric position', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '4' })] }));
    const fp = fingerprintFor({ sort: 'progress' });
    const cursorFor = (v: string, id: string) =>
      encodeCursor({ v: CURSOR_VERSION, fp, seg: { '*': { v, id } } });
    const params = { ...baseParams, sort: 'progress' };

    for (const [v, id] of [
      ['5', '9'],
      ['05', '9'],
      ['5.0', '9'],
      ['5.000000', '09'],
      ['5.0', '009'],
    ] as const) {
      const page = await repo.getRankedVerseRows({ ...params, cursor: cursorFor(v, id) });
      expect(page.rows.map((row) => row.id)).toEqual(['4']);
    }
    // another position is another page
    await repo.getRankedVerseRows({ ...params, cursor: cursorFor('6', '9') });

    expect(calls.filter(isRanking)).toHaveLength(2);
  });

  it('shares one entry between the accepted spellings of one timestamp position', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '6' })] }));
    const fp = fingerprintFor({ sort: 'createtime', order: 'asc' });
    const params = { ...baseParams, sort: 'createtime', order: 'asc' as const };

    for (const v of [
      '2026-10-01T00:00:00.100000Z',
      '2026-10-01T00:00:00.1Z',
      '2026-10-01T00:00:00.10Z',
    ]) {
      await repo.getRankedVerseRows({
        ...params,
        cursor: encodeCursor({ v: CURSOR_VERSION, fp, seg: { '*': { v, id: '9' } } }),
      });
    }

    expect(calls.filter(isRanking)).toHaveLength(1);
  });

  it('treats a cursor with no boundary left in any segment as the first page', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '2' })] }));
    const boundaryless = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor(),
      seg: { UUSD: null, UETH: null, UBNB: null },
    });

    const plain = await repo.getRankedVerseRows(baseParams);
    const forged = await repo.getRankedVerseRows({ ...baseParams, cursor: boundaryless });

    expect(plain.rows.map((row) => row.id)).toEqual(['2']);
    expect(forged).toEqual(plain);
    expect(calls.filter(isRanking)).toHaveLength(1);
  });
});

describe('one load per page key in flight', () => {
  it('collapses concurrent requests for one page into a single load', async () => {
    let inFlight = 0;
    let peak = 0;
    const { repo, calls } = repository(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      return { rows: [metricsRow({ verse_id: '2' })] };
    });

    const pages = await Promise.all(
      Array.from({ length: 10 }, () =>
        repo.getRankedVerseRows({ ...baseParams, sort: 'createtime' }),
      ),
    );

    expect(pages.every((page) => page.rows.map((row) => row.id).join() === '2')).toBe(true);
    expect(calls.filter(isRanking)).toHaveLength(1);
    expect(peak).toBe(1);
  });

  it('does not remember a `none` answer shared by concurrent requests', async () => {
    let now = 1_000;
    let fail = true;
    const { repo } = repository(
      (call) => {
        if (isRanking(call) && fail) throw new Error('down');
        return { rows: [metricsRow({ verse_id: '7' })] };
      },
      {
        pageCacheTtlMs: 0,
        now: () => now,
        livePage: async () => Promise.reject(new Error('graph down')),
      },
    );
    const created = { ...baseParams, sort: 'createtime' };

    const during = await Promise.all(
      Array.from({ length: 5 }, () => repo.getRankedVerseRows(created)),
    );
    expect(during.map((page) => page.source)).toEqual(['none', 'none', 'none', 'none', 'none']);

    fail = false;
    now += 30_000;
    expect((await repo.getRankedVerseRows(created)).source).toBe('db');
  });

  it('never refills the caches with a load that straddled a write invalidation', async () => {
    let now = 1_000;
    let marketCap = '220000000000000000000';
    let down = false;
    let hold = true;
    let release: () => void = () => {};
    let announce: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const { repo } = repository(
      async (call) => {
        if (down && isRanking(call)) throw new Error('down');
        const row = metricsRow({ market_cap_uasset: marketCap });
        if (isRanking(call) && hold) {
          // the write lands while this read is still running
          hold = false;
          announce();
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return { rows: [row] };
      },
      { now: () => now, livePage: async () => Promise.reject(new Error('graph down')) },
    );

    const stale = repo.getRankedVerseRows(baseParams);
    await held;
    marketCap = '330000000000000000000';
    repo.invalidatePages();
    expect((await repo.getRankedVerseRows(baseParams)).rows[0]!.marketCapUsd).toBe(330);
    release();
    // the caller that was already waiting still gets the page it asked for
    expect((await stale).rows[0]!.marketCapUsd).toBe(220);

    // the stale page replaced neither the fresh page cache entry …
    expect((await repo.getRankedVerseRows(baseParams)).rows[0]!.marketCapUsd).toBe(330);
    // … nor the last-good page served during an outage
    now += 10_001;
    down = true;
    const outage = await repo.getRankedVerseRows(baseParams);
    expect(outage.source).toBe('db');
    expect(outage.rows[0]!.marketCapUsd).toBe(330);
  });
});

describe('statement timeouts', () => {
  it('degrades only the timed-out page: every other sort still reads the database', async () => {
    const { repo, calls } = repository(
      (call) => {
        // a non-default sort, so the timed-out first page can fall back to the default order
        if (isRanking(call) && call.text.includes('m.progress_sort::text AS sort_text')) {
          throw statementTimeout();
        }
        return { rows: [metricsRow({ verse_id: '42' })] };
      },
      { pageCacheTtlMs: 0 },
    );

    const timedOut = await repo.getRankedVerseRows({ ...baseParams, sort: 'progress' });
    expect(timedOut.source).toBe('db');
    expect(timedOut.rows.map((row) => row.id)).toEqual(['42']);
    // first-page semantics: a created_at cursor never enters this sort's pagination chain
    expect(timedOut.nextCursor).toBeNull();
    // the slow statement ran once and was not retried; the default order answered instead
    expect(calls.filter(isRanking).map(isDefaultOrderRank)).toEqual([false, true]);

    const other = await repo.getRankedVerseRows({ ...baseParams, sort: 'endtime' });
    expect(other.source).toBe('db');
    expect(calls.filter(isRanking)).toHaveLength(3);
  });

  it('gives the live first page when the default order itself times out', async () => {
    const { repo, calls } = repository(
      (call) => {
        // only the default-order statement is too slow here
        if (isDefaultOrderRank(call)) throw statementTimeout();
        return { rows: [metricsRow()] };
      },
      { pageCacheTtlMs: 0 },
    );
    const created = { ...baseParams, sort: 'createtime' };

    const page = await repo.getRankedVerseRows(created);
    expect(page.source).toBe('live');
    expect(page.rows.map((row) => row.id)).toEqual(['live']);
    expect(calls.filter(isRanking)).toHaveLength(1);
    expect((await repo.getRankedVerseRows({ ...created, sort: 'endtime' })).source).toBe('db');
  });

  it('releases a half-open probe instead of reopening the breaker', async () => {
    let now = 1_000;
    let mode: 'connection' | 'timeout' | 'ok' = 'connection';
    const { repo } = repository(
      (call) => {
        if (isRanking(call)) {
          if (mode === 'connection') throw new Error('down');
          if (mode === 'timeout') throw statementTimeout();
        }
        return { rows: [metricsRow({ verse_id: '7' })] };
      },
      { pageCacheTtlMs: 0, now: () => now },
    );
    const created = { ...baseParams, sort: 'createtime' };

    expect((await repo.getRankedVerseRows(created)).source).toBe('live');

    // half-open: the probe request's statement is cancelled for its own cost
    now += 30_000;
    mode = 'timeout';
    expect((await repo.getRankedVerseRows(created)).source).toBe('live');

    mode = 'ok';
    const recovered = await repo.getRankedVerseRows(created);
    expect(recovered.source).toBe('db');
    expect(recovered.rows.map((row) => row.id)).toEqual(['7']);
  });

  it('does not retry a timed-out cursor page', async () => {
    const { repo, calls } = repository(
      (call) => {
        // only the default-order statement is too slow here
        if (isDefaultOrderRank(call)) throw statementTimeout();
        return { rows: [metricsRow()] };
      },
      { pageCacheTtlMs: 0 },
    );

    const page = await repo.getRankedVerseRows({
      ...baseParams,
      sort: 'createtime',
      order: 'asc',
      cursor: ascCursor('2026-10-01T00:00:00.000000Z'),
    });

    // timed-out cursor page degrades to live without retrying the DB statement
    expect(page.source).toBe('live');
    expect(calls.filter(isRanking)).toHaveLength(1);
    expect((await repo.getRankedVerseRows({ ...baseParams, sort: 'endtime' })).source).toBe('db');
  });

  it('counts the timeouts inside the fallback: a database where every statement times out is caught within two pages', async () => {
    const { repo, calls } = repository(
      () => {
        throw statementTimeout();
      },
      { pageCacheTtlMs: 0 },
    );
    const page = (sort: string) => repo.getRankedVerseRows({ ...baseParams, sort });
    const statementsPerRequest: number[] = [];
    let served = 0;

    for (const sort of ['treasury', 'stakingapr', 'participants']) {
      expect((await page(sort)).source).toBe('live');
      statementsPerRequest.push(calls.length - served);
      served = calls.length;
    }

    // the page statement and the fallback's stage probe; then the page statement completes the
    // run of three and nothing else is sent; then the open breaker keeps the pool untouched
    expect(statementsPerRequest).toEqual([2, 1, 0]);
  });

  it('ends the timeout run when any statement completes: one slow sort never trips the breaker', async () => {
    const { repo } = repository(
      (call) => {
        if (isRanking(call) && isTreasuryRank(call)) throw statementTimeout();
        return { rows: [metricsRow({ verse_id: '5' })] };
      },
      { pageCacheTtlMs: 0 },
    );

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const page = await repo.getRankedVerseRows({ ...baseParams, sort: 'treasury' });
      expect(page.source).toBe('db');
      expect(page.rows.map((row) => row.id)).toEqual(['5']);
    }
    expect((await repo.getRankedVerseRows({ ...baseParams, sort: 'endtime' })).source).toBe('db');
  });

  it('does not let a timeout from an in-flight request close a breaker another request opened', async () => {
    let release: () => void = () => {};
    let announce: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const { repo, calls } = repository(
      async (call) => {
        if (isTreasuryRank(call)) {
          // a slow statement on one connection, cancelled by the server at the timeout
          announce();
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          throw statementTimeout();
        }
        if (isRanking(call)) throw new Error('timeout exceeded when trying to connect');
        return { rows: [metricsRow()] };
      },
      { pageCacheTtlMs: 0 },
    );

    const slow = repo.getRankedVerseRows({ ...baseParams, sort: 'treasury' });
    await held;
    // the pool is saturated: a second request cannot get a connection and opens the breaker
    expect((await repo.getRankedVerseRows({ ...baseParams, sort: 'stakingapr' })).source).toBe(
      'live',
    );
    release();
    expect((await slow).source).toBe('live');

    // the breaker another request opened must still be open
    const opened = calls.length;
    expect((await repo.getRankedVerseRows({ ...baseParams, sort: 'participants' })).source).toBe(
      'live',
    );
    expect(calls).toHaveLength(opened);
  });

  it('does not open the breaker when the first-page retry after a data exception times out', async () => {
    const { repo, calls } = repository(
      (call) => {
        // the boundary statement is bad input; the first-page retry of the same sort is too slow
        if (call.text.includes('m.verse_id) > (')) {
          const error = new Error('invalid input syntax') as Error & { code?: string };
          error.code = '22P02';
          throw error;
        }
        if (isDefaultOrderRank(call)) throw statementTimeout();
        return { rows: [metricsRow({ verse_id: '7' })] };
      },
      { pageCacheTtlMs: 0 },
    );

    const page = await repo.getRankedVerseRows({
      ...baseParams,
      sort: 'createtime',
      order: 'asc',
      cursor: ascCursor('2026-10-01T00:00:00.000000Z'),
    });

    // timed-out retry degrades to live without opening the circuit breaker
    expect(page.source).toBe('live');
    expect(calls.filter(isRanking)).toHaveLength(2);
    const other = await repo.getRankedVerseRows({ ...baseParams, sort: 'endtime' });
    expect(other.source).toBe('db');
    expect(other.rows.map((row) => row.id)).toEqual(['7']);
  });

  it('degrades only its own page in auto mode as well', async () => {
    const ready = STAGES.map((chain_id) => ({ chain_id, backfill_done: true }));
    const { repo } = repository(
      (call) => {
        if (call.text.includes('sync_state')) return { rows: ready };
        if (call.text.includes('service_heartbeat')) {
          return { rows: [{ beat_at: '9999-12-31T00:00:00.000Z' }] };
        }
        if (call.text.includes('m.progress_sort::text AS sort_text')) {
          throw statementTimeout();
        }
        return { rows: [metricsRow({ verse_id: '9' })] };
      },
      { sourceMode: 'auto', pageCacheTtlMs: 0 },
    );

    const timedOut = await repo.getRankedVerseRows({ ...baseParams, sort: 'progress' });
    expect(timedOut.source).toBe('db');
    expect(timedOut.rows.map((row) => row.id)).toEqual(['9']);
    const other = await repo.getRankedVerseRows({ ...baseParams, sort: 'endtime' });
    expect(other.source).toBe('db');
    expect(other.rows.map((row) => row.id)).toEqual(['9']);
  });

  it('re-opens on the half-open probe when that timeout completes a run of three', async () => {
    let now = 1_000;
    let mode: 'timeout' | 'connection' = 'timeout';
    const { repo, calls } = repository(
      (call) => {
        if (isRanking(call)) {
          if (mode === 'timeout') throw statementTimeout();
          throw new Error('down');
        }
        return { rows: [metricsRow()] };
      },
      { pageCacheTtlMs: 0, now: () => now },
    );
    const created = { ...baseParams, sort: 'createtime' };

    // the default order has no fallback, so nothing completes between these two timeouts
    expect((await repo.getRankedVerseRows(created)).source).toBe('live');
    expect((await repo.getRankedVerseRows(created)).source).toBe('live');
    mode = 'connection';
    expect((await repo.getRankedVerseRows({ ...created, sort: 'endtime' })).source).toBe('live');

    // half-open: the probe request's statement times out and is the third of the run
    now += 30_000;
    mode = 'timeout';
    expect((await repo.getRankedVerseRows(created)).source).toBe('live');
    const opened = calls.length;
    expect((await repo.getRankedVerseRows(created)).source).toBe('live');
    expect(calls).toHaveLength(opened);
  });
});

describe('sort-key existence probe', () => {
  const unlocked = (overrides: Partial<RankedVerseParams> = {}): RankedVerseParams => ({
    ...baseParams,
    stage: 'unlocked',
    sort: 'treasury',
    ...overrides,
  });

  it('skips the ranking statement when no verse of the stage carries the sort key', async () => {
    const { repo, calls } = repository((call) => {
      if (isKeyProbe(call)) return { rows: [] };
      if (isStageProbe(call)) return { rows: [{ one: 1 }] };
      return { rows: [metricsRow({ verse_id: '6' })] };
    });

    const page = await repo.getRankedVerseRows(unlocked());

    expect(page.source).toBe('db');
    expect(page.rows.map((row) => row.id)).toEqual(['6']);
    expect(page.nextCursor).toBeNull();
    expect(calls.some(isTreasuryRank)).toBe(false);
    expect(calls.filter(isRanking).map(isDefaultOrderRank)).toEqual([true]);
  });

  it('answers the probe from the metrics side, bounded by the partition', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow()] }));

    await repo.getRankedVerseRows(unlocked());

    const probe = calls.find(isKeyProbe)!;
    // `CROSS JOIN LATERAL` pins the metrics side as the driving relation: a plain EXISTS leaves
    // the join order to the planner, which walks the whole totals index when nothing matches
    expect(probe.text).toContain('CROSS JOIN LATERAL');
    expect(probe.text).not.toContain('EXISTS');
    expect(probe.text).toContain('m.chain_id = $1::int AND m.stage = $2::text');
    expect(probe.text).toContain('t.verse_id = m.verse_id');
    expect(probe.text).toContain('t.treasury_usd IS NOT NULL');
    expect(probe.text.endsWith('LIMIT 1')).toBe(true);
    expect(probe.text).not.toContain('AS sort_text');
    expect(probe.values).toEqual([CHAIN, 'unlocked']);
    expect(calls.filter(isRanking).some(isTreasuryRank)).toBe(true);
  });

  it('keeps an asset with no row out of a cross-asset merge instead of scanning its leg', async () => {
    const { repo, calls } = repository((call) =>
      isKeyProbe(call)
        ? { rows: call.values.includes('UBNB') ? [] : [{ one: 1 }] }
        : { rows: [metricsRow({ verse_id: '1', raise_asset: 'UUSD' })] },
    );

    const page = await repo.getRankedVerseRows(unlocked({ sort: 'marketcap' }));

    expect(page.source).toBe('db');
    const ranking = calls.find((call) => call.text.includes('UNION ALL'))!;
    expect(ranking.text.match(/UNION ALL/g)).toHaveLength(1);
    expect(ranking.values).not.toContain('UBNB');
    expect(ranking.values).toContain('UUSD');
    expect(ranking.values).toContain('UETH');
  });

  it('returns an empty page without a statement when a cursor page meets an absent key', async () => {
    const { repo, calls } = repository((call) =>
      isKeyProbe(call) ? { rows: [] } : { rows: [metricsRow()] },
    );
    const cursor = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor({ stage: 'unlocked', sort: 'treasury' }),
      seg: { '*': { v: '5.000000', id: '9' } },
    });

    const page = await repo.getRankedVerseRows(unlocked({ cursor }));

    expect(page).toEqual({ rows: [], nextCursor: null, source: 'db' });
    expect(calls.filter(isRanking)).toHaveLength(0);
  });

  it('never probes the genesis stage', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow()] }));

    await repo.getRankedVerseRows({ ...baseParams, sort: 'treasury' });
    await repo.getRankedVerseRows({ ...baseParams, sort: 'marketcap' });

    expect(calls.some(isKeyProbe)).toBe(false);
    expect(calls.filter(isRanking)).toHaveLength(2);
  });

  it('caches the probe for 60 s and drops the answer on a write invalidation', async () => {
    let now = 1_000;
    const { repo, calls } = repository(() => ({ rows: [metricsRow()] }), {
      now: () => now,
      pageCacheTtlMs: 0,
    });

    await repo.getRankedVerseRows(unlocked());
    await repo.getRankedVerseRows(unlocked({ order: 'asc' }));
    expect(calls.filter(isKeyProbe)).toHaveLength(1);

    now += 60_001;
    await repo.getRankedVerseRows(unlocked());
    expect(calls.filter(isKeyProbe)).toHaveLength(2);

    repo.invalidatePages();
    await repo.getRankedVerseRows(unlocked({ order: 'asc' }));
    expect(calls.filter(isKeyProbe)).toHaveLength(3);
  });

  it('degrades to live without opening the breaker when the probe times out', async () => {
    const { repo } = repository(
      (call) => {
        if (isKeyProbe(call)) throw statementTimeout();
        return { rows: [metricsRow({ verse_id: '7' })] };
      },
      { pageCacheTtlMs: 0 },
    );

    expect((await repo.getRankedVerseRows(unlocked())).source).toBe('live');
    const other = await repo.getRankedVerseRows({ ...baseParams, sort: 'endtime' });
    expect(other.source).toBe('db');
    expect(other.rows.map((row) => row.id)).toEqual(['7']);
  });

  it('releases a half-open probe when the probe answer lets the page skip the statement', async () => {
    let now = 1_000;
    let fail = true;
    const { repo } = repository(
      (call) => {
        // the treasury statement can never answer here: only the probe can release the breaker
        if (isRanking(call) && (fail || isTreasuryRank(call))) throw new Error('down');
        if (isKeyProbe(call)) return { rows: [] };
        if (isStageProbe(call)) return { rows: [{ one: 1 }] };
        return { rows: [metricsRow({ verse_id: '8' })] };
      },
      { pageCacheTtlMs: 0, now: () => now },
    );

    expect((await repo.getRankedVerseRows(unlocked({ sort: 'createtime' }))).source).toBe('live');

    // half-open probe: the key is absent, so the page is served without a ranking statement
    now += 30_000;
    fail = false;
    const probed = await repo.getRankedVerseRows(unlocked());
    expect(probed.source).toBe('db');
    expect(probed.rows.map((row) => row.id)).toEqual(['8']);

    // the next page reaches the database again (a stuck probe would keep it on live)
    expect((await repo.getRankedVerseRows(unlocked({ sort: 'endtime' }))).source).toBe('db');
  });

  it('returns an empty page for a cursor page when no asset has a row in the stage', async () => {
    const { repo, calls } = repository((call) =>
      isKeyProbe(call) ? { rows: [] } : { rows: [metricsRow({ verse_id: '5' })] },
    );
    const cursor = encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor({ stage: 'unlocked', sort: 'marketcap' }),
      seg: { UUSD: { v: '5', id: '5' }, UETH: null, UBNB: null },
    });

    const page = await repo.getRankedVerseRows(unlocked({ sort: 'marketcap', cursor }));

    expect(page).toEqual({ rows: [], nextCursor: null, source: 'db' });
    expect(calls.filter(isRanking)).toHaveLength(0);
  });

  it('does not pin a probe answer that was already in flight when a write invalidated the pages', async () => {
    let release: () => void = () => {};
    let announce: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      announce = resolve;
    });
    let keyed = false;
    const { repo, calls } = repository(
      async (call) => {
        if (!isKeyProbe(call)) return { rows: [metricsRow({ verse_id: '3' })] };
        if (keyed) return { rows: [{ one: 1 }] };
        // the probe is still reading when the first keyed row of the stage lands
        keyed = true;
        announce();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { rows: [] };
      },
      { pageCacheTtlMs: 0 },
    );

    const stale = repo.getRankedVerseRows(unlocked());
    await held;
    repo.invalidatePages();
    release();
    // the caller that was already waiting still gets the default order it asked for
    expect((await stale).source).toBe('db');
    await repo.getRankedVerseRows(unlocked());

    // the next request must ask again instead of reusing the pre-write "no row" answer
    expect(calls.filter(isKeyProbe)).toHaveLength(2);
    expect(calls.filter(isTreasuryRank)).toHaveLength(1);
    expect(calls.filter(isDefaultOrderRank)).toHaveLength(1);
  });

  it('re-opens the breaker when the page query fails after an existence probe closed a half-open probe', async () => {
    let now = 1_000;
    const { repo, calls } = repository(
      (call) => {
        if (isKeyProbe(call) || call.text.includes('SELECT 1 FROM verse_totals')) {
          return { rows: [metricsRow()] };
        }
        if (isRanking(call)) throw new Error('down');
        return { rows: [metricsRow()] };
      },
      { pageCacheTtlMs: 0, now: () => now },
    );
    const params = { ...baseParams, stage: 'unlocked', sort: 'marketcap' };

    expect((await repo.getRankedVerseRows(params)).source).toBe('live');
    now += 30_000;
    // Half-open request: its probes answer (closing the half-open probe), then the ranking
    // query fails. That fresh failure must re-open the breaker, not be ignored as stale.
    expect((await repo.getRankedVerseRows(params)).source).toBe('live');

    const openedCalls = calls.length;
    expect((await repo.getRankedVerseRows(params)).source).toBe('live');
    expect(calls).toHaveLength(openedCalls);
  });

  it('a request starting after invalidatePages does not join a pre-invalidation in-flight probe', async () => {
    let announce: () => void = () => {};
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      announce = resolve;
    });
    let probeCalls = 0;
    const { repo } = repository(
      async (call) => {
        if (!isKeyProbe(call)) return { rows: [metricsRow({ verse_id: '3' })] };
        probeCalls += 1;
        if (probeCalls === 1) {
          announce();
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return { rows: [{ one: 1 }] };
      },
      { pageCacheTtlMs: 0 },
    );

    const stale = repo.getRankedVerseRows(unlocked());
    await held;
    repo.invalidatePages();
    const fresh = repo.getRankedVerseRows(unlocked());
    const freshResult = await Promise.race([
      fresh,
      new Promise<string>((resolve) => setTimeout(() => resolve('stuck'), 100)),
    ]);
    expect(freshResult).not.toBe('stuck');
    expect((freshResult as { source: string }).source).toBe('db');
    release();
    expect((await stale).source).toBe('db');
  });
});

describe('outage fallback store', () => {
  const created = { ...baseParams, sort: 'createtime' };
  const pageCursor = (index: number) =>
    encodeCursor({
      v: CURSOR_VERSION,
      fp: fingerprintFor({ sort: 'createtime' }),
      seg: {
        '*': {
          v: `2026-10-01T00:00:00.${String(index).padStart(6, '0')}Z`,
          id: String(index + 1),
        },
      },
    });

  it('keeps the first page while a flood of cursor pages passes through', async () => {
    let now = 1_000;
    let down = false;
    const { repo } = repository(
      () => {
        if (down) throw new Error('down');
        return { rows: [metricsRow({ verse_id: '11' })] };
      },
      { now: () => now, livePage: async () => Promise.reject(new Error('graph down')) },
    );

    expect((await repo.getRankedVerseRows(created)).source).toBe('db');
    // more than the 128-entry outage store holds: distinct cursor positions only fill their
    // own store, so the first page survives as the household fallback
    for (let index = 0; index < 200; index += 1) {
      const page = await repo.getRankedVerseRows({ ...created, cursor: pageCursor(index) });
      expect(page.source).toBe('db');
    }

    now += 10_001;
    down = true;
    const outage = await repo.getRankedVerseRows(created);
    expect(outage.source).toBe('db');
    expect(outage.rows.map((row) => row.id)).toEqual(['11']);
  });

  it('still replays a recently served cursor page during an outage', async () => {
    let now = 1_000;
    let down = false;
    const { repo } = repository(
      () => {
        if (down) throw new Error('down');
        return { rows: [metricsRow({ verse_id: '12' })] };
      },
      { now: () => now, livePage: async () => Promise.reject(new Error('graph down')) },
    );
    const cursor = pageCursor(1);

    expect((await repo.getRankedVerseRows({ ...created, cursor })).source).toBe('db');

    now += 10_001;
    down = true;
    const outage = await repo.getRankedVerseRows({ ...created, cursor });
    expect(outage.source).toBe('db');
    expect(outage.rows.map((row) => row.id)).toEqual(['12']);
  });
});

describe('fallback failure classification', () => {
  const lockedTreasury = { ...baseParams, stage: 'locked', sort: 'treasury' };

  it('opens the breaker when the fallback itself hits a connection failure', async () => {
    const { repo, calls } = repository(
      (call) => {
        if (isKeyProbe(call)) return { rows: [{ one: 1 }] };
        if (isRanking(call)) return { rows: [] };
        if (isStageProbe(call)) throw new Error('down');
        return { rows: [] };
      },
      { pageCacheTtlMs: 0 },
    );

    const empty = await repo.getRankedVerseRows(lockedTreasury);
    expect(empty).toEqual({ rows: [], nextCursor: null, source: 'db' });

    // the stage probe inside the fallback could not reach the database: the next page must not
    // be sent to it either
    const before = calls.length;
    const other = await repo.getRankedVerseRows({ ...baseParams, sort: 'endtime' });
    expect(other.source).toBe('live');
    expect(calls).toHaveLength(before);
  });

  it('never opens the breaker for a data exception inside the fallback', async () => {
    const { repo } = repository(
      (call) => {
        if (isKeyProbe(call)) return { rows: [{ one: 1 }] };
        if (isRanking(call)) return { rows: [] };
        if (isStageProbe(call)) {
          const error = new Error('invalid input syntax') as Error & { code?: string };
          error.code = '22P02';
          throw error;
        }
        return { rows: [] };
      },
      { pageCacheTtlMs: 0 },
    );

    await repo.getRankedVerseRows(lockedTreasury);
    expect((await repo.getRankedVerseRows({ ...baseParams, sort: 'endtime' })).source).toBe('db');
  });
});

describe('signed cursors', () => {
  const created = { ...baseParams, sort: 'createtime' as const };
  const ascending = { ...created, order: 'asc' as const };
  const boundary = '2026-10-01T00:00:00.000000Z';
  const signedAsc = (key?: string) =>
    encodeCursor(
      {
        v: CURSOR_VERSION,
        fp: fingerprintFor({ sort: 'createtime', order: 'asc' }),
        seg: { '*': { v: boundary, id: '9' } },
      },
      key,
    );
  const fortyRows = () => ({
    rows: Array.from({ length: 40 }, (_, index) => metricsRow({ verse_id: String(index + 1) })),
  });

  it('signs the cursors it issues: only the deployment that issued one can read it back', async () => {
    const { repo } = repository(fortyRows, { cursorKey: 'key-a' });
    const first = await repo.getRankedVerseRows(created);
    expect(first.nextCursor).not.toBeNull();

    expect(decodeCursor(first.nextCursor, 'key-a')).not.toBeNull();
    expect(decodeCursor(first.nextCursor, 'key-b')).toBeNull();
  });

  it('accepts a boundary this deployment signed', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '5' })] }), {
      cursorKey: 'key-a',
      pageCacheTtlMs: 0,
    });

    await repo.getRankedVerseRows({ ...ascending, cursor: signedAsc('key-a') });

    expect(calls.filter(isRanking).at(-1)!.text).toContain('(m.created_at, m.verse_id) > (');
  });

  it('treats an unsigned boundary as the first page: a forged far boundary never reaches SQL', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '5' })] }), {
      cursorKey: 'key-a',
      pageCacheTtlMs: 0,
    });

    await repo.getRankedVerseRows({ ...ascending, cursor: signedAsc() });

    expect(calls.filter(isRanking).at(-1)!.text).not.toContain('m.verse_id) > (');
  });

  it('treats a boundary signed by another deployment as the first page', async () => {
    const { repo, calls } = repository(() => ({ rows: [metricsRow({ verse_id: '5' })] }), {
      cursorKey: 'key-a',
      pageCacheTtlMs: 0,
    });

    await repo.getRankedVerseRows({ ...ascending, cursor: signedAsc('key-b') });

    expect(calls.filter(isRanking).at(-1)!.text).not.toContain('m.verse_id) > (');
  });
});
// The read pool's deadlines are the only defence against a host that stops answering: the
// server-side statement timeout cannot fire on a statement that never arrives, and an
// unsettled statement would pin the half-open probe. The pool itself needs a live database,
// so its option set is asserted directly.
describe('read-only pool deadlines', () => {
  it('bounds every statement client-side, looser than the server cap', () => {
    const options = readOnlyPoolOptions('postgres://user@db.example/outrun');

    expect(options.query_timeout).toBeGreaterThan(options.statement_timeout);
    // A wedged socket must settle well inside one breaker cooldown (30 s), or `probing`
    // stays pinned and the site serves the live rung long after the database recovered.
    expect(options.query_timeout).toBeLessThanOrEqual(30_000);
    expect(options.connectionTimeoutMillis).toBeLessThan(options.query_timeout);
  });
});

describe('live pagination and failover', () => {
  it('traverses 50 rows across 3 pages in live mode for derived sorts without duplicates or omissions', async () => {
    const dataset = Array.from({ length: 50 }, (_, index) =>
      sampleVerse({ id: String(100 - index), participationSizeUsd: (50 - index) * 100 }),
    );
    const repo = createMetricsRepository({
      pool: null,
      sourceMode: 'live',
      cursorKey: 'live-secret',
      pageCacheTtlMs: 0,
      livePage: async (params, cursor) => {
        let start = cursor?.kind === 'offset' ? cursor.offset : 0;
        if (cursor?.kind === 'offset' && cursor.anchorIds.length > 0) {
          const anchorIndex = dataset.findIndex((row) => cursor.anchorIds.includes(row.id));
          if (anchorIndex >= 0) start = anchorIndex + 1;
        }
        const rows = dataset.slice(start, start + params.limit);
        return {
          rows,
          hasMore: start + rows.length < dataset.length,
          nextOffset: start + rows.length,
        };
      },
    });

    const collected: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await repo.getRankedVerseRows({
        chainId: CHAIN,
        stage: 'genesis',
        sort: 'size',
        order: 'desc',
        limit: 24,
        cursor,
      });
      expect(page.source).toBe('live');
      collected.push(...page.rows.map((row) => row.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor != null);

    expect(pages).toBe(3);
    expect(collected).toHaveLength(50);
    expect(new Set(collected).size).toBe(50);
    expect(collected).toEqual(dataset.map((row) => row.id));
  });

  it('traverses 50 rows across 3 pages in live mode for subgraph timestamp sorts using O(1) (field, id) keyset cursors', async () => {
    const baseSec = 1_760_000_000;
    const dataset = Array.from({ length: 50 }, (_, index) => {
      const sec = baseSec - Math.floor(index / 2);
      const id = String(1000 - index);
      return sampleVerse({
        id,
        createdAt: new Date(sec * 1000).toISOString(),
      });
    });
    const repo = createMetricsRepository({
      pool: null,
      sourceMode: 'live',
      cursorKey: 'live-secret',
      pageCacheTtlMs: 0,
      livePage: async (params, cursor) => {
        let filtered = dataset;
        if (cursor?.kind === 'keyset') {
          const boundarySec = Number(cursor.value);
          const boundaryGraphId = `${CHAIN}-${cursor.verseId}`;
          filtered = dataset.filter((row) => {
            const sec = Math.floor(Date.parse(row.createdAt!) / 1000);
            if (sec < boundarySec) return true;
            if (sec === boundarySec) return `${CHAIN}-${row.id}` < boundaryGraphId;
            return false;
          });
        }
        const rows = filtered.slice(0, params.limit);
        return { rows, hasMore: filtered.length > params.limit };
      },
    });

    const collected: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await repo.getRankedVerseRows({
        chainId: CHAIN,
        stage: 'genesis',
        sort: 'createtime',
        order: 'desc',
        limit: 24,
        cursor,
      });
      expect(page.source).toBe('live');
      collected.push(...page.rows.map((row) => row.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor != null);

    expect(pages).toBe(3);
    expect(collected).toHaveLength(50);
    expect(new Set(collected).size).toBe(50);
    expect(collected).toEqual(dataset.map((row) => row.id));
  });

  it('reports effectiveSort=createtime and derivedSortsDisabled when live derived sort hits the 1000-row cap', async () => {
    const repo = createMetricsRepository({
      pool: null,
      sourceMode: 'live',
      cursorKey: 'live-secret',
      pageCacheTtlMs: 0,
      livePage: async () => ({
        rows: [sampleVerse({ id: '900', createdAt: '2026-10-01T00:00:00.000Z' })],
        hasMore: true,
        derivedFallbackToDefault: true,
        derivedSortsDisabled: true,
      }),
    });

    const page = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'locked',
      sort: 'marketcap',
      order: 'desc',
      limit: 24,
    });

    expect(page.source).toBe('live');
    expect(page.effectiveSort).toBe('createtime');
    expect(page.derivedSortsDisabled).toBe(true);
    expect(page.nextCursor).not.toBeNull();
    const decoded = decodeCursor(page.nextCursor, 'live-secret');
    expect(decoded?.fp).toBe(
      fingerprintFor({ stage: 'locked', sort: 'createtime', order: 'desc' }),
    );
    expect(decoded?.seg['*']).toEqual({ v: '2026-10-01T00:00:00.000Z', id: '900' });
  });

  it('rejects tampered live cursors and resets to page one', async () => {
    const seenCursors: unknown[] = [];
    const repo = createMetricsRepository({
      pool: null,
      sourceMode: 'live',
      cursorKey: 'live-secret',
      pageCacheTtlMs: 0,
      livePage: async (_params, cursor) => {
        seenCursors.push(cursor);
        return { rows: [sampleVerse({ id: '1' })], hasMore: false };
      },
    });

    const forged = encodeCursor(
      {
        v: CURSOR_VERSION,
        fp: fingerprintFor({ sort: 'size' }),
        seg: {},
        live: { o: 48, id: '12' },
      },
      'wrong-secret',
    );
    await repo.getRankedVerseRows({ ...baseParams, sort: 'size', cursor: forged });
    expect(seenCursors).toEqual([null]);
  });

  it('keeps live timestamp cursor payload O(1) (<512 bytes) with 78-digit uint256 verseIds and rejects __proto__ / mixed live envelopes', () => {
    const hugeId = '1' + '9'.repeat(77);
    const encoded = encodeCursor(
      {
        v: CURSOR_VERSION,
        fp: fingerprintFor({ stage: 'genesis', sort: 'createtime', order: 'desc' }),
        seg: { '*': { v: '2026-10-01T00:00:00.000Z', id: hugeId } },
        live: { engine: 'live', cap: true },
      },
      'secret',
    );
    expect(encoded.length).toBeLessThan(512);
    const decoded = decodeCursor(encoded, 'secret');
    expect(decoded?.seg['*']).toEqual({ v: '2026-10-01T00:00:00.000Z', id: hugeId });
    expect(decoded?.live).toEqual({ engine: 'live', cap: true });

    const protoPayload = Buffer.from(
      `{"v":${CURSOR_VERSION},"fp":"abcdef12","seg":{"__proto__":{"v":"1","id":"1"},"*":{"v":"1","id":"1"}}}`,
      'utf8',
    ).toString('base64url');
    expect(decodeCursor(protoPayload, null)).toBeNull();

    const mixedLive = Buffer.from(
      JSON.stringify({
        v: CURSOR_VERSION,
        fp: 'abcdef12',
        seg: {},
        live: { o: 24, id: '1', engine: 'live' },
      }),
      'utf8',
    ).toString('base64url');
    expect(decodeCursor(mixedLive, null)).toBeNull();
  });

  it('Sticky Session: live native and derived cursors stay on live when DB recovers mid-scroll, while page 1 resumes DB', async () => {
    let dbDown = true;
    let now = 1_000;
    const { repo } = repository(
      (call) => {
        if (dbDown && isRanking(call)) throw new Error('down');
        return { rows: [metricsRow({ verse_id: '101', raise_asset: 'UETH', size_uasset: '500' })] };
      },
      {
        sourceMode: 'db',
        now: () => now,
        pageCacheTtlMs: 0,
        livePage: async (_params, cursor) => {
          if (!cursor) {
            return {
              rows: [sampleVerse({ id: '9', createdAt: '2026-10-01T00:00:00.000Z' })],
              hasMore: true,
              nextOffset: 1,
            };
          }
          return {
            rows: [sampleVerse({ id: '8', createdAt: '2026-09-30T00:00:00.000Z' })],
            hasMore: false,
            nextOffset: 2,
          };
        },
      },
    );

    const liveTs1 = await repo.getRankedVerseRows({ ...baseParams, sort: 'createtime', limit: 1 });
    const liveDerived1 = await repo.getRankedVerseRows({ ...baseParams, sort: 'size', limit: 1 });
    expect(liveTs1.source).toBe('live');
    expect(liveDerived1.source).toBe('live');

    dbDown = false;
    now += 30_000;

    const liveTs2 = await repo.getRankedVerseRows({
      ...baseParams,
      sort: 'createtime',
      limit: 1,
      cursor: liveTs1.nextCursor,
    });
    expect(liveTs2.source).toBe('live');
    expect(liveTs2.rows.map((row) => row.id)).toEqual(['8']);

    const liveDerived2 = await repo.getRankedVerseRows({
      ...baseParams,
      sort: 'size',
      limit: 1,
      cursor: liveDerived1.nextCursor,
    });
    expect(liveDerived2.source).toBe('live');
    expect(liveDerived2.rows.map((row) => row.id)).toEqual(['8']);

    const freshDb1 = await repo.getRankedVerseRows({ ...baseParams, sort: 'size', limit: 1 });
    expect(freshDb1.source).toBe('db');
    expect(freshDb1.rows.map((row) => row.id)).toEqual(['101']);
  });

  it('persists derivedSortsDisabled across pages via cursor live.cap even after 30s LRU expiry', async () => {
    let call = 0;
    const repo = createMetricsRepository({
      pool: null,
      sourceMode: 'live',
      cursorKey: 'live-secret',
      pageCacheTtlMs: 0,
      livePage: async () => {
        call += 1;
        if (call === 1) {
          return {
            rows: [sampleVerse({ id: '900', createdAt: '2026-10-02T00:00:00.000Z' })],
            hasMore: true,
            derivedFallbackToDefault: true,
            derivedSortsDisabled: true,
          };
        }
        return {
          rows: [sampleVerse({ id: '899', createdAt: '2026-10-01T00:00:00.000Z' })],
          hasMore: true,
        };
      },
    });

    const p1 = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'locked',
      sort: 'marketcap',
      order: 'desc',
      limit: 1,
    });
    expect(p1.effectiveSort).toBe('createtime');
    expect(p1.derivedSortsDisabled).toBe(true);
    expect(decodeCursor(p1.nextCursor, 'live-secret')?.live).toEqual({ engine: 'live', cap: true });

    const p2 = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'locked',
      sort: 'createtime',
      order: 'desc',
      limit: 1,
      cursor: p1.nextCursor,
    });
    expect(p2.derivedSortsDisabled).toBe(true);
    expect(decodeCursor(p2.nextCursor, 'live-secret')?.live).toEqual({ engine: 'live', cap: true });
  });

  it('coalesces concurrent getMetricTotals calls and clears cached totals on invalidatePages', async () => {
    let queryCount = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pool: MetricsPool = {
      async query() {
        queryCount += 1;
        if (queryCount === 1) await gate;
        return { rows: [{ deployed_verse_count: queryCount * 10 }] };
      },
    };
    const repo = createMetricsRepository({ pool, sourceMode: 'db', metricTotalsTtlMs: 60_000 });

    const [a, b] = await Promise.all([
      repo.getMetricTotals(),
      (() => {
        const p = repo.getMetricTotals();
        release();
        return p;
      })(),
    ]);
    expect(queryCount).toBe(1);
    expect(a).toEqual({ deployedVerseCount: 10, source: 'db' });
    expect(b).toEqual({ deployedVerseCount: 10, source: 'db' });

    repo.invalidatePages();
    const after = await repo.getMetricTotals();
    expect(queryCount).toBe(2);
    expect(after).toEqual({ deployedVerseCount: 20, source: 'db' });
  });

  it('ignores stale in-flight getMetricTotals failure after invalidatePages', async () => {
    let queryCount = 0;
    let rejectFirst!: (error: Error) => void;
    const firstQuery = new Promise<{ rows: Array<{ deployed_verse_count: number }> }>(
      (_, reject) => {
        rejectFirst = reject;
      },
    );
    const pool: MetricsPool = {
      async query() {
        queryCount += 1;
        if (queryCount === 1) return firstQuery;
        return { rows: [{ deployed_verse_count: 42 }] };
      },
    };
    const repo = createMetricsRepository({ pool, sourceMode: 'db', metricTotalsTtlMs: 60_000 });

    const stale = repo.getMetricTotals();
    repo.invalidatePages();
    const fresh = await repo.getMetricTotals();
    expect(fresh).toEqual({ deployedVerseCount: 42, source: 'db' });

    rejectFirst(new Error('stale timeout'));
    expect(await stale).toBeNull();

    const cached = await repo.getMetricTotals();
    expect(cached).toEqual({ deployedVerseCount: 42, source: 'db' });
    expect(queryCount).toBe(2);
  });

  it('warms canonical createtime cache on cap fallback so redirect avoids double fetch', async () => {
    let liveCalls = 0;
    const repo = createMetricsRepository({
      pool: null,
      sourceMode: 'live',
      cursorKey: 'live-secret',
      livePage: async (params) => {
        liveCalls += 1;
        return {
          rows: [
            sampleVerse({
              id: '10',
              stage: 'locked',
              createdAt: '2026-04-02T00:00:00.000Z',
            }),
          ],
          hasMore: true,
          derivedFallbackToDefault: params.sort === 'marketcap',
          derivedSortsDisabled: true,
        };
      },
    });

    const p1 = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'locked',
      sort: 'marketcap',
      order: 'desc',
      limit: 1,
    });
    expect(p1.effectiveSort).toBe('createtime');
    expect(liveCalls).toBe(1);

    const redirected = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'locked',
      sort: 'createtime',
      order: 'desc',
      limit: 1,
    });
    expect(redirected.rows.map((row) => row.id)).toEqual(['10']);
    expect(redirected.derivedSortsDisabled).toBe(true);
    expect(liveCalls).toBe(1);
  });
});
