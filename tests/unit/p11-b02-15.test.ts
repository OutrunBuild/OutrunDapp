// b02-15: getGovernanceState's toPricedAssets silently dropped a positive-balance registered
// treasury token whose USD price is unavailable (e.g. main-pool composition read failed) and
// still returned the partial sum of the remaining priced tokens as the complete treasury total.
// The component contract (components/design-system/contracts/verse.md:206) says the total
// `treasuryUAsset/remainingRewards` is nullable and "定价不可得=null→整行不渲染"; a partial USD
// total dressed up as complete (DaoFundDialog showed 100% UUSD share, asset count 1).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress } from 'viem';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const deployment = JSON.parse(
  readFileSync(join(repo, 'deployments/testnet/11155111.json'), 'utf8'),
);

process.env.ALCHEMY_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
process.env.INFURA_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
process.env.SUBGRAPH_ENDPOINT_ETHEREUM_SEPOLIA ??= 'http://subgraph.test';

const MEMECOIN = getAddress('0x0a0aa00000000000000000000000000000000001');
const POL = getAddress('0x0a0aa00000000000000000000000000000000002');
const PT = getAddress('0x0a0aa00000000000000000000000000000000003');
const UUSD = deployment.contracts['UAsset.UUSD'];
const GOVERNOR = getAddress('0x0a0aa00000000000000000000000000000000005');
const INCENTIVIZER = getAddress('0x0a0aa00000000000000000000000000000000006');
const VAULT = getAddress('0x0a0aa00000000000000000000000000000000004');
const E = 10n ** 18n;
const ok = <T>(data: T) => ({ status: 'ok' as const, data });
const unavailable = { status: 'unavailable' as const, reason: 'rpc-error', detail: 'test' };

function view(verseId: bigint) {
  return {
    chainId: 11155111,
    verseId,
    name: 'Osmosis Kitty',
    symbol: 'OSMK',
    stage: 'locked' as const,
    flashGenesis: false,
    uAsset: UUSD,
    memecoin: MEMECOIN,
    pol: POL,
    yieldVault: VAULT,
    governor: GOVERNOR,
    incentivizer: INCENTIVIZER,
    endTime: 1800000000n,
    unlockTime: 1800000000n,
    omnichainIds: [11155111n],
    communities: [],
    registeredAt: 1790000000n,
    raised: { genesis: 0n, leveraged: 0n, preorder: 0n },
    participantCount: 0,
  };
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

const PAIRS: Record<string, [bigint, bigint]> = {
  main: [200_000n * E, 1_000n * E],
  'pol-uasset': [800n * E, 1_000n * E],
  'pt-uasset': [1_600n * E, 1_000n * E],
  'pt-pol': [500n * E, 400n * E],
};

beforeEach(() => {
  for (const fn of Object.values(graphMock)) fn.mockReset();
  for (const fn of Object.values(rpcMock)) fn.mockReset();
  graphMock.getPoolLpFeesSince.mockResolvedValue(ok(new Map()));
  graphMock.getVersePoolPrices.mockResolvedValue(ok(new Map()));
  rpcMock.getTokenStats.mockResolvedValue(ok(new Map()));
  rpcMock.getSwapQuote.mockResolvedValue(
    ok({
      feeBps: 100n,
      estimatedUserInputAmount: 1_000_000n,
      estimatedUserOutputAmount: 990_000n,
      estimatedProtocolFeeAmount: 0n,
      estimatedLpFeeAmount: 0n,
      protocolFeeOnInput: true,
    }),
  );
});

function wireGov(verseId: bigint, treasury?: { tokens: string[]; balances: bigint[] }) {
  graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
    Promise.resolve(chainId === 11155111 && id === verseId ? ok(view(verseId)) : ok(null)),
  );
  rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
  rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
  rpcMock.getVerseStage.mockResolvedValue(unavailable);
  rpcMock.getGovernanceSnapshot.mockResolvedValue(
    ok({
      currentCycleId: 3n,
      cycleDurationSecs: 90n * 86_400n,
      current: {
        startTime: 1_790_000_000n,
        endTime: 1_790_000_000n + 90n * 86_400n,
        totalVotes: 100n * E,
      },
      previous: null,
      treasury: treasury ?? { tokens: [UUSD, MEMECOIN], balances: [2_000n * E, 500_000_000n * E] },
      previousTreasury: null,
      rewards: { tokens: [MEMECOIN], amounts: [200_000_000n * E] },
    }),
  );
  rpcMock.getTokenTotalSupply.mockResolvedValue(ok(42_000_000n * E));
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
    ok({ finalized: false, proposalTotal: 3, proposalActive: 1, activeDelegates: null }),
  );
}

describe('p11 b02-15: governance treasury USD total with an unpriced positive-balance asset', () => {
  it('does not present a partial USD total as complete when a held registered token is unpriced', async () => {
    wireGov(9601n);
    // Main-pool composition unreadable → priceMeme === null; UUSD still prices at par 1.
    rpcMock.getPoolLpSupply.mockResolvedValue(unavailable);
    const adapter = await import('../../lib/data/onchain-source');

    const gov = await adapter.getGovernanceState('9601');
    expect(gov).not.toBeNull();
    // The Governor holds 2,000 UUSD and 500,000,000 MEMECOIN. The memecoin leg cannot be
    // priced, so the treasury's USD total is unknown — it must be null (row not rendered), not
    // the $2,000 UUSD subtotal dressed up as the whole treasury.
    expect(gov!.treasuryUAsset).toBeNull();
    expect(gov!.treasuryAssets).toBeNull();
  });

  it('keeps the full total when every held registered token is priced (positive control)', async () => {
    wireGov(9602n);
    const adapter = await import('../../lib/data/onchain-source');
    const gov = await adapter.getGovernanceState('9602');
    expect(gov!.treasuryUAsset).toBeCloseTo(2_000 + 2_500_000, 0);
    expect(gov!.treasuryAssets).toHaveLength(2);
  });

  it('does not let a zero-balance unpriced token null the total', async () => {
    wireGov(9603n, {
      tokens: [UUSD, MEMECOIN],
      balances: [2_000n * E, 0n],
    });
    rpcMock.getPoolLpSupply.mockResolvedValue(unavailable);
    const adapter = await import('../../lib/data/onchain-source');
    const gov = await adapter.getGovernanceState('9603');
    expect(gov!.treasuryUAsset).toBeCloseTo(2_000, 6);
    expect(gov!.treasuryAssets).toHaveLength(1);
  });
});
