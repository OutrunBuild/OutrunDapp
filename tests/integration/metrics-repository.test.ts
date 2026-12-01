// Real-Postgres contract for the ranked verse repository. Verse-level scalars live in
// verse_totals and per-chain values in verse_metrics, so these tests seed both tables and check
// the split: the three-way merge order really equals native value × current USD price, keyset
// pagination has no gaps or duplicates (ties included), null rows stay out while real zeros stay
// in, 2^200 verse ids round-trip, a verse-level sort is driven by the totals index, and verse
// fields prefer totals while per-chain fields prefer metrics.
//
//   DATABASE_URL_TEST=postgres:///outrun_test?host=/var/run/postgresql pnpm exec vitest run tests/integration/metrics-repository.test.ts
//
// The suite owns its schema (DROP/CREATE verse_metrics + sync_state), so point it at a
// scratch database only. `DATABASE_URL_TEST=''` skips the suite (the setup file defaults it
// to the local socket database, which is why a plain `pnpm test` runs it on a dev machine).
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { decodeCursor } from '../../lib/data/cursor';
import { createMetricsRepository, type MetricsPool } from '../../lib/data/metrics-repository';
import { sampleVerse } from '../support/verse';

const DATABASE_URL_TEST = process.env.DATABASE_URL_TEST ?? '';
const EXPECTED_CHAINS = [421614, 84532, 11155111] as const;

const DDL = `
DROP TABLE IF EXISTS verse_metrics;
DROP TABLE IF EXISTS verse_totals;
DROP TABLE IF EXISTS sync_state;
CREATE TABLE verse_totals (
  verse_id            numeric(78,0) PRIMARY KEY,
  raise_asset         text          NOT NULL,
  flash_genesis       boolean       NOT NULL DEFAULT false,
  landed_chain_ids    integer[]     NOT NULL DEFAULT '{}',
  market_cap_uasset   numeric(78,0),
  size_uasset         numeric(78,0),
  omni_raised         numeric(78,0),
  omni_holders        integer,
  omni_supply         numeric(78,0),
  volume_uasset_24h   numeric(78,0),
  staking_apr         numeric(20,6),
  treasury_assets     jsonb NOT NULL DEFAULT '{}'::jsonb,
  treasury_usd        numeric(38,6),
  omni_complete       boolean NOT NULL DEFAULT false,
  omni_as_of          timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verse_totals_market_cap ON verse_totals (raise_asset, market_cap_uasset DESC, verse_id DESC)
  WHERE market_cap_uasset IS NOT NULL;
CREATE INDEX verse_totals_size ON verse_totals (raise_asset, size_uasset DESC, verse_id DESC)
  WHERE size_uasset IS NOT NULL;
CREATE INDEX verse_totals_volume ON verse_totals (raise_asset, volume_uasset_24h DESC, verse_id DESC)
  WHERE volume_uasset_24h IS NOT NULL;
CREATE INDEX verse_totals_holders ON verse_totals (omni_holders DESC, verse_id DESC);
CREATE INDEX verse_totals_apr ON verse_totals (staking_apr DESC, verse_id DESC);
CREATE INDEX verse_totals_treasury ON verse_totals (treasury_usd DESC, verse_id DESC)
  WHERE treasury_usd IS NOT NULL;

CREATE TABLE verse_metrics (
  verse_id            numeric(78,0) NOT NULL,
  chain_id            integer       NOT NULL,
  stage               text          NOT NULL,
  created_at          timestamptz,
  genesis_raised      numeric(78,0) NOT NULL DEFAULT 0,
  leverage_interest   numeric(78,0) NOT NULL DEFAULT 0,
  preorder_raised     numeric(78,0) NOT NULL DEFAULT 0,
  local_supply        numeric(78,0),
  local_holders       integer,
  local_market_value_uasset  numeric(78,0),
  chain_market_cap_uasset numeric(78,0),
  progress_sort       numeric(18,6),
  ends_at             timestamptz,
  unlocks_at          timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (verse_id, chain_id)
);
CREATE INDEX verse_rank_prog    ON verse_metrics (chain_id, stage, progress_sort DESC, verse_id DESC);
CREATE INDEX verse_rank_created ON verse_metrics (chain_id, stage, created_at DESC, verse_id DESC);
CREATE INDEX verse_rank_end     ON verse_metrics (chain_id, stage, ends_at DESC, verse_id DESC);
CREATE INDEX verse_rank_unlock  ON verse_metrics (chain_id, stage, unlocks_at DESC, verse_id DESC);
CREATE INDEX verse_metrics_stage_verse ON verse_metrics (verse_id) WHERE stage IN ('locked', 'unlocked');
CREATE TABLE sync_state (
  chain_id              integer PRIMARY KEY,
  backfill_done         boolean NOT NULL DEFAULT false,
  last_activity_ts      bigint NOT NULL DEFAULT 0,
  last_activity_verse   numeric(78,0),
  scanned_through_ts    bigint NOT NULL DEFAULT 0,
  scanned_through_block bigint NOT NULL DEFAULT 0,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
`;

type Seed = {
  id: string | number;
  asset: 'UUSD' | 'UETH' | 'UBNB';
  chain?: number;
  stage?: string;
  marketCap?: string | null;
  size?: string;
  volume?: string | null;
  holders?: number | null;
  progress?: string | null;
  apr?: string | null;
  treasury?: string | null;
  createdAt?: string | null;
};

type Call = { text: string; values: readonly unknown[] };

let pgPool: Pool;
let pool: MetricsPool;
let calls: Call[];

const priceOf = async (symbol: string) => ({ UUSD: 1, UETH: 3000, UBNB: 600 })[symbol] ?? null;

function makeRepository(overrides: Partial<Parameters<typeof createMetricsRepository>[0]> = {}) {
  return createMetricsRepository({
    pool,
    sourceMode: 'db',
    // The suite hand-builds cursors; signing is covered by the unit suite.
    cursorKey: null,
    expectedChainIds: EXPECTED_CHAINS,
    priceOf,
    loadCards: async (_chainId, ids) =>
      new Map(ids.map((id) => [id, sampleVerse({ id, name: `Verse ${id}` })])),
    livePage: async () => [sampleVerse({ id: 'live' })],
    searchPage: async () => [sampleVerse({ id: 'search' })],
    ...overrides,
  });
}

async function insertSeed(rows: readonly Seed[]) {
  for (const row of rows) {
    const id = String(row.id);
    const chain = row.chain ?? 421614;
    // Verse-level scalars are one row per verse; per-chain values are the (verse, chain) row.
    await pgPool.query(
      `INSERT INTO verse_totals
        (verse_id, raise_asset, flash_genesis, landed_chain_ids, market_cap_uasset,
         size_uasset, omni_raised, omni_holders, volume_uasset_24h, staking_apr, treasury_usd)
       VALUES
        ($1::numeric, $2, false, ARRAY[$3::int], $4::numeric, $5::numeric, $5::numeric,
         $6::int, $7::numeric, $8::numeric, $9::numeric)
       ON CONFLICT (verse_id) DO NOTHING`,
      [
        id,
        row.asset,
        chain,
        row.marketCap ?? null,
        row.size ?? '0',
        row.holders ?? 0,
        row.volume ?? null,
        row.apr ?? null,
        row.treasury ?? null,
      ],
    );
    await pgPool.query(
      `INSERT INTO verse_metrics
        (verse_id, chain_id, stage, created_at, genesis_raised, leverage_interest,
         preorder_raised, local_holders, progress_sort, ends_at, unlocks_at)
       VALUES
        ($1::numeric, $2::int, $3, $4::timestamptz, '0', '0', '0', $5::int, $6::numeric,
         '2026-11-01T00:00:00Z', '2027-11-01T00:00:00Z')
       ON CONFLICT (verse_id, chain_id) DO NOTHING`,
      [
        id,
        chain,
        row.stage ?? 'genesis',
        row.createdAt === undefined ? '2026-10-01T00:00:00Z' : row.createdAt,
        row.holders ?? 0,
        row.progress ?? null,
      ],
    );
  }
}

const rankingCall = () => calls.filter((call) => call.text.includes('AS sort_text')).at(-1);

type PlanNode = {
  'Node Type': string;
  'Index Name'?: string;
  'Scan Direction'?: string;
  'Actual Rows'?: number;
  'Relation Name'?: string;
  Plans?: PlanNode[];
};

function planNodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(planNodes)];
}

async function explain(call: Call): Promise<PlanNode[]> {
  const result = await pgPool.query<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
    `EXPLAIN (FORMAT JSON) ${call.text}`,
    call.values as unknown[],
  );
  return planNodes(result.rows[0]!['QUERY PLAN'][0]!.Plan);
}

/** ANALYZE variant: same plan shape plus the rows each node actually touched. */
async function explainAnalyze(call: Call): Promise<PlanNode[]> {
  const result = await pgPool.query<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
    `EXPLAIN (ANALYZE, FORMAT JSON) ${call.text}`,
    call.values as unknown[],
  );
  return planNodes(result.rows[0]!['QUERY PLAN'][0]!.Plan);
}

describe.skipIf(!DATABASE_URL_TEST)('metrics repository (real Postgres)', () => {
  beforeAll(async () => {
    pgPool = new Pool({ connectionString: DATABASE_URL_TEST, max: 2 });
    await pgPool.query(DDL);
    calls = [];
    pool = {
      async query(text: string, values: readonly unknown[] = []) {
        const result = await pgPool.query(text, values as unknown[]);
        calls.push({ text, values: [...values] });
        return { rows: result.rows as Record<string, unknown>[] };
      },
    };
  });

  beforeEach(async () => {
    await pgPool.query('TRUNCATE verse_metrics, verse_totals, sync_state');
    calls.length = 0;
  });

  afterAll(async () => {
    await pgPool?.end();
  });

  it('orders mixed assets by native value × current USD price with a verse_id tie-break', async () => {
    // 1 UUSD = $1, 1 UETH = $3000, 1 UBNB = $600 (unit prices so ties are exact)
    await insertSeed([
      { id: 1, asset: 'UUSD', marketCap: '100000000000000000000', size: '100000000000000000000' },
      { id: 2, asset: 'UETH', marketCap: '1000000000000000000', size: '1000000000000000000' },
      { id: 3, asset: 'UBNB', marketCap: '10000000000000000000', size: '10000000000000000000' },
      { id: 4, asset: 'UETH', marketCap: '2000000000000000000', size: '2000000000000000000' },
      { id: 5, asset: 'UUSD', marketCap: '0', size: '0' },
      { id: 6, asset: 'UUSD', marketCap: null, size: '5000000000000000000' },
      { id: 7, asset: 'UBNB', marketCap: '2000000000000000000', size: '2000000000000000000' },
    ]);
    const repo = makeRepository();

    const result = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      limit: 24,
    });

    // id 4 and id 3 tie at 6e21 USD; the higher verse_id wins the DESC tie-break.
    expect(result.rows.map((row) => row.id)).toEqual(['4', '3', '2', '7', '1', '5']);
    expect(result.source).toBe('db');
    // null never appears; a real zero is last, not filtered
    expect(result.rows.map((row) => row.id)).not.toContain('6');

    const sql = rankingCall()!.text;
    expect(sql.match(/UNION ALL/g)).toHaveLength(2);
    expect(sql).toContain('* u.usd');
    expect(sql).toContain('t.market_cap_uasset IS NOT NULL');
  });

  it('pages through equal sort values without gaps or duplicates', async () => {
    const rows: Seed[] = [];
    for (let id = 1000; id < 1030; id += 1) {
      rows.push({
        id,
        asset: id % 3 === 0 ? 'UUSD' : id % 3 === 1 ? 'UETH' : 'UBNB',
        chain: 11155111,
        stage: 'locked',
        marketCap: '500000000000000000000',
      });
    }
    rows.push({ id: 2000, asset: 'UUSD', chain: 11155111, stage: 'locked', marketCap: '0' });
    rows.push({ id: 2001, asset: 'UUSD', chain: 11155111, stage: 'locked', marketCap: null });
    await insertSeed(rows);

    // Every asset is $1 for this page, so the 30 equal native values tie across assets and
    // only verse_id DESC can order them.
    const repo = makeRepository({ priceOf: async () => 1 });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const result = await repo.getRankedVerseRows({
        chainId: 11155111,
        stage: 'locked',
        mode: 'all',
        sort: 'marketcap',
        order: 'desc',
        cursor,
        limit: 7,
      });
      seen.push(...result.rows.map((row) => row.id));
      if (result.nextCursor === null) break;
      cursor = result.nextCursor;
    }

    const expected = [...Array.from({ length: 30 }, (_, index) => String(1029 - index)), '2000'];
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).not.toContain('2001');
  });

  it('pages date keysets by microsecond-precise timestamps', async () => {
    await insertSeed([
      { id: 301, asset: 'UUSD', chain: 84532, createdAt: '2026-05-01T00:00:00.000001Z' },
      { id: 302, asset: 'UUSD', chain: 84532, createdAt: '2026-05-01T00:00:00.000002Z' },
      { id: 303, asset: 'UUSD', chain: 84532, createdAt: '2026-05-01T00:00:00.000003Z' },
    ]);
    const repo = makeRepository();

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const result = await repo.getRankedVerseRows({
        chainId: 84532,
        stage: 'genesis',
        mode: 'all',
        sort: 'createtime',
        order: 'desc',
        cursor,
        limit: 1,
      });
      seen.push(...result.rows.map((row) => row.id));
      if (result.nextCursor === null) break;
      cursor = result.nextCursor;
    }

    expect(seen).toEqual(['303', '302', '301']);
  });

  it('does not repeat or skip rows when the price feed blips between pages', async () => {
    await insertSeed(
      Array.from({ length: 20 }, (_, index) => ({
        id: index + 1,
        asset: 'UUSD' as const,
        marketCap: String((21 - (index + 1)) * 10 ** 18),
      })),
    );
    let priceUp = true;
    const repo = makeRepository({
      priceOf: async (symbol) =>
        priceUp ? ({ UUSD: 1, UETH: 3000, UBNB: 600 }[symbol] ?? null) : null,
    });

    const first = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      limit: 7,
    });
    expect(first.source).toBe('db');
    expect(first.nextCursor).not.toBeNull();
    const seen = first.rows.map((row) => row.id);

    priceUp = false;
    const degraded = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      cursor: first.nextCursor,
      limit: 7,
    });
    expect(degraded.source).not.toBe('db');
    expect(degraded.rows).toHaveLength(0);

    priceUp = true;
    let cursor = first.nextCursor;
    for (let page = 0; page < 10; page += 1) {
      const result = await repo.getRankedVerseRows({
        chainId: 421614,
        stage: 'genesis',
        mode: 'all',
        sort: 'marketcap',
        order: 'desc',
        cursor,
        limit: 7,
      });
      expect(result.source).toBe('db');
      seen.push(...result.rows.map((row) => row.id));
      if (result.nextCursor === null) break;
      cursor = result.nextCursor;
    }

    // mc desc = id asc; the blip consumed no rows, so the resume has no gap or duplicate
    expect(seen).toEqual(Array.from({ length: 20 }, (_, index) => String(index + 1)));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('degrades only when an unpriced asset has rows to compare', async () => {
    await insertSeed([
      { id: 1, asset: 'UUSD', marketCap: '100000000000000000000' },
      { id: 2, asset: 'UETH', marketCap: '1000000000000000000' },
    ]);
    const priceOf = async (symbol: string) =>
      symbol === 'UBNB' ? null : symbol === 'UETH' ? 3000 : 1;
    const params = {
      chainId: 421614,
      stage: 'genesis',
      mode: 'all' as const,
      sort: 'marketcap',
      order: 'desc' as const,
      limit: 24,
    };

    const withoutRows = makeRepository({ priceOf });
    const ranked = await withoutRows.getRankedVerseRows(params);
    expect(ranked.source).toBe('db');
    expect(ranked.rows.map((row) => row.id)).toEqual(['2', '1']);
    const merged = rankingCall()!;
    expect(merged.text.match(/UNION ALL/g)).toHaveLength(1);
    expect(merged.values).not.toContain('UBNB');

    await insertSeed([{ id: 3, asset: 'UBNB', marketCap: '1000000000000000000' }]);
    const withRows = makeRepository({ priceOf });
    const degraded = await withRows.getRankedVerseRows(params);
    expect(degraded.source).not.toBe('db');
  });

  it('serves the default order when the sort key is null on every row of a non-empty stage (spec §15②)', async () => {
    await insertSeed([
      { id: 31, asset: 'UUSD', stage: 'locked', createdAt: '2026-10-03T00:00:00Z' },
      { id: 32, asset: 'UUSD', stage: 'locked', createdAt: '2026-10-02T00:00:00Z' },
      { id: 33, asset: 'UUSD', stage: 'locked', createdAt: '2026-10-01T00:00:00Z' },
    ]);
    const repo = makeRepository();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const page = await repo.getRankedVerseRows({
        chainId: 421614,
        stage: 'locked',
        mode: 'all',
        sort: 'marketcap',
        order: 'desc',
        limit: 24,
      });

      // market_cap is NULL on every row: the empty ranked page falls back to created_at order
      expect(page.source).toBe('db');
      expect(page.rows.map((row) => row.id)).toEqual(['31', '32', '33']);
      expect(page.nextCursor).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      const probe = calls.find((call) => call.text.includes('SELECT 1 FROM verse_metrics m'))!;
      expect(probe.values).toEqual([421614, 'locked']);
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps a never-computed size a null omni slot instead of a fabricated 0 (F-007 fallback)', async () => {
    await insertSeed([
      { id: 41, asset: 'UUSD', stage: 'locked', createdAt: '2026-10-02T00:00:00Z' },
      {
        id: 42,
        asset: 'UUSD',
        stage: 'locked',
        createdAt: '2026-10-01T00:00:00Z',
        size: '3000000000000000000',
      },
    ]);
    // omni not yet written for either verse; verse 41 additionally has a totals row the
    // price lane created before any lane computed a size (migration 008's target state)
    await pgPool.query(
      `UPDATE verse_totals SET omni_raised = NULL, omni_holders = NULL,
         size_uasset = NULL WHERE verse_id = 41::numeric`,
    );
    await pgPool.query(
      `UPDATE verse_totals SET omni_raised = NULL, omni_holders = NULL WHERE verse_id = 42::numeric`,
    );

    const repo = makeRepository();
    const page = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'locked',
      mode: 'all',
      sort: 'createtime',
      order: 'desc',
      limit: 24,
    });

    const byId = new Map(page.rows.map((row) => [row.id, row]));
    // computed size → the readable-chain fallback publishes it
    expect(byId.get('42')!.omniRaised).toBe(3);
    // never-computed size → null slot, not 0
    expect(byId.get('41')!.omniRaised).toBeNull();
  });

  it('round-trips a 2^200 verse id through the cursor', async () => {
    const huge = (2n ** 200n).toString();
    await insertSeed([
      { id: huge, asset: 'UUSD', marketCap: '500000000000000000000' },
      { id: 2, asset: 'UUSD', marketCap: '100000000000000000000' },
    ]);
    const repo = makeRepository();

    const first = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      limit: 1,
    });
    expect(first.rows.map((row) => row.id)).toEqual([huge]);
    expect(first.nextCursor).not.toBeNull();
    const decoded = decodeCursor(first.nextCursor!);
    expect(decoded?.seg.UUSD?.id).toBe(huge);
    expect(decoded?.seg.UUSD?.v).toBe('500000000000000000000');

    const second = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      cursor: first.nextCursor,
      limit: 1,
    });
    expect(second.rows.map((row) => row.id)).toEqual(['2']);
    expect(second.nextCursor).toBeNull();
  });

  it('backfills a missing card from the extra 8 ids', async () => {
    await insertSeed(
      Array.from({ length: 20 }, (_, index) => ({
        id: index + 1,
        asset: 'UUSD' as const,
        marketCap: String((20 - index) * 10 ** 18),
      })),
    );
    const repo = makeRepository({
      loadCards: async (_chainId, ids) =>
        new Map(ids.filter((id) => id !== '1').map((id) => [id, sampleVerse({ id })])),
    });

    const result = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      limit: 3,
    });

    // id 1 (highest value) has no Graph card; the over-read fills from 2, 3, 4.
    expect(result.rows.map((row) => row.id)).toEqual(['2', '3', '4']);
  });

  it('uses the intended index with no Seq Scan or Sort for single-key sorts', async () => {
    await seedLarge(100_000);
    const repo = makeRepository({ loadCards: async () => new Map() });

    await repo.getRankedVerseRows({
      chainId: 84532,
      stage: 'genesis',
      mode: 'all',
      sort: 'createtime',
      order: 'desc',
      limit: 24,
    });
    const nodes = await explain(rankingCall()!);
    expect(nodes.some((node) => node['Node Type'] === 'Seq Scan')).toBe(false);
    expect(nodes.some((node) => node['Node Type'] === 'Sort')).toBe(false);
    const scan = nodes.find((node) => node['Node Type'].includes('Index'));
    expect(scan?.['Index Name']).toBe('verse_rank_created');
  }, 120_000);

  it('scans the created-at index backwards for ascending pages', async () => {
    await seedLarge(100_000);
    const repo = makeRepository({ loadCards: async () => new Map() });
    const cursor = null;
    await repo.getRankedVerseRows({
      chainId: 84532,
      stage: 'genesis',
      mode: 'all',
      sort: 'createtime',
      order: 'asc',
      cursor,
      limit: 24,
    });
    const nodes = await explain(rankingCall()!);
    expect(nodes.some((node) => node['Node Type'] === 'Seq Scan')).toBe(false);
    expect(nodes.some((node) => node['Node Type'] === 'Sort')).toBe(false);
    expect(nodes.some((node) => node['Scan Direction'] === 'Backward')).toBe(true);
  }, 120_000);

  it('uses one index scan per asset leg for the merged market-cap sort', async () => {
    await seedLarge(100_000);
    const repo = makeRepository({ loadCards: async () => new Map() });
    await repo.getRankedVerseRows({
      chainId: 84532,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      limit: 24,
    });
    const nodes = await explain(rankingCall()!);
    expect(nodes.some((node) => node['Node Type'] === 'Seq Scan')).toBe(false);
    const indexNames = nodes
      .filter((node) => node['Node Type'].includes('Index'))
      .map((node) => node['Index Name']);
    expect(indexNames.filter((name) => name === 'verse_totals_market_cap')).toHaveLength(3);
  }, 120_000);

  it('drives a verse-level sort from the totals index at 1% and 30% selectivity', async () => {
    await seedSelectivity(100_000);
    const repo = makeRepository({ loadCards: async () => new Map() });

    const examined: Record<string, number> = {};
    for (const [band, stage] of [
      ['1%', 'locked'],
      ['30%', 'unlocked'],
    ] as const) {
      await repo.getRankedVerseRows({
        chainId: 421614,
        stage,
        mode: 'all',
        sort: 'marketcap',
        order: 'desc',
        limit: 24,
      });
      const nodes = await explainAnalyze(rankingCall()!);
      expect(nodes.some((node) => node['Node Type'] === 'Seq Scan')).toBe(false);
      const totalsScans = nodes.filter(
        (node) =>
          (node['Node Type'] === 'Index Scan' || node['Node Type'] === 'Index Only Scan') &&
          node['Index Name'] === 'verse_totals_market_cap',
      );
      // Only the UUSD leg has seeded rows; UETH and UBNB have none in the stage, so the
      // existence probe drops their legs instead of letting them scan for nothing.
      expect(totalsScans).toHaveLength(1);
      examined[band] = Math.max(...totalsScans.map((node) => node['Actual Rows'] ?? 0));
    }
    console.info(
      `[plan] verse_totals_market_cap examined rows: 1%=${examined['1%']} 30%=${examined['30%']}`,
    );
    // The ordered index yields the page after a small slicing of the index.
    expect(examined['1%']).toBeGreaterThan(0);
    expect(examined['1%']).toBeLessThanOrEqual(10_000);
    expect(examined['30%']).toBeGreaterThan(0);
    expect(examined['30%']).toBeLessThanOrEqual(1_000);
  }, 120_000);

  it('does not run the sort statement when the stage holds no row for the sort key (0% band)', async () => {
    await seedEmptyKeyBand(100_000);
    const repo = makeRepository({ loadCards: async () => new Map() });
    const request = (sort: string) =>
      repo.getRankedVerseRows({
        chainId: 421614,
        stage: 'unlocked',
        mode: 'all',
        sort,
        order: 'desc' as const,
        limit: 24,
      });
    const keyProbes = () =>
      calls.filter((call) => call.text.startsWith('SELECT 1 AS ranked FROM verse_metrics m'));

    const page = await request('stakingapr');

    // spec §15②: the default order straight from the database, without walking the
    // staking_apr index (99,000 keyed rows, none of them in this stage)
    expect(page.source).toBe('db');
    expect(page.nextCursor).toBeNull();
    const ranking = calls.filter((call) => call.text.includes('AS sort_text'));
    expect(ranking).toHaveLength(1);
    expect(ranking[0]!.text).toContain('m.created_at IS NOT NULL');
    await expectProbeBoundedByPartition(keyProbes().at(-1)!);

    // cross-asset: UETH has rows in genesis and none in this stage, so its leg is dropped
    // (UBNB is never raised), and the asset-scoped probe is bounded the same way
    const merge = await request('marketcap');
    expect(merge.source).toBe('db');
    const merged = calls.filter((call) => call.text.includes('ORDER BY sort_value')).at(-1)!;
    expect(merged.text).not.toContain('UNION ALL');
    expect(merged.values).toContain('UUSD');
    expect(merged.values).not.toContain('UETH');
    expect(merged.values).not.toContain('UBNB');
    await expectProbeBoundedByPartition(keyProbes().find((call) => call.values.includes('UETH'))!);
  }, 120_000);

  it('prefers totals for verse-level fields and metrics for per-chain fields', async () => {
    await pgPool.query(
      `INSERT INTO verse_totals
         (verse_id, raise_asset, landed_chain_ids, market_cap_uasset, size_uasset,
          omni_raised, omni_holders, volume_uasset_24h, staking_apr, treasury_usd)
       VALUES ($1::numeric, 'UUSD', ARRAY[421614, 84532], $2::numeric, $3::numeric,
               $4::numeric, 9, $5::numeric, '12.500000', '999.000000')`,
      [
        '77',
        '100000000000000000000',
        '700000000000000000000',
        '500000000000000000000',
        '50000000000000000000',
      ],
    );
    await pgPool.query(
      `INSERT INTO verse_metrics
         (verse_id, chain_id, stage, created_at, genesis_raised, leverage_interest,
          preorder_raised, local_holders, progress_sort, ends_at, unlocks_at)
       VALUES ($1::numeric, 421614, 'genesis', '2026-10-01T00:00:00Z',
               '100000000000000000000', '0', '0', 3, '50.000000',
               '2026-11-01T00:00:00Z', '2027-11-01T00:00:00Z')`,
      ['77'],
    );

    const result = await makeRepository({ priceOf: async () => 1 }).getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      limit: 24,
    });

    const row = result.rows[0]!;
    // Verse-level slots come from verse_totals (one row per verse).
    expect(row.marketCapUsd).toBe(100);
    expect(row.volume24h).toBe(50);
    expect(row.omniRaised).toBe(500);
    expect(row.omniParticipantCount).toBe(9);
    expect(row.participationSize).toBe(700);
    expect(row.stakingApr).toBeCloseTo(1250, 9);
    expect(row.treasuryFundUsd).toBeCloseTo(999, 9);
    expect(row.deployedChainIds).toEqual([421614, 84532]);
    // Per-chain slots come from verse_metrics (the viewed chain's own row).
    expect(row.participantCount).toBe(3);
    expect(row.normalRaised).toBe(100);
  });

  it('falls back to partial verse-level sums when the lane has not completed the omni write', async () => {
    await pgPool.query(
      `INSERT INTO verse_totals
         (verse_id, raise_asset, landed_chain_ids, size_uasset, market_cap_uasset)
       VALUES ($1::numeric, 'UUSD', ARRAY[421614, 84532], $2::numeric, $3::numeric)`,
      ['78', '700000000000000000000', '100000000000000000000'],
    );
    await pgPool.query(
      `INSERT INTO verse_metrics
         (verse_id, chain_id, stage, created_at, genesis_raised, leverage_interest,
          preorder_raised, local_holders, progress_sort)
       VALUES
         ($1::numeric, 421614, 'genesis', '2026-10-01T00:00:00Z',
          '100000000000000000000', '0', '0', 3, '50.000000'),
         ($1::numeric, 84532, 'genesis', '2026-10-01T00:00:00Z',
          '500000000000000000000', '100000000000000000000', '0', 4, '50.000000')`,
      ['78'],
    );

    const result = await makeRepository({ priceOf: async () => 1 }).getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      limit: 24,
    });

    const row = result.rows.find((entry) => entry.id === '78')!;
    // One stale chain never blanks the slot (user ruling): the raised total falls back to the
    // unconditional size_uasset sum, the count to the stored per-chain holders sum, and the
    // size sort key keeps its USD value.
    expect(row.omniRaised).toBe(700);
    expect(row.omniParticipantCount).toBe(7);
    expect(row.participationSize).toBe(700);
    expect(row.participationSizeUsd).toBe(700);
  });

  it('counts distinct deployed verse ids in the index, not the 1000-row Graph window', async () => {
    await seedDeployed(5000, 'locked');
    await seedDeployed(200, 'genesis', 10_001);

    expect(await makeRepository().getMetricTotals()).toEqual({
      deployedVerseCount: 5000,
      source: 'db',
    });
  });

  it('does not read the index while a chain is still backfilling', async () => {
    await seedDeployed(10, 'locked');
    await pgPool.query(
      `INSERT INTO sync_state (chain_id, backfill_done)
       VALUES (421614, false), (84532, true), (11155111, true)`,
    );
    calls.length = 0;

    expect(await makeRepository({ sourceMode: 'auto' }).getMetricTotals()).toBeNull();
    expect(calls.some((call) => call.text.includes('count(DISTINCT verse_id)'))).toBe(false);
  });
});

async function seedDeployed(count: number, stage: string, offset = 0) {
  await pgPool.query(
    `INSERT INTO verse_metrics (verse_id, chain_id, stage)
     SELECT g + $2::int,
            421614,
            CASE WHEN $3::text = 'locked' AND g % 4 = 0 THEN 'unlocked' ELSE $3::text END
     FROM generate_series(1, $1::int) AS g`,
    [count, offset, stage],
  );
}

async function seedLarge(count: number) {
  await pgPool.query(
    `INSERT INTO verse_metrics
      (verse_id, chain_id, stage, created_at, progress_sort)
     SELECT g,
            84532,
            'genesis',
            now() - (g || ' seconds')::interval,
            (g::numeric * 1.5)
     FROM generate_series(1, $1::int) AS g`,
    [count],
  );
  await pgPool.query(
    `INSERT INTO verse_totals
      (verse_id, raise_asset, flash_genesis, landed_chain_ids,
       size_uasset, market_cap_uasset, volume_uasset_24h, omni_holders,
       staking_apr, treasury_usd)
     SELECT g,
            CASE g % 3 WHEN 0 THEN 'UUSD' WHEN 1 THEN 'UETH' ELSE 'UBNB' END,
            false,
            ARRAY[84532],
            (g::numeric * 1000000000000000000),
            (g::numeric * 1000000000000000000),
            (g::numeric * 1000000000000000000),
            (g % 10000)::int,
            (g::numeric / 1000000),
            (g::numeric / 1000000)
     FROM generate_series(1, $1::int) AS g`,
    [count],
  );
  await pgPool.query('ANALYZE verse_metrics');
  await pgPool.query('ANALYZE verse_totals');
}

/** 100k verses on one chain with a ~1% and a ~30% (chain, stage) band. */
async function seedSelectivity(count: number) {
  await pgPool.query(
    `INSERT INTO verse_metrics (verse_id, chain_id, stage)
     SELECT g, 421614,
            CASE WHEN g % 100 = 0 THEN 'locked'
                 WHEN g % 100 BETWEEN 1 AND 30 THEN 'unlocked'
                 ELSE 'genesis' END
     FROM generate_series(1, $1::int) AS g`,
    [count],
  );
  await pgPool.query(
    `INSERT INTO verse_totals (verse_id, raise_asset, size_uasset, market_cap_uasset)
     SELECT g, 'UUSD', g, g FROM generate_series(1, $1::int) AS g`,
    [count],
  );
  await pgPool.query('ANALYZE verse_metrics');
  await pgPool.query('ANALYZE verse_totals');
}

/** 100k verses on one chain: every 100th is unlocked, and `staking_apr` is set on every verse
 *  except that band, so the sort index still holds 99,000 keyed rows — none in the stage.
 *  UETH is raised only outside the band: the asset has rows elsewhere and none in the stage. */
async function seedEmptyKeyBand(count: number) {
  await pgPool.query(
    `INSERT INTO verse_metrics (verse_id, chain_id, stage, created_at)
     SELECT g, 421614,
            CASE WHEN g % 100 = 0 THEN 'unlocked' ELSE 'genesis' END,
            now() - (g || ' seconds')::interval
     FROM generate_series(1, $1::int) AS g`,
    [count],
  );
  await pgPool.query(
    `INSERT INTO verse_totals (verse_id, raise_asset, staking_apr, market_cap_uasset)
     SELECT g,
            CASE WHEN g % 100 <> 0 AND g % 3 = 1 THEN 'UETH' ELSE 'UUSD' END,
            CASE WHEN g % 100 = 0 THEN NULL ELSE g::numeric / 1000000 END,
            g
     FROM generate_series(1, $1::int) AS g`,
    [count],
  );
  await pgPool.query('ANALYZE verse_metrics');
  await pgPool.query('ANALYZE verse_totals');
}

/** The existence probe must be bounded by the (chain, stage) partition — 1,000 rows in the
 *  seed above: the metrics side reads those rows, totals is touched one primary-key probe per
 *  row and never walked as a keyed index. */
async function expectProbeBoundedByPartition(call: Call) {
  const nodes = await explainAnalyze(call);
  expect(nodes.some((node) => node['Node Type'] === 'Seq Scan')).toBe(false);
  const metricsScan = nodes.find((node) => node['Relation Name'] === 'verse_metrics')!;
  expect(metricsScan['Actual Rows']!).toBeLessThanOrEqual(1_100);
  const totalsScan = nodes.find((node) => node['Relation Name'] === 'verse_totals')!;
  expect(totalsScan['Index Name']).toBe('verse_totals_pkey');
  expect(totalsScan['Actual Rows']!).toBeLessThanOrEqual(1);
}
