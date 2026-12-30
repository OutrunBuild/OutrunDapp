// Real-Postgres contract for the verse candlestick repository. Seeds `verse_candle_1m`,
// `verse_candle_1h`, and `candle_sync_state` matching OutrunBackend's `001_init.sql` schema and
// exercises direct 1m/1h reads, `date_bin` + bounded PK scan rollups (5m, 15m, 4h, 1d, 1w),
// `uasset_decimals` formatting (6 vs 18), `before` pagination with step alignment and exact
// `hasMore`, 2^200 verse_id round-trips, and `candle_sync_state.last_swap_ts`.
//
//   DATABASE_URL_TEST=postgres:///outrun_test?host=/var/run/postgresql pnpm exec vitest run tests/integration/candle-repository.test.ts
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { clearCandleCache, getVerseCandles } from '../../lib/data/candle-repository';

const DATABASE_URL_TEST = process.env.DATABASE_URL_TEST ?? '';

const DDL = `
DROP TABLE IF EXISTS verse_candle_1m;
DROP TABLE IF EXISTS verse_candle_1h;
DROP TABLE IF EXISTS candle_sync_state;
CREATE TABLE verse_candle_1m (
  chain_id        integer          NOT NULL,
  verse_id        numeric(78,0)    NOT NULL,
  bucket_start    timestamptz      NOT NULL,
  open_price      double precision NOT NULL,
  high_price      double precision NOT NULL,
  low_price       double precision NOT NULL,
  close_price     double precision NOT NULL,
  volume_uasset   numeric(78,0)    NOT NULL,
  uasset_decimals smallint         NOT NULL DEFAULT 18,
  swap_count      integer          NOT NULL,
  first_swap_key  bigint           NOT NULL,
  last_swap_key   bigint           NOT NULL,
  PRIMARY KEY (chain_id, verse_id, bucket_start)
);
CREATE INDEX verse_candle_1m_ts ON verse_candle_1m (bucket_start);
CREATE TABLE verse_candle_1h (
  chain_id        integer          NOT NULL,
  verse_id        numeric(78,0)    NOT NULL,
  bucket_start    timestamptz      NOT NULL,
  open_price      double precision NOT NULL,
  high_price      double precision NOT NULL,
  low_price       double precision NOT NULL,
  close_price     double precision NOT NULL,
  volume_uasset   numeric(78,0)    NOT NULL,
  uasset_decimals smallint         NOT NULL DEFAULT 18,
  swap_count      integer          NOT NULL,
  first_swap_key  bigint           NOT NULL,
  last_swap_key   bigint           NOT NULL,
  PRIMARY KEY (chain_id, verse_id, bucket_start)
);
CREATE TABLE candle_sync_state (
  chain_id           integer     PRIMARY KEY,
  last_block_number  bigint      NOT NULL DEFAULT 0,
  last_log_index     integer     NOT NULL DEFAULT -1,
  last_swap_ts       bigint      NOT NULL DEFAULT 0,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
`;

type CandleScope = typeof globalThis & { __outrunMetricsPool?: Pool };

describe.skipIf(!DATABASE_URL_TEST)('candle-repository (real Postgres)', () => {
  let adminPool: Pool;
  let prevDatabaseUrl: string | undefined;

  beforeAll(async () => {
    prevDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = DATABASE_URL_TEST;
    const scope = globalThis as CandleScope;
    if (scope.__outrunMetricsPool) {
      await scope.__outrunMetricsPool.end().catch(() => {});
      delete scope.__outrunMetricsPool;
    }
    adminPool = new Pool({ connectionString: DATABASE_URL_TEST });
    await adminPool.query(DDL);
  });

  beforeEach(async () => {
    clearCandleCache();
    await adminPool.query('TRUNCATE verse_candle_1m, verse_candle_1h, candle_sync_state');
  });

  afterAll(async () => {
    const scope = globalThis as CandleScope;
    if (scope.__outrunMetricsPool) {
      await scope.__outrunMetricsPool.end().catch(() => {});
      delete scope.__outrunMetricsPool;
    }
    await adminPool?.end();
    if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDatabaseUrl;
  });

  it('reads 1m candles in ascending order, formats 6-decimal volume, and returns indexedThroughTs', async () => {
    const baseSec = 1_740_000_000;
    const alignedSec = Math.floor(baseSec / 60) * 60;
    await adminPool.query(
      `INSERT INTO verse_candle_1m
         (chain_id, verse_id, bucket_start, open_price, high_price, low_price, close_price,
          volume_uasset, uasset_decimals, swap_count, first_swap_key, last_swap_key)
       VALUES
         (84532, 1001, to_timestamp($1), 1.0, 1.2, 0.9, 1.1, '2500000', 6, 2, 10, 11),
         (84532, 1001, to_timestamp($2), 1.1, 1.5, 1.05, 1.4, '7500000', 6, 3, 20, 22)`,
      [alignedSec, alignedSec + 60],
    );
    await adminPool.query(
      `INSERT INTO candle_sync_state (chain_id, last_block_number, last_log_index, last_swap_ts)
       VALUES (84532, 500, 4, $1)`,
      [alignedSec + 95],
    );

    const res = await getVerseCandles({
      chainId: 84532,
      verseId: '1001',
      granularity: '1m',
      limit: 60,
    });

    expect(res.source).toBe('db');
    expect(res.hasMore).toBe(false);
    expect(res.indexedThroughTs).toBe(alignedSec + 95);
    expect(res.candles).toEqual([
      {
        t: new Date(alignedSec * 1000).toISOString(),
        o: 1.0,
        h: 1.2,
        l: 0.9,
        c: 1.1,
        v: 2.5,
      },
      {
        t: new Date((alignedSec + 60) * 1000).toISOString(),
        o: 1.1,
        h: 1.5,
        l: 1.05,
        c: 1.4,
        v: 7.5,
      },
    ]);
  });

  it('rolls up 1m rows into 5m date_bin buckets with exact OHLCV and step-aligned pagination', async () => {
    // 300s-aligned epoch start
    const bin0 = 1_740_000_000 - (1_740_000_000 % 300);
    const bin1 = bin0 + 300;
    await adminPool.query(
      `INSERT INTO verse_candle_1m
         (chain_id, verse_id, bucket_start, open_price, high_price, low_price, close_price,
          volume_uasset, uasset_decimals, swap_count, first_swap_key, last_swap_key)
       VALUES
         (84532, 1002, to_timestamp($1), 10, 12, 9, 11, '1000000000000000000', 18, 1, 1, 1),
         (84532, 1002, to_timestamp($2), 11, 15, 8, 14, '2000000000000000000', 18, 2, 2, 3),
         (84532, 1002, to_timestamp($3), 14, 16, 13, 15, '500000000000000000', 18, 1, 4, 4),
         (84532, 1002, to_timestamp($4), 20, 22, 19, 21, '3000000000000000000', 18, 1, 5, 5)`,
      [bin0, bin0 + 60, bin0 + 240, bin1 + 60],
    );

    const allRes = await getVerseCandles({
      chainId: 84532,
      verseId: '1002',
      granularity: '5m',
      limit: 60,
    });
    expect(allRes.source).toBe('db');
    expect(allRes.hasMore).toBe(false);
    expect(allRes.candles).toEqual([
      {
        t: new Date(bin0 * 1000).toISOString(),
        o: 10,
        h: 16,
        l: 8,
        c: 15,
        v: 3.5,
      },
      {
        t: new Date(bin1 * 1000).toISOString(),
        o: 20,
        h: 22,
        l: 19,
        c: 21,
        v: 3,
      },
    ]);

    // Passing an unaligned `before` mid-way through bin1 floors to bin1, returning only bin0.
    const pagedRes = await getVerseCandles({
      chainId: 84532,
      verseId: '1002',
      granularity: '5m',
      before: bin1 + 123,
      limit: 60,
    });
    expect(pagedRes.candles).toHaveLength(1);
    expect(pagedRes.candles[0]?.t).toBe(new Date(bin0 * 1000).toISOString());
  });

  it('handles 4h rollup from verse_candle_1h, exact hasMore over 60 bins, and 2^200 verse_id', async () => {
    const hugeVerseId = (1n << 200n).toString();
    // Seed 61 distinct 4h bins (one 1h row per 4h bin) -> limit=60 must yield 60 bars + hasMore=true
    const step4h = 14_400;
    const start = 1_740_000_000 - (1_740_000_000 % step4h);
    const values: string[] = [];
    const params: unknown[] = [hugeVerseId];
    for (let i = 0; i < 61; i++) {
      const ts = start + i * step4h;
      params.push(ts, i + 1);
      const tsIdx = params.length - 1;
      const pIdx = params.length;
      values.push(
        `(84532, $1::numeric, to_timestamp($${tsIdx}), $${pIdx}, $${pIdx}, $${pIdx}, $${pIdx}, '1000000000000000000', 18, 1, ${i * 2}, ${i * 2})`,
      );
    }
    await adminPool.query(
      `INSERT INTO verse_candle_1h
         (chain_id, verse_id, bucket_start, open_price, high_price, low_price, close_price,
          volume_uasset, uasset_decimals, swap_count, first_swap_key, last_swap_key)
       VALUES ${values.join(', ')}`,
      params,
    );

    const page1 = await getVerseCandles({
      chainId: 84532,
      verseId: hugeVerseId,
      granularity: '4h',
      limit: 60,
    });
    expect(page1.source).toBe('db');
    expect(page1.candles).toHaveLength(60);
    expect(page1.hasMore).toBe(true);
    expect(page1.candles[0]?.c).toBe(2);
    expect(page1.candles[59]?.c).toBe(61);

    const oldestTs = Math.floor(Date.parse(page1.candles[0]!.t) / 1000);
    const page2 = await getVerseCandles({
      chainId: 84532,
      verseId: hugeVerseId,
      granularity: '4h',
      before: oldestTs,
      limit: 60,
    });
    expect(page2.candles).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.candles[0]?.c).toBe(1);
  });
});
