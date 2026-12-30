// Unknown raise-asset degradation (own file: the deployment tables stay `deployed` only with
// the RPC env placeholders provisioned, and that provisioning must not leak into
// onchain-adapter.test.ts whose wallet-chain tests rely on an unstubbed env — the verse-fin
// overlay short-circuits there). Same provisioning precedent as onchain-trade.test.ts.
// A uAsset address outside the static deployment tables resolves to null — never to a
// known-symbol sentinel (a 'UUSD' fallback would ride par pricing and fabricate USD market
// caps). Every raise-asset slot degrades instead.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { graphVerseView, loadDeployment, ok, provisionDataEnv } from '../../support/data-fixtures';

provisionDataEnv();

const graphMock = vi.hoisted(() => ({
  getVerseSummaries: vi.fn(),
}));
vi.mock('@/lib/data/graph/graph-repository', () => ({
  getGraphRepository: () => graphMock,
}));

// The RPC edge stays a seam stub (§11.1): a real threshold read 401s through the fallback
// transport for seconds each run (past the 5s default timeout under full-suite load). Same
// degradation either way — unwrap maps `unavailable` to null, exactly as the 401s did.
const rpcMock = vi.hoisted(() => ({
  getVerseFinancials: vi.fn(),
  getVerseRuntime: vi.fn(),
  getVersePtAddress: vi.fn(),
  getTokenBalances: vi.fn(),
  getTokenTotalSupply: vi.fn(),
  getPoolLpSupply: vi.fn(),
  getPoolReserveAmounts: vi.fn(),
  getVerseSplitInfo: vi.fn(),
  getPreviewRedeemYtUAsset: vi.fn(),
  getVaultState: vi.fn(),
  getGovernanceSnapshot: vi.fn(),
  getPsmState: vi.fn(),
  getStakeSources: vi.fn(),
}));
vi.mock('@/lib/data/repository', () => ({
  getOnchainRepository: () => rpcMock,
}));
for (const read of Object.values(rpcMock))
  read.mockResolvedValue({ status: 'unavailable' as const, reason: 'rpc-error', detail: 'test' });

describe('unknown raise-asset degradation', () => {
  const E = 10n ** 18n;
  const UNKNOWN_UASSET = '0x0000000000000000000000000000000000000uasset';

  function view(verseId: bigint, uAsset: string) {
    return graphVerseView({
      verseId,
      uAsset,
      omnichainIds: [97n],
      raised: { genesis: 5n * E, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
      participantCount: 1,
    });
  }

  beforeEach(() => graphMock.getVerseSummaries.mockReset());

  it('out-of-table uAsset: raiseAsset null and genesis market cap null; in-table UUSD keeps par pricing', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const deployment = loadDeployment(11155111);
    const uusd = deployment.contracts['UAsset.UUSD'] as string;
    graphMock.getVerseSummaries.mockImplementation((chainId: number) =>
      Promise.resolve(
        chainId === 11155111 ? ok([view(1n, UNKNOWN_UASSET), view(2n, uusd)]) : ok([]),
      ),
    );
    const rows = await adapter.getChainVerses();
    const byId = new Map(rows.map((row) => [row.id, row]));
    // unknown address: label and USD cap slots degrade (null 不渲染), no borrowed symbol
    expect(byId.get('1')!.raiseAsset).toBeNull();
    expect(byId.get('1')!.marketCapUsd).toBeNull();
    // genuine UUSD verse: unchanged — par 1, cap = 5 × 7 / 10 × 1 = 3.5
    expect(byId.get('2')!.raiseAsset).toBe('UUSD');
    expect(byId.get('2')!.marketCapUsd).toBeCloseTo(3.5, 10);
  });

  it('participation options fail closed for a null raise asset (no borrowed contracts)', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getParticipationOptions(null)).toEqual({
      raiseAsset: null,
      reserves: [],
      yieldSourceRegistry: [],
      creditAsset: null,
    });
  });

  it('credit option follows the execution chain deployment', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const sepolia = loadDeployment(11155111);
    const sepoliaOptions = await adapter.getParticipationOptions('UUSD', 11155111);
    expect(sepoliaOptions.creditAsset?.id).toBe(sepolia.contracts['GenesisCredit.UUSD']);
    expect(sepoliaOptions.creditAsset?.symbol).toBe('UUSD(Credit)');

    const arbitrumOptions = await adapter.getParticipationOptions('UUSD', 421614);
    expect(arbitrumOptions.creditAsset).toBeNull();
  });

  it('null symbol has no USD sample (rows hide)', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getAssetUsdPrice(null)).toBeNull();
  });

  it('swap reserves fail closed for a null raise asset', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    expect(await adapter.getSwapReserves(null)).toEqual([]);
  });

  it('swap reserves carry only the PSM pair — the stake registry is a separate read', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    // The chain-agnostic half: it must not touch the per-execution-chain stake sources, so
    // the trade desk pays two rounds instead of the whole options payload's serial stack.
    const before = rpcMock.getStakeSources.mock.calls.length;
    await adapter.getSwapReserves('UUSD');
    expect(rpcMock.getStakeSources.mock.calls.length).toBe(before);
  });
});
