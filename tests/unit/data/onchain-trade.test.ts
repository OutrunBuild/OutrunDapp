// Onchain trade-desk composition (getVerseTrade): four hook pools priced off full-range
// reserves — pool price = quote/base reserve ratio, TVL = uAsset leg + other leg converted
// through its own pool's price, USD scale = uAsset USD sample (UUSD par 1). Zero-LP pools and
// failed reads degrade to slotted values, never fabricated ones.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { getAddress } from 'viem';
import {
  graphVerseView,
  loadDeployment,
  ok,
  provisionDataEnv,
  unavailable,
} from '../../support/data-fixtures';

const deployment = loadDeployment(11155111);

// Chain resolution fails closed without RPC env placeholders — the composition path reads the
// deployment table directly, so provision dummy values before the adapter import.
provisionDataEnv();

const MEMECOIN = getAddress('0x0a0aa00000000000000000000000000000000001');
const POL = getAddress('0x0a0aa00000000000000000000000000000000002');
const PT = getAddress('0x0a0aa00000000000000000000000000000000003');
const UUSD = deployment.contracts['UAsset.UUSD'];
// Valid hex but absent from every deployment table — the "unknown raise asset" shape. A
// syntactically invalid address would throw inside viem's poolId encoding and collapse the
// whole composition to the empty trade shape, testing the wrong degrade path.
const UNKNOWN_UASSET = getAddress('0x0000000000000000000000000000000000000777');
const HOOK = deployment.contracts.MemeverseUniswapHook;
const E = 10n ** 18n;

function view(verseId: bigint, uAsset: string = UUSD) {
  return graphVerseView({
    verseId,
    name: 'Osmosis Kitty',
    symbol: 'OSMK',
    stage: 'locked',
    uAsset,
    memecoin: MEMECOIN,
    pol: POL,
    omnichainIds: [11155111n],
    participantCount: 0,
  });
}

const graphMock = vi.hoisted(() => ({
  getVerseDetail: vi.fn(),
  getVersePoolPrices: vi.fn(),
  getGovernanceStatus: vi.fn(),
  getVerseLockedAt: vi.fn(),
  getVaultAccrualBefore: vi.fn(),
  getVaultAprStates: vi.fn(),
  getPoolLpFeesSince: vi.fn().mockResolvedValue({ status: 'ok', data: new Map() }),
}));
vi.mock('@/lib/data/graph/graph-repository', () => ({
  getGraphRepository: () => graphMock,
}));

const rpcMock = vi.hoisted(() => ({
  getVerseFinancials: vi.fn(),
  getVerseRuntime: vi.fn(),
  getVerseStage: vi.fn(),
  getVerseLockedAt: vi.fn(),
  getVersePtAddress: vi.fn(),
  getTokenBalances: vi.fn(),
  getTokenStats: vi.fn(),
  getTokenTotalSupply: vi.fn(),
  getPoolLpSupply: vi.fn(),
  getPoolReserveAmounts: vi.fn(),
  getSwapQuote: vi.fn(),
  getVerseSplitInfo: vi.fn(),
  getPreviewRedeemYtUAsset: vi.fn(),
  getVaultState: vi.fn(),
  getGovernanceSnapshot: vi.fn(),
}));
vi.mock('@/lib/data/repository', () => ({
  getOnchainRepository: () => rpcMock,
}));

// Reserve amounts per pool pair: (base, quote) display units ×1e18 — main 0.005 UUSD per meme,
// POL pool 1.25, PT pool 0.625; every uAsset-bearing pool lands at 2000 uAsset-equivalent.
const PAIRS: Record<string, [bigint, bigint]> = {
  main: [200_000n * E, 1_000n * E],
  'pol-uasset': [800n * E, 1_000n * E],
  'pt-uasset': [1_600n * E, 1_000n * E],
  'pt-pol': [500n * E, 400n * E],
};
const TOKEN_OF: Record<string, string> = {
  main: MEMECOIN,
  'pol-uasset': POL,
  'pt-uasset': PT,
  'pt-pol': PT,
};
const QUOTE_OF: Record<string, string> = {
  main: UUSD,
  'pol-uasset': UUSD,
  'pt-uasset': UUSD,
  'pt-pol': POL,
};

async function wireComposition(
  verseId: bigint,
  opts?: { zeroMain?: boolean; zeroKinds?: string[]; failKinds?: string[]; uAsset?: string },
) {
  const { hookPoolKey, poolIdOf } = await import('../../../lib/web3/pool-quote');
  graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
    Promise.resolve(
      chainId === 11155111 && id === verseId ? ok(view(verseId, opts?.uAsset)) : ok(null),
    ),
  );
  rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
  rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
  rpcMock.getVersePtAddress.mockResolvedValue(ok(PT));
  rpcMock.getTokenBalances.mockResolvedValue(
    ok(
      [MEMECOIN, POL, PT, UUSD].map((address) => ({
        address,
        symbol: 'X',
        decimals: 18,
        balance: 0n,
      })),
    ),
  );
  rpcMock.getTokenTotalSupply.mockResolvedValue(ok(1_000_000n * E));
  rpcMock.getPoolLpSupply.mockImplementation((_chainId: number, _hook: string, poolId: string) => {
    const kind = poolKindOf(poolId);
    const zero = (kind === 'main' && opts?.zeroMain) || opts?.zeroKinds?.includes(kind);
    return Promise.resolve(ok(zero ? 0n : 1_000n * E));
  });
  rpcMock.getPoolReserveAmounts.mockImplementation(
    (_chainId: number, _router: string, base: string, _quote: string, liquidity: bigint) => {
      const kind = baseKindOf(base, _quote);
      if (opts?.failKinds?.includes(kind)) return Promise.resolve(unavailable);
      const [amountBase, amountQuote] = PAIRS[kind]!;
      return Promise.resolve(ok(liquidity <= 0n ? [0n, 0n] : [amountBase, amountQuote]));
    },
  );
  function poolKindOf(poolId: string): string {
    for (const kind of Object.keys(PAIRS)) {
      const key = hookPoolKey(
        TOKEN_OF[kind]! as `0x${string}`,
        QUOTE_OF[kind]! as `0x${string}`,
        HOOK,
      );
      if (poolIdOf(key) === poolId) return kind;
    }
    return 'main';
  }
  function baseKindOf(base: string, quote: string): string {
    return (
      Object.keys(PAIRS).find((kind) => TOKEN_OF[kind] === base && QUOTE_OF[kind] === quote) ??
      'main'
    );
  }
}

beforeEach(() => {
  graphMock.getVerseDetail.mockReset();
  graphMock.getGovernanceStatus.mockReset();
  rpcMock.getVersePtAddress.mockReset();
  rpcMock.getTokenBalances.mockReset();
  rpcMock.getTokenTotalSupply.mockReset();
  rpcMock.getPoolLpSupply.mockReset();
  rpcMock.getPoolReserveAmounts.mockReset();
  // Flash-channel dust marginal (PT→POL 0.99, fee-net) — the YT buy-price reference.
  rpcMock.getSwapQuote.mockReset().mockResolvedValue(
    ok({
      feeBps: 100n,
      estimatedUserInputAmount: 1_000_000n,
      estimatedUserOutputAmount: 990_000n,
      estimatedProtocolFeeAmount: 0n,
      estimatedLpFeeAmount: 0n,
      protocolFeeOnInput: true,
    }),
  );
  rpcMock.getVerseSplitInfo.mockReset();
  rpcMock.getPreviewRedeemYtUAsset.mockReset();
  rpcMock.getVaultState.mockReset();
  rpcMock.getGovernanceSnapshot.mockReset();
  // The detail cap derives each deployed chain's local value; an empty price/supply answer
  // leaves the cap null (this suite asserts the trade/POL composition, not the cap).
  graphMock.getVersePoolPrices.mockReset().mockResolvedValue(ok(new Map()));
  rpcMock.getTokenStats.mockReset().mockResolvedValue(ok(new Map()));
});

describe('getVerseTrade onchain composition', () => {
  it('overlaps fees and landed supply with slow reserves, preserving partial pool failure', async () => {
    await wireComposition(9396n);
    const adapter = await import('../../../lib/data/onchain-source');
    const reserve = Promise.withResolvers<typeof unavailable>();
    rpcMock.getPoolReserveAmounts.mockReturnValueOnce(reserve.promise);
    graphMock.getPoolLpFeesSince.mockClear();
    const result = adapter.getVerseTrade('9396');
    await vi.waitFor(() => expect(rpcMock.getPoolReserveAmounts).toHaveBeenCalledTimes(4));
    expect.soft(rpcMock.getTokenTotalSupply).toHaveBeenCalledWith(11155111, MEMECOIN);
    expect.soft(graphMock.getPoolLpFeesSince).toHaveBeenCalledTimes(1);
    reserve.resolve(unavailable);
    expect((await result)?.tokenStats.totalSupply).toBe(1_000_000);
    expect(graphMock.getPoolLpFeesSince).toHaveBeenCalledTimes(1);
    expect(rpcMock.getTokenTotalSupply).toHaveBeenCalledTimes(2);
  });

  it('does not reuse pre-write supply after invalidation during a reserve read', async () => {
    await wireComposition(9394n);
    const adapter = await import('../../../lib/data/onchain-source');
    const reserve = Promise.withResolvers<typeof unavailable>();
    rpcMock.getPoolReserveAmounts.mockReturnValueOnce(reserve.promise);
    const result = adapter.getVerseTrade('9394');
    await vi.waitFor(() =>
      expect(rpcMock.getTokenTotalSupply).toHaveBeenCalledWith(11155111, MEMECOIN),
    );
    adapter.invalidateVerseConfig('9394');
    rpcMock.getTokenTotalSupply.mockResolvedValue(ok(42n * E));
    reserve.resolve(unavailable);
    expect((await result)?.tokenStats.totalSupply).toBe(42);
  });

  it('does not start trade extras when metadata fails', async () => {
    await wireComposition(9395n);
    const adapter = await import('../../../lib/data/onchain-source');
    rpcMock.getTokenBalances.mockResolvedValue(unavailable);
    graphMock.getPoolLpFeesSince.mockClear();
    expect((await adapter.getVerseTrade('9395'))?.tokenStats.totalSupply).toBeNull();
    expect(graphMock.getPoolLpFeesSince).not.toHaveBeenCalled();
    expect(rpcMock.getTokenTotalSupply).not.toHaveBeenCalledWith(11155111, MEMECOIN);
  });

  it('starts the fee window without waiting for omnichain supply, once per trade', async () => {
    await wireComposition(9397n);
    const adapter = await import('../../../lib/data/onchain-source');
    const supply = Promise.withResolvers<typeof unavailable>();
    rpcMock.getTokenTotalSupply.mockImplementation((_chain: number, token: string) =>
      token === MEMECOIN ? supply.promise : Promise.resolve(ok(1_000_000n * E)),
    );
    graphMock.getPoolLpFeesSince.mockClear();
    const result = adapter.getVerseTrade('9397');
    await vi.waitFor(() =>
      expect(rpcMock.getTokenTotalSupply).toHaveBeenCalledWith(11155111, MEMECOIN),
    );
    expect.soft(graphMock.getPoolLpFeesSince).toHaveBeenCalledTimes(1);
    supply.resolve(unavailable);
    expect((await result)?.tokenStats.totalSupply).toBeNull();
    expect(graphMock.getPoolLpFeesSince).toHaveBeenCalledTimes(1);
  });

  it('prices the four pools off full-range reserves and derives TVL/market cap', async () => {
    await wireComposition(9001n);
    const adapter = await import('../../../lib/data/onchain-source');
    const trade = await adapter.getVerseTrade('9001');
    expect(trade).not.toBeNull();
    expect(trade!.pools).toHaveLength(4);
    const byKind = new Map(trade!.pools.map((pool) => [pool.pool, pool]));
    expect(byKind.get('main')!.baseSymbol).toBe('OSMK');
    expect(byKind.get('main')!.quoteSymbol).toBe('UUSD');
    expect(byKind.get('pt-pol')!.baseSymbol).toBe('PT-OSMK');
    expect(byKind.get('pt-pol')!.quoteSymbol).toBe('POL-OSMK');
    // uAsset-equivalent TVL × UUSD par 1: main 1000 + 200000×0.005; pol 1000 + 800×1.25;
    // pt-uasset 1000 + 1600×0.625; pt-pol 500×0.625 + 400×1.25
    expect(byKind.get('main')!.tvl).toBeCloseTo(2000, 6);
    expect(byKind.get('pol-uasset')!.tvl).toBeCloseTo(2000, 6);
    expect(byKind.get('pt-uasset')!.tvl).toBeCloseTo(2000, 6);
    expect(byKind.get('pt-pol')!.tvl).toBeCloseTo(812.5, 6);
    expect(trade!.tokenStats.price).toBeCloseTo(0.005, 12);
    expect(trade!.tokenStats.liquidity).toBeCloseTo(2000, 6);
    expect(trade!.tokenStats.totalSupply).toBeCloseTo(1_000_000, 6);
    expect(trade!.tokenStats.marketCap).toBeCloseTo(5000, 6);
    // LP minted 1:1 with liquidity, both legs 18-dec -> lpPerQuote is the raw ratio (1000/1000)
    expect(byKind.get('main')!.lpPerQuote).toBeCloseTo(1, 9);
    // no indexed volume/APR history yet — slotted, not fabricated
    expect(trade!.pools.every((pool) => pool.volume24h === null && pool.apr7d === null)).toBe(true);
  });

  it('zero-LP main pool degrades price/market cap/liquidity but keeps the pool row', async () => {
    await wireComposition(9002n, { zeroMain: true });
    const adapter = await import('../../../lib/data/onchain-source');
    const trade = await adapter.getVerseTrade('9002');
    const main = trade!.pools.find((pool) => pool.pool === 'main')!;
    expect(main.tvl).toBe(0);
    expect(main.lpPerQuote).toBeNull();
    expect(trade!.tokenStats.price).toBeNull();
    expect(trade!.tokenStats.marketCap).toBeNull();
    expect(trade!.tokenStats.liquidity).toBe(0);
  });

  it('a drained backing pool nulls the cross-priced leg instead of halving its TVL', async () => {
    // PT/uAsset LP fully burned: the PT side of pt-pol has no conversion price, so that
    // pool's value is unknown — never the POL half dressed up as the whole pool.
    await wireComposition(9005n, { zeroKinds: ['pt-uasset'] });
    const adapter = await import('../../../lib/data/onchain-source');
    const trade = await adapter.getVerseTrade('9005');
    const byKind = new Map(trade!.pools.map((pool) => [pool.pool, pool]));
    expect(byKind.get('pt-uasset')!.tvl).toBe(0);
    expect(byKind.get('pt-pol')!.tvl).toBeNull();
    // self-priced legs stay intact
    expect(byKind.get('main')!.tvl).toBeCloseTo(2000, 6);
    expect(byKind.get('pol-uasset')!.tvl).toBeCloseTo(2000, 6);
    expect(trade!.tokenStats.liquidity).toBeCloseTo(2000, 6);
  });

  it('a failed reserve read is unknown, not an empty pool', async () => {
    await wireComposition(9006n, { failKinds: ['pol-uasset'] });
    const adapter = await import('../../../lib/data/onchain-source');
    const trade = await adapter.getVerseTrade('9006');
    const byKind = new Map(trade!.pools.map((pool) => [pool.pool, pool]));
    expect(byKind.get('pol-uasset')!.tvl).toBeNull();
    expect(byKind.get('pol-uasset')!.lpPerQuote).toBeNull();
    // pt-pol's POL side loses its price -> whole leg unknown
    expect(byKind.get('pt-pol')!.tvl).toBeNull();
    expect(byKind.get('main')!.tvl).toBeCloseTo(2000, 6);
  });

  it('a failed PT resolution collapses to the empty trade shape (never throws)', async () => {
    await wireComposition(9003n);
    rpcMock.getVersePtAddress.mockResolvedValue(unavailable);
    const adapter = await import('../../../lib/data/onchain-source');
    const trade = await adapter.getVerseTrade('9003');
    expect(trade!.pools).toEqual([]);
    expect(trade!.tokenStats.price).toBeNull();
  });

  it('genesis verses carry no pools (memecoin deploys at settlement)', async () => {
    // Wire a successful composition first: if the genesis early-return were removed, the
    // trade would now resolve four populated pools and trigger composition RPC reads instead
    // of silently passing through the failure-catch degrade.
    await wireComposition(9004n);
    const genesis = { ...view(9004n), stage: 'genesis' as const };
    graphMock.getVerseDetail.mockImplementation((chainId: number) =>
      Promise.resolve(chainId === 11155111 ? ok(genesis) : ok(null)),
    );
    rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
    rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
    const adapter = await import('../../../lib/data/onchain-source');
    const trade = await adapter.getVerseTrade('9004');
    expect(trade!.pools).toEqual([]);
    expect(trade!.tokenStats.liquidity).toBeNull();
    expect(rpcMock.getVersePtAddress).not.toHaveBeenCalled();
    expect(rpcMock.getPoolReserveAmounts).not.toHaveBeenCalled();
    expect(rpcMock.getTokenBalances).not.toHaveBeenCalled();
    expect(rpcMock.getTokenTotalSupply).not.toHaveBeenCalled();
  });

  it('a missing USD sample nulls the $ slots (tvl/liquidity/marketCap) — never a ×1 stand-in', async () => {
    // out-of-table uAsset -> raiseAsset null -> getAssetUsdPrice null: the same shape a
    // UETH/UBNB feed failure produces (null sample entering buildVerseTrade)
    await wireComposition(9301n, { uAsset: UNKNOWN_UASSET });
    const adapter = await import('../../../lib/data/onchain-source');
    const trade = await adapter.getVerseTrade('9301');
    expect(trade).not.toBeNull();
    expect(trade!.tokenStats.liquidity).toBeNull();
    expect(trade!.tokenStats.marketCap).toBeNull();
    expect(trade!.pools).toHaveLength(4);
    expect(trade!.pools.every((pool) => pool.tvl === null)).toBe(true);
    // non-USD slots stay: the uAsset-denominated pool price and the pool rows themselves
    expect(trade!.tokenStats.price).toBeCloseTo(0.005, 12);
    expect(trade!.pools.every((pool) => pool.baseSymbol.length > 0)).toBe(true);
  });
});

describe('getAssetUsdPrice onchain', () => {
  it('UUSD is PSM face-value par (1) without any feed read', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getAssetUsdPrice('UUSD')).toBe(1);
  });

  it('unknown families have no USD sample (rows hide)', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getAssetUsdPrice('USDC')).toBeNull();
  });
});

// POL position: protocol half real off the composition + splitter wiring, account half slotted
// (null — never fake zeros: a 0 would gate the dialogs' balance checks).
describe('getPolPosition onchain', () => {
  function wireSplit(verseId: bigint, opts?: { backingFails?: boolean; ytLegReverts?: boolean }) {
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve(chainId === 11155111 && id === verseId ? ok(view(verseId)) : ok(null)),
    );
    rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
    rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
    if (opts?.backingFails) {
      rpcMock.getVerseSplitInfo.mockResolvedValue(unavailable);
    } else {
      rpcMock.getVerseSplitInfo.mockResolvedValue(
        ok({
          pt: PT,
          yt: '0x0000000000000000000000000000000000000099',
          pol: POL,
          memecoin: MEMECOIN,
          uAsset: UUSD,
          totalPOLCollateral: 0n,
          settlementUAsset: 0n,
          settlementMemecoin: 0n,
          ptBackingNumerator: 62n * E,
          ptBackingDenominator: 100n * E,
          settled: false,
        }),
      );
    }
    rpcMock.getPreviewRedeemYtUAsset.mockResolvedValue(
      opts?.ytLegReverts ? unavailable : ok(28_100_000_000_000_000n),
    );
  }

  it('derives prices from pools, nominal from the backing ratio, and slots every account field', async () => {
    await wireComposition(9101n);
    wireSplit(9101n);
    const adapter = await import('../../../lib/data/onchain-source');
    const pol = await adapter.getPolPosition('9101');
    expect(pol).not.toBeNull();
    // POL/uAsset pool: 1000 uAsset backing 800 POL -> 1.25 per POL; PT/POL pool: 400 POL per 500 PT
    expect(pol!.marketPricePerPol).toBeCloseTo(1.25, 12);
    expect(pol!.marketPricePerPt).toBeCloseTo(0.625, 12);
    // backing 0.62 uAsset per POL stays PT's fixed redemption anchor; the NOMINAL is the live
    // burn value: main reserves 1_000 UUSD ÷ 1_000_000 POL × 2 = 0.002 (full-range convention)
    expect(pol!.uAssetPerPol).toBeCloseTo(0.62, 12);
    expect(pol!.nominalValuePerPol).toBeCloseTo(0.002, 12);
    expect(pol!.polSupply).toBeCloseTo(1_000_000, 6);
    expect(pol!.ytRedeemUAssetPerUnit).toBeCloseTo(0.0281, 12);
    // Account legs are absent from the snapshot by design (probe-owned client-side);
    // the public fee slot still degrades to null instead of a fabricated fee.
    expect(pol!.flashUserFeeRate).toBeNull();
  });

  it('a reverting YT preview keeps the position (leg slots, retried not cached)', async () => {
    await wireComposition(9102n);
    wireSplit(9102n, { ytLegReverts: true });
    const adapter = await import('../../../lib/data/onchain-source');
    const pol = await adapter.getPolPosition('9102');
    expect(pol).not.toBeNull();
    expect(pol!.ytRedeemUAssetPerUnit).toBeNull();
    expect(pol!.uAssetPerPol).toBeCloseTo(0.62, 12);
    // the nominal rides the live composition regardless of the preview leg
    expect(pol!.nominalValuePerPol).toBeCloseTo(0.002, 12);
  });

  it('a failed main-pool leg slots the nominal (unknown, never the frozen anchor)', async () => {
    await wireComposition(9108n, { failKinds: ['main'] });
    wireSplit(9108n);
    const adapter = await import('../../../lib/data/onchain-source');
    const pol = await adapter.getPolPosition('9108');
    expect(pol).not.toBeNull();
    expect(pol!.nominalValuePerPol).toBeNull();
    // the PT anchor is splitter truth and survives the pool read failure
    expect(pol!.uAssetPerPol).toBeCloseTo(0.62, 12);
  });

  it('a failed splitter read collapses to null (panel hidden, never half-real)', async () => {
    await wireComposition(9103n);
    wireSplit(9103n, { backingFails: true });
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getPolPosition('9103')).toBeNull();
  });

  it('a failed pool-leg read slots the prices (unknown, not 0) and keeps the position', async () => {
    await wireComposition(9105n, { failKinds: ['pol-uasset'] });
    wireSplit(9105n);
    const adapter = await import('../../../lib/data/onchain-source');
    const pol = await adapter.getPolPosition('9105');
    expect(pol).not.toBeNull();
    expect(pol!.marketPricePerPol).toBeNull();
    expect(pol!.marketPricePerPt).toBeCloseTo(0.625, 12);
  });

  it('a failed totalSupply read slots polSupply null (unknown, not 0) and keeps the position', async () => {
    await wireComposition(9107n);
    rpcMock.getTokenTotalSupply.mockResolvedValue(unavailable);
    wireSplit(9107n);
    const adapter = await import('../../../lib/data/onchain-source');
    const pol = await adapter.getPolPosition('9107');
    expect(pol).not.toBeNull();
    expect(pol!.polSupply).toBeNull();
    expect(pol!.marketPricePerPol).toBeCloseTo(1.25, 12);
  });

  it('an honestly empty pool reads as price 0 (full gauge deviation), never unknown', async () => {
    await wireComposition(9106n, { zeroKinds: ['pol-uasset'] });
    wireSplit(9106n);
    const adapter = await import('../../../lib/data/onchain-source');
    const pol = await adapter.getPolPosition('9106');
    expect(pol).not.toBeNull();
    expect(pol!.marketPricePerPol).toBe(0);
    expect(pol!.marketPricePerPt).toBeCloseTo(0.625, 12);
  });

  it('genesis verses have no POL position', async () => {
    // Positive split/composition wiring proves the genesis guard returns before any read —
    // removing it would otherwise surface a valid position (or hide behind the catch).
    await wireComposition(9104n);
    wireSplit(9104n);
    const genesis = { ...view(9104n), stage: 'genesis' as const };
    graphMock.getVerseDetail.mockImplementation((chainId: number) =>
      Promise.resolve(chainId === 11155111 ? ok(genesis) : ok(null)),
    );
    rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
    rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getPolPosition('9104')).toBeNull();
    expect(rpcMock.getVerseSplitInfo).not.toHaveBeenCalled();
    expect(rpcMock.getPreviewRedeemYtUAsset).not.toHaveBeenCalled();
    expect(rpcMock.getVersePtAddress).not.toHaveBeenCalled();
    expect(rpcMock.getPoolReserveAmounts).not.toHaveBeenCalled();
  });
});

// Staking: protocol half real off the vault (totalAssets + per-share conversion), account half
// slotted (APR has no static source either — history-derived display value).
const testAddr = (last: string) => getAddress(`0x0a0aa${'0'.repeat(32)}${last}`);
describe('getStaking onchain', () => {
  const VAULT = testAddr('004');

  const nowSec = () => Math.floor(Date.now() / 1000);

  /** Entity-path state row: vault 10 days old, latest accrual 2 hours ago, prices at
   *  1.2145 (now) / 1.1 (7d start) / 1.05 (14d) / 1.02 (30d). */
  function entityRow(overrides?: Partial<Record<string, unknown>>) {
    return {
      id: '11155111-' + VAULT.toLowerCase(),
      verseId: '9201',
      deployedAtSec: nowSec() - 10 * 86_400,
      lastRate: '1214500000000000000',
      lastRateAtSec: nowSec() - 2 * 3_600,
      startRate7d: '1100000000000000000',
      startRate14d: '1050000000000000000',
      startRate30d: '1020000000000000000',
      ...overrides,
    };
  }

  function wireVault(verseId: bigint, opts?: { fails?: boolean; ageDays?: number }) {
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve(
        chainId === 11155111 && id === verseId
          ? ok({ ...view(verseId), yieldVault: VAULT })
          : ok(null),
      ),
    );
    const ageDays = opts?.ageDays ?? 10;
    graphMock.getVerseLockedAt.mockReset();
    graphMock.getVerseLockedAt.mockResolvedValue(nowSec() - ageDays * 86_400);
    // Start-of-window price: 1.1 assets per share, emitted by the accrual at the cutoff
    graphMock.getVaultAccrualBefore.mockReset();
    graphMock.getVaultAccrualBefore.mockImplementation(() =>
      Promise.resolve(ok({ timestamp: nowSec() - 7 * 86_400, rate: '1100000000000000000' })),
    );
    // The entity path is the primary read; an unavailable answer drops to the activity fallback
    graphMock.getVaultAprStates.mockReset();
    graphMock.getVaultAprStates.mockResolvedValue(unavailable);
    rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
    rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
    // The settlement timestamp's RPC-primary lane stays down in these tests — the graph
    // stage-change mock above is the answering source through the wrapper's fallback
    rpcMock.getVerseLockedAt.mockReset();
    rpcMock.getVerseLockedAt.mockResolvedValue(unavailable);
    if (opts?.fails) rpcMock.getVaultState.mockResolvedValue(unavailable);
    else
      rpcMock.getVaultState.mockResolvedValue(
        ok({ totalAssets: 5_200_000n * E, assetsPerShareBase: 1_214_500_000_000_000_000n }),
      );
  }

  function wireVaultEntity(verseId: bigint, row: Record<string, unknown>) {
    wireVault(verseId);
    graphMock.getVaultAprStates.mockResolvedValue(
      ok(new Map([['11155111-' + VAULT.toLowerCase(), row]])),
    );
  }

  it('serves totalStaked, the share rate and the realized APR windows off the vault', async () => {
    wireVaultEntity(9201n, entityRow());
    const adapter = await import('../../../lib/data/onchain-source');
    const staking = await adapter.getStaking('9201');
    expect(staking).not.toBeNull();
    expect(staking!.vaultAddress).toBe(VAULT);
    expect(staking!.totalStaked).toBeCloseTo(5_200_000, 6);
    expect(staking!.assetsPerShare).toBeCloseTo(1.2145, 12);
    // 10-day-old vault: 7D is available, 14D/30D are not, inception annualizes the 10 days
    expect(staking!.apr.degraded).toBe(false);
    expect(staking!.apr.windows.map((entry) => entry.key)).toEqual(['7d', 'inception']);
    const d7 = staking!.apr.windows.find((entry) => entry.key === '7d')!.value;
    expect(d7).toBeCloseTo((1.2145 / 1.1 - 1) * (365 / 7), 6);
    const inception = staking!.apr.windows.find((entry) => entry.key === 'inception')!.value;
    expect(inception).toBeCloseTo((1.2145 - 1) * (365 / 10), 2);
    // Account half (shares/queue/delegatee) is probe-owned client-side, absent here.
  });

  it('a 40-day-old vault exposes 7D/14D/30D plus inception', async () => {
    wireVault(9203n, { ageDays: 40 });
    const adapter = await import('../../../lib/data/onchain-source');
    const staking = await adapter.getStaking('9203');
    expect(staking!.apr.windows.map((entry) => entry.key)).toEqual([
      '7d',
      '14d',
      '30d',
      'inception',
    ]);
  });

  it('a 3-day-old vault still serves the inception window', async () => {
    wireVault(9205n, { ageDays: 3 });
    const adapter = await import('../../../lib/data/onchain-source');
    const staking = await adapter.getStaking('9205');
    expect(staking!.apr.degraded).toBe(false);
    expect(staking!.apr.windows.map((entry) => entry.key)).toEqual(['inception']);
    expect(graphMock.getVaultAccrualBefore).not.toHaveBeenCalled();
  });

  it('a window whose latest accrual predates its start reads a real 0', async () => {
    // Latest accrual 10 days ago: the 7D window contains no accrual at all (price frozen) —
    // that is a realized 0, while 14D/30D still span it.
    wireVaultEntity(
      9206n,
      entityRow({
        deployedAtSec: nowSec() - 40 * 86_400,
        lastRateAtSec: nowSec() - 10 * 86_400,
      }),
    );
    const adapter = await import('../../../lib/data/onchain-source');
    const staking = await adapter.getStaking('9206');
    expect(staking!.apr.degraded).toBe(false);
    const byKey = new Map(staking!.apr.windows.map((entry) => [entry.key, entry.value]));
    expect(byKey.get('7d')).toBe(0);
    expect(byKey.get('14d')).toBeCloseTo((1.2145 / 1.05 - 1) * (365 / 14), 6);
    expect(byKey.get('30d')).toBeCloseTo((1.2145 / 1.02 - 1) * (365 / 30), 6);
  });

  it('a malformed Vault row degrades instead of dividing by it', async () => {
    wireVaultEntity(9207n, entityRow({ deployedAtSec: 0 }));
    const adapter = await import('../../../lib/data/onchain-source');
    const staking = await adapter.getStaking('9207');
    expect(staking!.apr.degraded).toBe(true);
    expect(staking!.apr.windows).toEqual([]);
  });

  it('an unreadable settlement time degrades the APR cell instead of guessing an age', async () => {
    wireVault(9204n);
    graphMock.getVerseLockedAt.mockResolvedValue(null);
    const adapter = await import('../../../lib/data/onchain-source');
    const staking = await adapter.getStaking('9204');
    expect(staking!.apr.degraded).toBe(true);
    expect(staking!.apr.windows).toEqual([]);
  });

  it('a failed vault read collapses to null; a genesis verse never reads its vault', async () => {
    wireVault(9202n, { fails: true });
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getStaking('9202')).toBeNull();
    // Fresh id (not 9203, whose successful vault is cached above) with a real vault address
    // and a succeeding getVaultState: only the genesis early-return yields null.
    wireVault(9210n);
    rpcMock.getVaultState.mockClear();
    graphMock.getVerseLockedAt.mockClear();
    graphMock.getVerseDetail.mockImplementation((chainId: number) =>
      Promise.resolve(
        chainId === 11155111
          ? ok({ ...view(9210n), stage: 'genesis' as const, yieldVault: VAULT })
          : ok(null),
      ),
    );
    rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
    rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
    expect(await adapter.getStaking('9210')).toBeNull();
    expect(rpcMock.getVaultState).not.toHaveBeenCalled();
    expect(graphMock.getVerseLockedAt).not.toHaveBeenCalled();
  });

  it('a Verse row without a vault address (unsettled or spoke-chain copy) has no staking', async () => {
    // The row's governance fields are written by the proxy deployer's settlement events; a
    // missing/zero vault there = settlement deployed none — null, never an RPC probe at 0x0.
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve(chainId === 11155111 && id === 9205n ? ok(view(9205n)) : ok(null)),
    );
    rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
    rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
    rpcMock.getVaultState.mockResolvedValue(ok({ totalAssets: 1_000n * E, assetsPerShareBase: E }));
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getStaking('9205')).toBeNull();
    expect(rpcMock.getVaultState).not.toHaveBeenCalled();
  });
});

// Governance: cycle timing/votes/treasury off the incentivizer RPC, finalized status and
// proposal counts off the subgraph; only uAsset/memecoin treasury rows carry a USD value
// (priceless tokens render no row instead of a fake 0).
describe('getGovernanceState onchain', () => {
  const GOVERNOR = testAddr('005');
  const INCENTIVIZER = testAddr('006');
  const VAULT = testAddr('004');

  function wireGov(verseId: bigint, opts?: { noPrevious?: boolean }) {
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve(
        chainId === 11155111 && id === verseId
          ? ok({
              ...view(verseId),
              governor: GOVERNOR,
              incentivizer: INCENTIVIZER,
              yieldVault: VAULT,
            })
          : ok(null),
      ),
    );
    rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
    rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
    rpcMock.getGovernanceSnapshot.mockResolvedValue(
      ok({
        currentCycleId: 3n,
        cycleDurationSecs: 90n * 86_400n,
        current: {
          startTime: 1_790_000_000n,
          endTime: 1_790_000_000n + 90n * 86_400n,
          totalVotes: 100n * E,
        },
        previous: opts?.noPrevious
          ? null
          : {
              startTime: 1_790_000_000n - 90n * 86_400n,
              endTime: 1_790_000_000n,
              totalVotes: 115n * E,
            },
        treasury: {
          tokens: [UUSD, MEMECOIN],
          balances: [2_000n * E, 500_000_000n * E],
        },
        previousTreasury: opts?.noPrevious ? null : { tokens: [UUSD], balances: [1_000n * E] },
        rewards: { tokens: [MEMECOIN], amounts: [200_000_000n * E] },
        metaData: { rewardRatio: 2500n, rewardTokenList: [MEMECOIN] },
      }),
    );
    rpcMock.getTokenTotalSupply.mockResolvedValue(ok(42_000_000n * E));
    // composition (main-pool price for the memecoin rows): PAIRS main = 1000 UUSD / 200000 meme
    rpcMock.getVersePtAddress.mockResolvedValue(ok(PT));
    rpcMock.getTokenBalances.mockImplementation(
      (_chainId: number, _account: string, tokens: string[]) =>
        Promise.resolve(
          ok(
            tokens.map((address) => ({
              address,
              symbol: address.toLowerCase() === UUSD.toLowerCase() ? 'UUSD' : 'OSMK',
              decimals: 18,
              balance: 0n,
            })),
          ),
        ),
    );
    rpcMock.getPoolLpSupply.mockResolvedValue(ok(1_000n * E));
    rpcMock.getPoolReserveAmounts.mockImplementation(
      (_c: number, _r: string, base: string, _q: string, liquidity: bigint) => {
        const kind = base === MEMECOIN ? 'main' : 'pol-uasset';
        const [amountBase, amountQuote] = PAIRS[kind]!;
        return Promise.resolve(ok(liquidity <= 0n ? [0n, 0n] : [amountBase, amountQuote]));
      },
    );
    graphMock.getGovernanceStatus.mockResolvedValue(
      ok({ finalized: false, proposalTotal: 3, proposalActive: 1, activeDelegates: 7 }),
    );
  }

  it('starts treasury metadata with voting shares and pool pricing with governance status', async () => {
    wireGov(9398n);
    const adapter = await import('../../../lib/data/onchain-source');
    const supply = Promise.withResolvers<ReturnType<typeof ok<bigint>>>();
    const status = Promise.withResolvers<typeof unavailable>();
    rpcMock.getTokenTotalSupply.mockReturnValueOnce(supply.promise);
    graphMock.getGovernanceStatus.mockReturnValueOnce(status.promise);
    const result = adapter.getGovernanceState('9398');
    await vi.waitFor(() =>
      expect(rpcMock.getTokenTotalSupply).toHaveBeenCalledWith(11155111, VAULT),
    );
    expect.soft(rpcMock.getTokenBalances).toHaveBeenCalledTimes(1);
    supply.resolve(ok(42_000_000n * E));
    await vi.waitFor(() => expect(graphMock.getGovernanceStatus).toHaveBeenCalledTimes(1));
    expect.soft(rpcMock.getVersePtAddress).toHaveBeenCalledTimes(1);
    status.resolve(unavailable);
    expect((await result)?.totalVotingPower).toBe(42_000_000);
    expect(rpcMock.getVersePtAddress).toHaveBeenCalledTimes(1);
  });

  it('maps cycle timing, voting power, priced treasury rows and the subgraph status', async () => {
    wireGov(9301n);
    const adapter = await import('../../../lib/data/onchain-source');
    const gov = await adapter.getGovernanceState('9301');
    expect(gov).not.toBeNull();
    expect(gov!.cycleNumber).toBe('3');
    expect(gov!.cycleDurationDays).toBeCloseTo(90, 9);
    expect(gov!.finalized).toBe(false);
    expect(gov!.governorAddress).toBe(GOVERNOR);
    expect(gov!.incentivizerAddress).toBe(INCENTIVIZER);
    expect(gov!.totalVotingPower).toBeCloseTo(42_000_000, 6);
    expect(gov!.currentCycleVotes).toEqual({ total: 100 });
    // treasury USD (UUSD par 1: 2000; memecoin at main-pool 0.005: 5e8×0.005)
    expect(gov!.treasuryUAsset).toBeCloseTo(2_000 + 2_500_000, 0);
    expect(gov!.treasuryAssets).toHaveLength(2);
    expect(gov!.cumulativeIncentivePool).toBeCloseTo(200_000_000 * 0.005, 0);
    expect(gov!.lastCycle).not.toBeNull();
    expect(gov!.lastCycle!.number).toBe('2');
    // previous treasury = 1000 UUSD (par 1); remaining rewards = 2e8 meme at main-pool 0.005
    expect(gov!.lastCycle!.treasuryUAsset).toBeCloseTo(1_000, 0);
    expect(gov!.lastCycle!.remainingRewards).toBeCloseTo(1_000_000, 0);
    expect(gov!.lastCycle!.rewardAssets).toEqual([
      expect.objectContaining({ symbol: 'OSMK', usdValue: expect.any(Number) }),
    ]);
    expect(gov!.proposalCount).toEqual({ total: 3, active: 1 });
    expect(gov!.delegates).toBe(7);
    expect(graphMock.getGovernanceStatus).toHaveBeenCalledWith(
      11155111,
      GOVERNOR,
      INCENTIVIZER,
      3n,
      VAULT,
    );
  });

  it('maps reward ratio, claim-window earliest close and the priced current reward pool', async () => {
    // wireGov: current treasury = 2,000 UUSD + 500,000,000 MEMECOIN, previous cycle unclaimed
    // rewards = 200,000,000 MEMECOIN; reward ratio 25%, registered reward tokens = [MEMECOIN];
    // memecoin price = 1000/200000 = 0.005 USD. finalize rolls previous rewards into treasury
    // before applying the ratio: (500,000,000 + 200,000,000) × 0.005 × 0.25 = 875,000 USD.
    wireGov(9395n);
    const adapter = await import('../../../lib/data/onchain-source');
    const gov = await adapter.getGovernanceState('9395');
    expect(gov!.rewardRatioBps).toBe(2500);
    expect(gov!.currentCycleRewardPoolUsd).toBeCloseTo(875_000, 0);
    const endSecs = 1_790_000_000n + 90n * 86_400n;
    expect(gov!.claimWindowEndsAt).toBe(new Date(Number(endSecs) * 1000).toISOString());
  });

  it('computes a zero current reward pool when the cycle has no votes', async () => {
    wireGov(9396n);
    rpcMock.getGovernanceSnapshot.mockResolvedValue(
      ok({
        currentCycleId: 3n,
        cycleDurationSecs: 90n * 86_400n,
        current: {
          startTime: 1_790_000_000n,
          endTime: 1_790_000_000n + 90n * 86_400n,
          totalVotes: 0n,
        },
        previous: {
          startTime: 1_790_000_000n - 90n * 86_400n,
          endTime: 1_790_000_000n,
          totalVotes: 115n * E,
        },
        treasury: {
          tokens: [UUSD, MEMECOIN],
          balances: [2_000n * E, 500_000_000n * E],
        },
        previousTreasury: { tokens: [UUSD], balances: [1_000n * E] },
        rewards: { tokens: [MEMECOIN], amounts: [200_000_000n * E] },
        metaData: { rewardRatio: 2500n, rewardTokenList: [MEMECOIN] },
      }),
    );
    const adapter = await import('../../../lib/data/onchain-source');
    const gov = await adapter.getGovernanceState('9396');
    expect(gov!.rewardRatioBps).toBe(2500);
    expect(gov!.currentCycleRewardPoolUsd).toBe(0);
  });

  it('nulls the current reward pool when an eligible held reward token is unpriced', async () => {
    wireGov(9394n);
    // Meme pricing dead → the reward-eligible MEMECOIN leg has no USD price.
    rpcMock.getPoolLpSupply.mockResolvedValue(unavailable);
    const adapter = await import('../../../lib/data/onchain-source');
    const gov = await adapter.getGovernanceState('9394');
    expect(gov!.rewardRatioBps).toBe(2500);
    expect(gov!.currentCycleRewardPoolUsd).toBeNull();
  });

  it('cycle 0 has no previous cycle row', async () => {
    wireGov(9302n);
    rpcMock.getGovernanceSnapshot.mockResolvedValue(
      ok({
        currentCycleId: 0n,
        cycleDurationSecs: 90n * 86_400n,
        current: {
          startTime: 1_790_000_000n,
          endTime: 1_790_000_000n + 90n * 86_400n,
          totalVotes: 0n,
        },
        previous: null,
        treasury: { tokens: [], balances: [] },
        previousTreasury: null,
        rewards: { tokens: [], amounts: [] },
      }),
    );
    const adapter = await import('../../../lib/data/onchain-source');
    const gov = await adapter.getGovernanceState('9302');
    expect(gov).not.toBeNull();
    expect(gov!.lastCycle).toBeNull();
    expect(gov!.treasuryUAsset).toBeNull();
    expect(gov!.cycleNumber).toBe('0');
  });

  it('unpriced last-cycle treasury and rewards null the totals instead of a fabricated 0', async () => {
    wireGov(9303n);
    // Meme pricing dead (pool composition unavailable) → memecoin legs carry no USD total
    rpcMock.getPoolLpSupply.mockResolvedValue(unavailable);
    rpcMock.getGovernanceSnapshot.mockResolvedValue(
      ok({
        currentCycleId: 3n,
        cycleDurationSecs: 90n * 86_400n,
        current: {
          startTime: 1_790_000_000n,
          endTime: 1_790_000_000n + 90n * 86_400n,
          totalVotes: 100n * E,
        },
        previous: {
          startTime: 1_790_000_000n - 90n * 86_400n,
          endTime: 1_790_000_000n,
          totalVotes: 115n * E,
        },
        treasury: { tokens: [UUSD], balances: [2_000n * E] },
        previousTreasury: { tokens: [MEMECOIN], balances: [500_000_000n * E] },
        rewards: { tokens: [MEMECOIN], amounts: [200_000_000n * E] },
      }),
    );
    const adapter = await import('../../../lib/data/onchain-source');
    const gov = await adapter.getGovernanceState('9303');
    expect(gov).not.toBeNull();
    expect(gov!.lastCycle).not.toBeNull();
    expect(gov!.lastCycle!.treasuryUAsset).toBeNull();
    expect(gov!.lastCycle!.remainingRewards).toBeNull();
  });

  it('a Verse row without governance addresses has no DAO state', async () => {
    // Row fields are settlement-deploy-event-written; missing/zero = none deployed → null
    wireGov(9303n);
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve(chainId === 11155111 && id === 9303n ? ok(view(9303n)) : ok(null)),
    );
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getGovernanceState('9303')).toBeNull();
    expect(rpcMock.getGovernanceSnapshot).not.toHaveBeenCalled();
  });

  it('subgraph failure degrades finalized/proposalCount to null instead of fabricated values', async () => {
    wireGov(9304n);
    graphMock.getGovernanceStatus.mockResolvedValue(unavailable);
    const adapter = await import('../../../lib/data/onchain-source');
    const gov = await adapter.getGovernanceState('9304');
    expect(gov).not.toBeNull();
    // RPC-side facts stay intact; only the unread graph slots go null (degrade, never fabricate)
    expect(gov!.cycleNumber).toBe('3');
    expect(gov!.finalized).toBeNull();
    expect(gov!.proposalCount).toBeNull();
    expect(gov!.delegates).toBeNull();
  });
});
