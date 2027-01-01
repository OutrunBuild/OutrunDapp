// b02-1: getChainVersePage / loadDerivedListEntry declared and forwarded `filter.fastGenesis`,
// but graph-repository's VerseListFilter reads `filter.flashGenesis` (versePageWhere). TypeScript
// structural typing hid the mismatch, so the genesis Fast/Normal mode filter was silently
// dropped on the keyword-search path and every live/derived fallback page.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import deploy from '../../deployments/testnet/11155111.json';
import { getAddress } from 'viem';

const UUSD = getAddress(deploy.contracts['UAsset.UUSD']);
const MEMECOIN = getAddress('0x0a0aa00000000000000000000000000000000001');

const graphMock = vi.hoisted(() => ({
  getVersePage: vi.fn(),
  getVerseList: vi.fn(),
  getRaisedSums: vi.fn(),
  getVerseSummaries: vi.fn(),
  getVersePresence: vi.fn(),
  getVersePoolPrices: vi.fn(),
  getVerseVolumes: vi.fn(),
  getVerseDetail: vi.fn(),
  getHomeMetrics: vi.fn(),
  getDeployedVerseIds: vi.fn(),
  getGovernanceStatus: vi.fn(),
  getVaultAprStates: vi.fn(),
}));
vi.mock('@/lib/data/graph/graph-repository', () => ({
  getGraphRepository: () => graphMock,
}));

const rpcMock = vi.hoisted(() => ({
  getVerseFinancials: vi.fn(),
  getVerseRuntime: vi.fn(),
  getVerseStage: vi.fn(),
  getTokenStats: vi.fn(),
  getTokenBalances: vi.fn(),
  getTokenTotalSupply: vi.fn(),
}));
vi.mock('@/lib/data/repository', () => ({ getOnchainRepository: () => rpcMock }));

const E = 10n ** 18n;
const ok = <T>(data: T) => ({ status: 'ok' as const, data });
const unavailable = {
  status: 'unavailable' as const,
  reason: 'rpc-error' as const,
  detail: 'test',
};

function summary(chainId: number, verseId: bigint) {
  return {
    chainId,
    verseId,
    name: 'Fast Verse',
    symbol: 'FAST',
    stage: 'genesis' as const,
    flashGenesis: true,
    uAsset: UUSD,
    memecoin: MEMECOIN,
    pol: null,
    yieldVault: null,
    governor: null,
    incentivizer: null,
    endTime: 1800000000n,
    unlockTime: 1800086400n,
    omnichainIds: [11155111n],
    communities: [],
    registeredAt: 1790000000n,
    raised: { genesis: E, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
    participantCount: 1,
  };
}

beforeEach(() => {
  for (const fn of Object.values(graphMock)) fn.mockReset();
  for (const fn of Object.values(rpcMock)) fn.mockReset();
  rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
  rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
  rpcMock.getVerseStage.mockResolvedValue(unavailable);
  rpcMock.getTokenStats.mockResolvedValue(unavailable);
  graphMock.getRaisedSums.mockResolvedValue(
    ok({
      sums: new Map(),
      participants: new Map(),
      stages: new Map(),
      present: new Map(),
      governors: new Map(),
      uAssets: new Map(),
    }),
  );
  graphMock.getVersePage.mockResolvedValue(
    ok({ chainId: 11155111, verses: [summary(11155111, 7n)], hasMore: false }),
  );
  graphMock.getVerseList.mockResolvedValue(ok([summary(11155111, 7n)]));
  graphMock.getVaultAprStates.mockResolvedValue(ok(null));
});

describe('p11 b02-1: fastGenesis mode filter across the onchain -> graph boundary', () => {
  it('maps filter.fastGenesis to graph filter.flashGenesis for getVersePage (live/search page)', async () => {
    const adapter = await import('../../lib/data/onchain-source');
    await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis', fastGenesis: true },
      24,
      0,
      'createtime',
      'desc',
    );
    expect(graphMock.getVersePage).toHaveBeenCalledTimes(1);
    const forwarded = graphMock.getVersePage.mock.calls[0]![1] as Record<string, unknown>;
    expect(forwarded).toMatchObject({ stage: 'genesis', flashGenesis: true });
    expect(forwarded).not.toHaveProperty('fastGenesis');
  });

  it('maps filter.fastGenesis to graph filter.flashGenesis for keyword search', async () => {
    const adapter = await import('../../lib/data/onchain-source');
    await adapter.getChainVersePage(
      11155111,
      { query: 'fast', fastGenesis: true },
      24,
      0,
      'createtime',
      'desc',
    );
    const forwarded = graphMock.getVersePage.mock.calls[0]![1] as Record<string, unknown>;
    expect(forwarded).toMatchObject({ query: 'fast', flashGenesis: true });
  });

  it('maps filter.fastGenesis to graph filter.flashGenesis for getVerseList (derived live fallback)', async () => {
    const adapter = await import('../../lib/data/onchain-source');
    adapter.clearDiscoveryListCache();
    await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis', fastGenesis: true },
      24,
      0,
      'size',
      'desc',
    );
    expect(graphMock.getVerseList).toHaveBeenCalledTimes(1);
    const forwarded = graphMock.getVerseList.mock.calls[0]![1] as Record<string, unknown>;
    expect(forwarded).toMatchObject({ stage: 'genesis', flashGenesis: true });
  });

  it('keeps normal-genesis mode as flashGenesis false and omits absent keys', async () => {
    const adapter = await import('../../lib/data/onchain-source');
    adapter.clearDiscoveryListCache();
    await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis', fastGenesis: false },
      24,
      0,
      'createtime',
      'desc',
    );
    expect(graphMock.getVersePage.mock.calls[0]![1]).toEqual({
      stage: 'genesis',
      flashGenesis: false,
    });
  });

  it('keys the derived list cache by fastGenesis when a keyword query is present', async () => {
    const adapter = await import('../../lib/data/onchain-source');
    adapter.clearDiscoveryListCache();
    await adapter.getChainVersePage(
      11155111,
      { query: 'fast', fastGenesis: true },
      24,
      0,
      'size',
      'desc',
    );
    expect(graphMock.getVerseList).toHaveBeenCalledTimes(1);
    await adapter.getChainVersePage(
      11155111,
      { query: 'fast', fastGenesis: false },
      24,
      0,
      'size',
      'desc',
    );
    expect(graphMock.getVerseList).toHaveBeenCalledTimes(2);
    expect(graphMock.getVerseList.mock.calls[1]![1]).toMatchObject({
      query: 'fast',
      flashGenesis: false,
    });
  });
});
