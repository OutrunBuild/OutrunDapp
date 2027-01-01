// Pool fee APR legs: the graph reader (pool discovery by currency pair → windowed
// PoolFee(lp) sums, pair-keyed order-insensitively) and the pure 7d fee-APR fold
// (uAsset-denominated ratio, fail-closed on unpriceable legs, honest zero on a fee-less
// window).
import { describe, expect, it } from 'vitest';

import { buildGraphRepository } from '../../../lib/data/graph/graph-repository';
import type { GraphPort } from '../../../lib/data/graph/graph-port';
import { resolveOutrunChain } from '../../../lib/web3/chains.server';
import { poolFeeApr7d } from '../../../lib/data/onchain-source';

const ENV = {
  ALCHEMY_KEY_ARB_SEPOLIA: 'k',
  INFURA_KEY_ARB_SEPOLIA: 'k',
  ALCHEMY_KEY_BASE_SEPOLIA: 'k',
  INFURA_KEY_BASE_SEPOLIA: 'k',
  ALCHEMY_KEY_ETHEREUM_SEPOLIA: 'k',
  INFURA_KEY_ETHEREUM_SEPOLIA: 'k',
  SUBGRAPH_ENDPOINT_ARB_SEPOLIA: 'https://api.thegraph.com/deployments/id/arb',
  SUBGRAPH_ENDPOINT_BASE_SEPOLIA: 'https://api.thegraph.com/deployments/id/base',
  SUBGRAPH_ENDPOINT_ETHEREUM_SEPOLIA: 'https://api.thegraph.com/deployments/id/sep',
} as Record<string, string>;

const MEME = '0xmeme'.padEnd(42, '0');
const UUSD = '0xuusd'.padEnd(42, '0');
const POL = '0xpol'.padEnd(42, '0');

/** Hour-bucket rows as the index-time rollup serves them (several hour rows per pair may
 * arrive — the reader must fold them into one per-currency sum). `rollupDeployed = false`
 * models a pre-rollup endpoint: the bucket entity is unknown → GraphQL errors → the reader
 * must fall back to the raw event query (served from the same rows). */
class FeePort implements GraphPort {
  calls: Array<{ document: string; variables?: Record<string, unknown> }> = [];
  failFees = false;
  /** zero-based bucket page whose query fails while earlier pages answer */
  failBucketPage: number | null = null;
  rollupDeployed = true;
  constructor(
    private readonly pools: Array<{ poolId: string; currency0: string; currency1: string }>,
    private readonly buckets: Array<{ poolId: string; currency: string; amountLp: string }>,
  ) {}
  async query<T>(
    _endpoint: string,
    document: string,
    variables?: Record<string, unknown>,
  ): Promise<import('../../../lib/data/graph/graph-port').GraphResponse<T>> {
    this.calls.push({ document, variables });
    if (document.includes('PoolIdsByCurrencies')) {
      return {
        data: { pools: this.pools } as unknown as T,
        meta: { block: { number: 1_000, hasIndexingErrors: false } },
      };
    }
    const ids = new Set((variables?.ids as string[]) ?? []);
    const skip = (variables?.skip as number) ?? 0;
    const rows = this.buckets.filter((row) => ids.has(row.poolId)).slice(skip, skip + 1000);
    if (document.includes('PoolLpFeeBuckets')) {
      if (this.failBucketPage != null && skip === this.failBucketPage * 1000) {
        throw new Error('graph endpoint HTTP 502');
      }
      if (this.failFees || !this.rollupDeployed) {
        throw new Error("graph query errors: Cannot query field 'poolFeeHourDatas'");
      }
      return {
        data: { poolFeeHourDatas: rows } as unknown as T,
        meta: { block: { number: 1_000, hasIndexingErrors: false } },
      };
    }
    if (document.includes('PoolLpFees')) {
      if (this.failFees) throw new Error('graph endpoint HTTP 502');
      return {
        data: {
          poolFees: rows.map((row) => ({
            poolId: row.poolId,
            currency: row.currency,
            amount: row.amountLp,
          })),
        } as unknown as T,
        meta: { block: { number: 1_000, hasIndexingErrors: false } },
      };
    }
    throw new Error('unexpected query');
  }
}

describe('ENV fixture', () => {
  it('resolves every provisioned chain through the real registry', () => {
    for (const chainId of [11155111, 421614, 84532]) {
      expect(resolveOutrunChain(chainId, ENV).status).toBe('ok');
    }
  });
});

describe('getPoolLpFeesSince', () => {
  it('groups windowed lp fees per pool, pair key normalized across token ordering', async () => {
    const port = new FeePort(
      [
        // subgraph token ordering reversed relative to the caller's POOL_SIDES
        { poolId: '0xpool1', currency0: UUSD, currency1: MEME },
        { poolId: '0xpool2', currency0: POL, currency1: UUSD },
      ],
      // two hour rows for the same pool+currency fold into one sum
      [
        { poolId: '0xpool1', currency: MEME, amountLp: '1000000000000000000' },
        { poolId: '0xpool1', currency: MEME, amountLp: '500000000000000000' },
        { poolId: '0xpool1', currency: UUSD.toUpperCase(), amountLp: '2000000000000000000' },
        { poolId: '0xpool2', currency: UUSD, amountLp: '700000000000000000' },
      ],
    );
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    const r = await repo.getPoolLpFeesSince(421614, [MEME, UUSD, POL], 1_700_000_000);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    const mainKey = [MEME, UUSD].sort().join(':');
    const polKey = [POL, UUSD].sort().join(':');
    expect(r.data.get(mainKey)).toEqual(
      new Map([
        [MEME, 1_500_000_000_000_000_000n],
        [UUSD.toLowerCase(), 2_000_000_000_000_000_000n],
      ]),
    );
    expect(r.data.get(polKey)).toEqual(new Map([[UUSD.toLowerCase(), 700_000_000_000_000_000n]]));
  });

  it('creates empty fee buckets for discovered pools with no fee events (honest zero face)', async () => {
    const port = new FeePort([{ poolId: '0xpool1', currency0: MEME, currency1: UUSD }], []);
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    const r = await repo.getPoolLpFeesSince(421614, [MEME, UUSD], 1_700_000_000);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data.get([MEME, UUSD].sort().join(':'))).toEqual(new Map());
  });

  it('fee-query transport failure → unavailable, never a throw or a partial sum', async () => {
    const port = new FeePort(
      [{ poolId: '0xpool1', currency0: MEME, currency1: UUSD }],
      [{ poolId: '0xpool1', currency: MEME, amountLp: '1' }],
    );
    port.failFees = true;
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    const r = await repo.getPoolLpFeesSince(421614, [MEME, UUSD], 1_700_000_000);
    expect(r.status).toBe('unavailable');
  });

  it('partial bucket pagination failure → unavailable, never a mixed bucket+raw sum', async () => {
    const port = new FeePort(
      [{ poolId: '0xpool1', currency0: MEME, currency1: UUSD }],
      Array.from({ length: 1000 }, () => ({
        poolId: '0xpool1',
        currency: MEME,
        amountLp: '1',
      })),
    );
    port.failBucketPage = 1;
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    const r = await repo.getPoolLpFeesSince(421614, [MEME, UUSD], 1_700_000_000);
    expect(r.status).toBe('unavailable');
    // The bucket entity exists (page 0 answered); a mid-pagination transport failure must not
    // fall back to raw events or surface the partial bucket sum.
    expect(port.calls.some((c) => c.document.includes('PoolLpFees('))).toBe(false);
  });

  it('pre-rollup endpoint (bucket entity unknown) falls back to raw event pagination', async () => {
    const port = new FeePort(
      [{ poolId: '0xpool1', currency0: MEME, currency1: UUSD }],
      [{ poolId: '0xpool1', currency: MEME, amountLp: '900000000000000000' }],
    );
    port.rollupDeployed = false;
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    const r = await repo.getPoolLpFeesSince(421614, [MEME, UUSD], 1_700_000_000);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data.get([MEME, UUSD].sort().join(':'))).toEqual(
      new Map([[MEME, 900_000_000_000_000_000n]]),
    );
    // both legs ran: the bucket probe failed, the event query answered
    expect(port.calls.some((c) => c.document.includes('PoolLpFeeBuckets'))).toBe(true);
    expect(port.calls.some((c) => c.document.includes('PoolLpFees('))).toBe(true);
  });

  it('rollup answering → the raw-event fallback never runs', async () => {
    const port = new FeePort(
      [{ poolId: '0xpool1', currency0: MEME, currency1: UUSD }],
      [{ poolId: '0xpool1', currency: MEME, amountLp: '900000000000000000' }],
    );
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    await repo.getPoolLpFeesSince(421614, [MEME, UUSD], 1_700_000_000);
    expect(port.calls.some((c) => c.document.includes('PoolLpFees('))).toBe(false);
  });

  it('empty currency set short-circuits without a query', async () => {
    const port = new FeePort([], []);
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    const r = await repo.getPoolLpFeesSince(421614, [], 1_700_000_000);
    expect(r.status).toBe('ok');
    expect(port.calls.length).toBe(0);
  });
});

describe('poolFeeApr7d', () => {
  const E = 10n ** 18n;
  const price = (currency: string) => (currency === MEME ? 0.5 : currency === UUSD ? 1 : null);
  const decimals = () => 18;

  it('annualizes uAsset-denominated fees over the pool TVL: 10/1000 × 365/7', () => {
    // 10 meme @0.5 + 5 uAsset @1 = 10 uAsset of fees; TVL 1000 uAsset
    const apr = poolFeeApr7d({
      fees: new Map([
        [MEME, 10n * E],
        [UUSD, 5n * E],
      ]),
      priceUAsset: price,
      decimals,
      tvlUAsset: 1000,
    });
    expect(apr).toBeCloseTo((10 / 1000) * (365 / 7), 10);
  });

  it('a currency the caller cannot price nulls the whole figure (fail-closed)', () => {
    const apr = poolFeeApr7d({
      fees: new Map([
        [MEME, E],
        [POL, 3n * E],
      ]),
      priceUAsset: price,
      decimals,
      tvlUAsset: 1000,
    });
    expect(apr).toBeNull();
  });

  it('unknown or zero TVL stays slotted, never a fabricated APR', () => {
    const fees = new Map([[UUSD, E]]);
    expect(poolFeeApr7d({ fees, priceUAsset: price, decimals, tvlUAsset: null })).toBeNull();
    expect(poolFeeApr7d({ fees, priceUAsset: price, decimals, tvlUAsset: 0 })).toBeNull();
  });

  it('a landed-but-zero fee window is the honest 0', () => {
    expect(poolFeeApr7d({ fees: new Map(), priceUAsset: price, decimals, tvlUAsset: 1000 })).toBe(
      0,
    );
  });

  it('applies per-currency decimals before pricing', () => {
    // 6-dec currency: 2,000,000 base units = 2.0 tokens @ 1 = 2 uAsset fees
    const apr = poolFeeApr7d({
      fees: new Map([['0xsix'.padEnd(42, '0'), 2_000_000n]]),
      priceUAsset: () => 1,
      decimals: () => 6,
      tvlUAsset: 100,
    });
    expect(apr).toBeCloseTo((2 / 100) * (365 / 7), 10);
  });
});
