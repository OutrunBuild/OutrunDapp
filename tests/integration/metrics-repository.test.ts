// Real-Postgres contract for the ranked verse repository: the three-way merge order really
// equals native value × current USD price, keyset pagination has no gaps or duplicates (ties
// included), null rows stay out while real zeros stay in, 2^200 verse ids round-trip, and the
// intended indexes serve both ascending and descending scans.
//
//   DATABASE_URL_TEST=postgres:///outrun_test?host=/var/run/postgresql pnpm exec vitest run tests/integration/metrics-repository.test.ts
//
// The suite owns its schema (DROP/CREATE verse_metrics + sync_state), so point it at a
// scratch database only. `DATABASE_URL_TEST=''` skips the suite (the setup file defaults it
// to the local socket database, which is why a plain `pnpm test` runs it on a dev machine).
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { decodeCursor } from '../../lib/data/cursor';
import { createMetricsRepository, type MetricsPool } from '../../lib/data/metrics-repository';
import { sampleVerse } from '../support/verse';

const DATABASE_URL_TEST = process.env.DATABASE_URL_TEST ?? '';
const EXPECTED_CHAINS = [421614, 84532, 11155111] as const;

const DDL = `
DROP TABLE IF EXISTS verse_metrics;
DROP TABLE IF EXISTS sync_state;
CREATE TABLE verse_metrics (
  verse_id            numeric(78,0) NOT NULL,
  chain_id            integer       NOT NULL,
  stage               text          NOT NULL,
  raise_asset         text          NOT NULL,
  flash_genesis       boolean       NOT NULL,
  landed_chain_ids    integer[]     NOT NULL,
  created_at          timestamptz,
  genesis_raised      numeric(78,0) NOT NULL DEFAULT 0,
  leverage_interest   numeric(78,0) NOT NULL DEFAULT 0,
  preorder_raised     numeric(78,0) NOT NULL DEFAULT 0,
  local_supply        numeric(78,0),
  local_holders       integer,
  local_market_value_uasset  numeric(78,0),
  size_uasset         numeric(78,0) NOT NULL DEFAULT 0,
  progress_sort       numeric(18,6),
  chain_market_cap_uasset numeric(78,0),
  market_cap_uasset   numeric(78,0),
  omni_raised         numeric(78,0),
  omni_holders        integer,
  omni_supply         numeric(78,0),
  volume_uasset_24h   numeric(78,0),
  ends_at             timestamptz,
  unlocks_at          timestamptz,
  staking_apr         numeric(20,6),
  treasury_assets     jsonb NOT NULL DEFAULT '{}'::jsonb,
  treasury_usd        numeric(38,6),
  omni_complete       boolean NOT NULL DEFAULT false,
  omni_as_of          timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (verse_id, chain_id)
);
CREATE INDEX verse_rank_size    ON verse_metrics (chain_id, stage, raise_asset, size_uasset DESC, verse_id DESC);
CREATE INDEX verse_rank_mc      ON verse_metrics (chain_id, stage, raise_asset, market_cap_uasset DESC, verse_id DESC);
CREATE INDEX verse_rank_vol     ON verse_metrics (chain_id, stage, raise_asset, volume_uasset_24h DESC, verse_id DESC);
CREATE INDEX verse_rank_prog    ON verse_metrics (chain_id, stage, progress_sort DESC, verse_id DESC);
CREATE INDEX verse_rank_hold    ON verse_metrics (chain_id, stage, omni_holders DESC, verse_id DESC);
CREATE INDEX verse_rank_treas   ON verse_metrics (chain_id, stage, treasury_usd DESC, verse_id DESC);
CREATE INDEX verse_rank_apr     ON verse_metrics (chain_id, stage, staking_apr DESC, verse_id DESC);
CREATE INDEX verse_rank_created ON verse_metrics (chain_id, stage, created_at DESC, verse_id DESC);
CREATE INDEX verse_rank_end     ON verse_metrics (chain_id, stage, ends_at DESC, verse_id DESC);
CREATE INDEX verse_rank_unlock  ON verse_metrics (chain_id, stage, unlocks_at DESC, verse_id DESC);
CREATE INDEX verse_chain_asset  ON verse_metrics (chain_id, raise_asset, stage);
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
    await pgPool.query(
      `INSERT INTO verse_metrics
        (verse_id, chain_id, stage, raise_asset, flash_genesis, landed_chain_ids, created_at,
         genesis_raised, leverage_interest, preorder_raised, local_holders,
         size_uasset, progress_sort, market_cap_uasset, omni_raised, omni_holders,
         volume_uasset_24h, staking_apr, treasury_usd, ends_at, unlocks_at)
       VALUES
        ($1::numeric, $2::int, $3, $4, false, ARRAY[$2::int], $5::timestamptz,
         $6::numeric, '0', '0', $7::int,
         $8::numeric, $9::numeric, $10::numeric, $8::numeric, $7::int,
         $11::numeric, $12::numeric, $13::numeric,
         '2026-11-01T00:00:00Z', '2027-11-01T00:00:00Z')`,
      [
        String(row.id),
        row.chain ?? 421614,
        row.stage ?? 'genesis',
        row.asset,
        row.createdAt === undefined ? '2026-10-01T00:00:00Z' : row.createdAt,
        row.size ?? '0',
        row.holders ?? 0,
        row.size ?? '0',
        row.progress ?? null,
        row.marketCap ?? null,
        row.volume ?? null,
        row.apr ?? null,
        row.treasury ?? null,
      ],
    );
  }
}

const rankingCall = () =>
  calls
    .filter(
      (call) =>
        call.text.includes('FROM verse_metrics') &&
        !call.text.includes('SELECT 1 FROM verse_metrics'),
    )
    .at(-1);

type PlanNode = {
  'Node Type': string;
  'Index Name'?: string;
  'Scan Direction'?: string;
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
    await pgPool.query('TRUNCATE verse_metrics, sync_state');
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
    expect(sql).toContain('m.market_cap_uasset IS NOT NULL');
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
    expect(indexNames.filter((name) => name === 'verse_rank_mc')).toHaveLength(3);
  }, 120_000);
});

async function seedLarge(count: number) {
  await pgPool.query(
    `INSERT INTO verse_metrics
      (verse_id, chain_id, stage, raise_asset, flash_genesis, landed_chain_ids, created_at,
       size_uasset, market_cap_uasset, volume_uasset_24h, omni_holders, progress_sort,
       staking_apr, treasury_usd)
     SELECT g,
            84532,
            'genesis',
            CASE g % 3 WHEN 0 THEN 'UUSD' WHEN 1 THEN 'UETH' ELSE 'UBNB' END,
            false,
            ARRAY[84532],
            now() - (g || ' seconds')::interval,
            (g::numeric * 1000000000000000000),
            (g::numeric * 1000000000000000000),
            (g::numeric * 1000000000000000000),
            (g % 10000)::int,
            (g::numeric * 1.5),
            (g::numeric / 1000000),
            (g::numeric / 1000000)
     FROM generate_series(1, $1::int) AS g`,
    [count],
  );
  await pgPool.query('ANALYZE verse_metrics');
}
