// b02-5: getPolPosition cached `{ info, ytLeg, memeLegPerUnit }` from the verse-split config
// group. When getPreviewRedeemYtUAsset failed (pre-settlement revert or transient RPC), ytLeg was
// null but the callback returned a non-null object, so cachedConfig treated it as fresh for 30 s
// and later getPolPosition calls never retried the preview — contradicting the comment "preview
// reverts pre-settlement → null leg, retried rather than cached as a hard failure".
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
    yieldVault: null,
    governor: null,
    incentivizer: null,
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
const TOKEN_OF: Record<string, string> = {
  main: MEMECOIN,
  'pol-uasset': POL,
  'pt-uasset': PT,
  'pt-pol': PT,
};

async function wireComposition(verseId: bigint) {
  graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
    Promise.resolve(chainId === 11155111 && id === verseId ? ok(view(verseId)) : ok(null)),
  );
  rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
  rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
  rpcMock.getVerseStage.mockResolvedValue(unavailable);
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
  rpcMock.getTokenStats.mockResolvedValue(ok(new Map()));
  graphMock.getVersePoolPrices.mockResolvedValue(ok(new Map()));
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
  rpcMock.getPoolLpSupply.mockResolvedValue(ok(1_000n * E));
  rpcMock.getPoolReserveAmounts.mockImplementation(
    (_c: number, _r: string, base: string, _q: string, liquidity: bigint) => {
      const kind = Object.keys(PAIRS).find((k) => TOKEN_OF[k] === base) ?? 'main';
      const [amountBase, amountQuote] = PAIRS[kind]!;
      return Promise.resolve(ok(liquidity <= 0n ? [0n, 0n] : [amountBase, amountQuote]));
    },
  );
}

function wireSplit(verseId: bigint, ytReverts: boolean) {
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
  rpcMock.getPreviewRedeemYtUAsset.mockResolvedValue(
    ytReverts ? unavailable : ok(28_100_000_000_000_000n),
  );
}

beforeEach(() => {
  for (const fn of Object.values(graphMock)) fn.mockReset();
  for (const fn of Object.values(rpcMock)) fn.mockReset();
  graphMock.getPoolLpFeesSince.mockResolvedValue(ok(new Map()));
});

describe('p11 b02-5: YT preview failure must be retried, not cached for 30s', () => {
  it('retries the preview on the next getPolPosition call within the config TTL', async () => {
    const verseId = 9501n;
    await wireComposition(verseId);
    wireSplit(verseId, true);
    const adapter = await import('../../lib/data/onchain-source');

    const first = await adapter.getPolPosition('9501');
    expect(first).not.toBeNull();
    expect(first!.ytRedeemUAssetPerUnit).toBeNull();
    expect(rpcMock.getPreviewRedeemYtUAsset).toHaveBeenCalledTimes(1);

    // The preview read recovers (e.g. a transient RPC error clears); the next call inside
    // the 30 s config TTL must retry the preview and show the leg.
    rpcMock.getPreviewRedeemYtUAsset.mockResolvedValue(ok(28_100_000_000_000_000n));
    const second = await adapter.getPolPosition('9501');
    expect(rpcMock.getPreviewRedeemYtUAsset).toHaveBeenCalledTimes(2);
    expect(second!.ytRedeemUAssetPerUnit).toBeCloseTo(0.0281, 12);
  });

  it('keeps the splitter info cached while retrying only the failed preview', async () => {
    const verseId = 9502n;
    await wireComposition(verseId);
    wireSplit(verseId, true);
    const adapter = await import('../../lib/data/onchain-source');

    await adapter.getPolPosition('9502');
    expect(rpcMock.getVerseSplitInfo).toHaveBeenCalledTimes(1);
    const second = await adapter.getPolPosition('9502');
    expect(rpcMock.getVerseSplitInfo).toHaveBeenCalledTimes(1);
    expect(second!.uAssetPerPol).toBeCloseTo(0.62, 12);
    expect(rpcMock.getPreviewRedeemYtUAsset).toHaveBeenCalledTimes(2);
  });
});
