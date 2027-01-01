// Cache bounds at the million-verse target: both in-process caches are unbounded growth
// vectors otherwise. The graph tier keeps the most recently read 500 query results (a read
// refreshes recency, so a hot verse is not evicted by a cold page scan); the derived-list cache
// keeps the 32 most recently used sort/filter results.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildGraphRepository } from '../../../lib/data/graph/graph-repository';
import type { GraphPort, GraphResponse } from '../../../lib/data/graph/graph-port';
import type { VerseSummaryView } from '../../../lib/data/graph/graph-repository';
import { resolveOutrunChain } from '../../../lib/web3/chains.server';

const GRAPH_ENV = {
  ALCHEMY_KEY_ARB_SEPOLIA: 'k',
  INFURA_KEY_ARB_SEPOLIA: 'k',
  SUBGRAPH_ENDPOINT_ARB_SEPOLIA: 'https://graph.test/arb',
};

const CHAIN = 421614;

const verseRow = (id: string) => ({
  verseId: id,
  name: `Verse ${id}`,
  symbol: 'MOON',
  description: null,
  stage: 'genesis',
  flashGenesis: false,
  uAsset: '0xuusd',
  memecoin: null,
  pol: null,
  yieldVault: null,
  governor: null,
  incentivizer: null,
  endTime: '1770000000',
  unlockTime: '1801536000',
  omnichainIds: [],
  communities: [],
  registeredAtTimestamp: '1768000000',
  totalGenesisFunds: '1',
  totalLeveragedInterest: '1',
  totalPreorderFunds: '1',
  participantCount: 0,
});

/** One port call per uncached query; the response mirrors the requested verse id. */
class CountingPort implements GraphPort {
  calls = 0;

  async query<T>(
    _endpoint: string,
    _document: string,
    variables?: Record<string, unknown>,
  ): Promise<GraphResponse<T>> {
    this.calls += 1;
    return {
      data: { verses: [verseRow(String(variables?.id ?? '0'))] } as unknown as T,
      meta: { block: { number: 1, hasIndexingErrors: false } },
    };
  }
}

// The derived-list path fans out to graph/RPC/metrics modules. Its cache hit skips only the
// enrichment legs (the list read itself always runs), so the observable miss signal is the
// deployed-stage metrics read: getVersePoolPrices runs once per cache miss and never on a hit.
const graphMock = vi.hoisted(() => ({
  getVerseList: vi.fn(),
  getVersePresence: vi.fn(),
  getRaisedSums: vi.fn(),
  getVaultAprStates: vi.fn(),
  getVersePoolPrices: vi.fn(),
  getVerseVolumes: vi.fn(),
}));
vi.mock('@/lib/data/graph/graph-repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/data/graph/graph-repository')>();
  return { ...actual, getGraphRepository: () => graphMock };
});
vi.mock('@/lib/data/metrics-repository', () => ({ getMetricTotals: vi.fn() }));
vi.mock('@/lib/data/repository', () => ({
  getOnchainRepository: () => ({
    getTokenStats: async () => ({ status: 'ok', data: new Map() }),
    getVerseFinancials: async () => ({
      status: 'unavailable',
      reason: 'rpc-error',
      detail: 'test',
    }),
  }),
}));
vi.mock('@/lib/web3/public-client', () => ({ getPublicClient: () => null }));
vi.mock('@/lib/web3/native-price', () => ({ readNativeUsdPrice: async () => null }));

const { clearDiscoveryListCache, getChainVersePage } =
  await import('../../../lib/data/onchain-source');

const ok = <T>(data: T) => ({ status: 'ok' as const, data });

const LOCKED_VIEW: VerseSummaryView = {
  chainId: CHAIN,
  verseId: 1n,
  name: 'Verse',
  symbol: 'MOON',
  description: null,
  stage: 'locked',
  flashGenesis: false,
  uAsset: '0x0000000000000000000000000000000000000001',
  memecoin: null,
  pol: null,
  yieldVault: null,
  governor: null,
  incentivizer: null,
  endTime: 1770000000n,
  unlockTime: 1801536000n,
  omnichainIds: [],
  communities: [],
  registeredAt: 1768000000n,
  raised: { genesis: 1n, leveraged: 1n, leveragedDebt: 10n, preorder: 1n },
  participantCount: 0,
};

describe('graph repository cache bound', () => {
  it('keeps the most recent 500 entries and evicts the least-recently-used', async () => {
    const port = new CountingPort();
    const repo = buildGraphRepository(
      port,
      (chainId) => resolveOutrunChain(chainId, GRAPH_ENV),
      60_000,
      () => 1_000_000,
    );

    for (let i = 1; i <= 501; i++) await repo.getVerseDetail(CHAIN, BigInt(i));
    expect(port.calls).toBe(501);

    // Verse 1 was the least recently used when 501 landed: its entry is gone, so this read
    // must hit the port again.
    await repo.getVerseDetail(CHAIN, 1n);
    expect(port.calls).toBe(502);

    // The newest entry is still cached.
    await repo.getVerseDetail(CHAIN, 501n);
    expect(port.calls).toBe(502);
  });

  it('a read refreshes recency before the bound is hit', async () => {
    const port = new CountingPort();
    const repo = buildGraphRepository(
      port,
      (chainId) => resolveOutrunChain(chainId, GRAPH_ENV),
      60_000,
      () => 1_000_000,
    );

    for (let i = 1; i <= 500; i++) await repo.getVerseDetail(CHAIN, BigInt(i));
    expect(port.calls).toBe(500);

    // Touch verse 1, then overflow: verse 2 is now the least recently used.
    await repo.getVerseDetail(CHAIN, 1n);
    await repo.getVerseDetail(CHAIN, 501n);
    expect(port.calls).toBe(501);

    await repo.getVerseDetail(CHAIN, 1n); // still cached
    expect(port.calls).toBe(501);
    await repo.getVerseDetail(CHAIN, 2n); // evicted
    expect(port.calls).toBe(502);
  });
});

describe('derived-list cache bound', () => {
  beforeEach(() => {
    clearDiscoveryListCache();
    graphMock.getVerseList.mockReset().mockImplementation(async () => ok([LOCKED_VIEW]));
    graphMock.getRaisedSums.mockReset().mockResolvedValue(
      ok({
        sums: new Map(),
        participants: new Map(),
        stages: new Map(),
        present: new Map(),
      }),
    );
    graphMock.getVersePoolPrices.mockReset().mockResolvedValue(ok(new Map()));
    graphMock.getVerseVolumes.mockReset().mockResolvedValue(ok(new Map()));
  });

  it('the 33rd derived list evicts the least-recently-used entry', async () => {
    const page = (query: string) => getChainVersePage(CHAIN, { query }, 10, 0, 'progress', 'desc');

    for (let i = 0; i < 32; i++) await page(`q${i}`);
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(32);

    // Touch the first key: it becomes the most recently used, so the 33rd insert must evict
    // key 1 instead.
    await page('q0');
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(32);

    await page('q32');
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(33);

    await page('q0');
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(33);
    await page('q1');
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(34);
  });
});
