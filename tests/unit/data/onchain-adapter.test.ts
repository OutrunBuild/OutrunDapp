// Onchain adapter contract tests: the adapter is the site's only data source, reached by pages
// through the `site-data` facade. These tests lock the seam rules:
//  (1) export-surface parity: every getter/constant consumed by pages is provided by the adapter
//  (2) the async page-consumer pattern is sound (getters are awaited, never assumed sync)
//  (3) shared constants come from the neutral type leaves, not from a data module
import { describe, expect, it, vi, beforeEach } from 'vitest';
import baseDeploy from '../../../deployments/84532.json';
const graphMock = vi.hoisted(() => ({
  getVerseSummaries: vi.fn(),
  getVersePage: vi.fn(),
  getRaisedSums: vi.fn(),
  getVerseList: vi.fn(),
  getVersePresence: vi.fn(),
  getVersePoolPrices: vi.fn(),
  getVerseVolumes: vi.fn(),
  getVerseDetail: vi.fn(),
  getHomeMetrics: vi.fn(),
  getDeployedVerseIds: vi.fn(),
}));
vi.mock('@/lib/data/graph/graph-repository', () => ({
  getGraphRepository: () => graphMock,
}));

// The detail market-cap path reads the main-pool price (Graph) and the per-chain memecoin
// supply (RPC). Default every RPC read to a failed read so the pre-existing suites keep their
// "unstubbed env degrades" semantics; market-cap tests override the two methods they need.
const rpcMock = vi.hoisted(() => ({
  getVerseFinancials: vi.fn(),
  getVerseRuntime: vi.fn(),
  getVerseStage: vi.fn(),
  getTokenStats: vi.fn(),
  getBalancesOf: vi.fn(),
  getVaultState: vi.fn(),
}));
vi.mock('@/lib/data/repository', () => ({ getOnchainRepository: () => rpcMock }));

const RPC_UNAVAILABLE = {
  status: 'unavailable' as const,
  reason: 'rpc-error' as const,
  detail: 'test',
};

beforeEach(() => {
  for (const fn of Object.values(rpcMock)) fn.mockReset().mockResolvedValue(RPC_UNAVAILABLE);
  graphMock.getHomeMetrics.mockReset().mockResolvedValue({
    status: 'ok',
    data: { participantCount: 0 },
  });
  graphMock.getDeployedVerseIds.mockReset().mockResolvedValue({
    status: 'ok',
    data: { complete: true, verseIds: new Set<string>() },
  });
});

describe('onchain adapter seam', () => {
  it('re-exports the full runtime surface consumed by components', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const surface = [
      'PROTECTION_WINDOW_MS',
      'getVerse',
      'getVerseReadState',
      'getChains',
      'getCreateConfig',
      'getOccupiedSymbols',
      'getParticipationOptions',
      'getSwapReserves',
      'getFaucet',
      'getReferral',
      'getVerseTrade',
      'getStaking',
      'getPolPosition',
      'getGovernanceState',
      'getAssetUsdPrice',
      'getWalletAssets',
      'getWalletBalances',
      'getPsmPair',
      'getCdpPositions',
      'getUsrSavings',
      'getVaultRows',
      'getPortfolioActions',
      'getParticipationRows',
      'getPortfolioSignals',
      'getParticipations',
      'getAssets',
      'getDisplayAccount',
      'getHomeMetrics',
    ];
    for (const name of surface) {
      expect(adapter, `adapter export ${name}`).toHaveProperty(name);
    }
    expect(adapter.PROTECTION_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('PROTECTION_WINDOW_MS comes from the shared type leaf', async () => {
    const types = await import('../../../lib/data/types');
    const adapter = await import('../../../lib/data/onchain-source');
    expect(adapter.PROTECTION_WINDOW_MS).toBe(types.PROTECTION_WINDOW_MS);
  });

  it('exposes the chain-scoped row getters alongside the snapshot surface', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    expect(adapter).toHaveProperty('getChainVerses');
    expect(adapter).toHaveProperty('getChainVersePage');
  });
});

// Chain-scoped rows (getChainVerses): one row per (verse, registered chain), each row
// carrying that chain's OWN local genesis state — raised/progress/participants are never summed
// across chains (each chain settles its own genesis independently). Omni totals ride the
// sidecar fields for the fact row only.
describe('getChainVerses chain-scoped rows', () => {
  const E = 10n ** 18n;
  const okList = (data: unknown[]) => ({ status: 'ok' as const, data });
  const unavailable = { status: 'unavailable' as const, reason: 'rpc-error', detail: 'test' };

  /** Raised legs for a view; the borrowed principal defaults to ten times the interest (a 10%
   *  rate) unless `leveragedDebt` is passed (null = the endpoint served none). */
  function view(
    chainId: number,
    verseId: bigint,
    raised: {
      genesis: bigint;
      leveraged: bigint;
      leveragedDebt?: bigint | null;
      preorder: bigint;
    },
    participantCount: number,
    endTime = 1800000000n,
  ) {
    return {
      chainId,
      verseId,
      name: 'Omnichain Verse',
      symbol: 'OCV',
      stage: 'genesis' as const,
      flashGenesis: false,
      uAsset: '0x0000000000000000000000000000000000000uasset',
      memecoin: null,
      pol: null,
      yieldVault: null,
      governor: null,
      incentivizer: null,
      endTime,
      unlockTime: endTime + 86_400n,
      omnichainIds: [11155111n, 421614n, 84532n],
      communities: [],
      registeredAt: 1790000000n,
      raised: { leveragedDebt: raised.leveraged * 10n, ...raised },
      participantCount,
    };
  }

  function perChain(lists: Record<number, unknown[] | null>) {
    graphMock.getVerseSummaries.mockImplementation((chainId: number) =>
      Promise.resolve(lists[chainId] ? okList(lists[chainId]!) : unavailable),
    );
  }

  beforeEach(() => graphMock.getVerseSummaries.mockReset());

  it('emits one row per chain with local raised, omni sidecars summed', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    perChain({
      421614: [view(421614, 123456789n, { genesis: 2n * E, leveraged: 1n * E, preorder: 0n }, 3)],
      84532: [view(84532, 123456789n, { genesis: 4n * E, leveraged: 0n, preorder: 5n * E }, 5)],
      11155111: [
        view(11155111, 123456789n, { genesis: 1n * E, leveraged: 0n, preorder: 2n * E }, 2),
      ],
    });
    const rows = await adapter.getChainVerses();
    expect(graphMock.getVerseSummaries).toHaveBeenCalledTimes(3);
    expect(rows).toHaveLength(3);
    const byChain = new Map(rows.map((row) => [row.chainId, row]));
    // each row shows its own chain's local state — never the cross-chain sum
    expect(byChain.get(421614)!.normalRaised).toBe(2);
    expect(byChain.get(421614)!.leverageInterest).toBe(1);
    expect(byChain.get(421614)!.preorderRaised).toBe(0);
    expect(byChain.get(421614)!.participantCount).toBe(3);
    expect(byChain.get(84532)!.normalRaised).toBe(4);
    expect(byChain.get(11155111)!.normalRaised).toBe(1);
    // omni sidecars carry the cross-chain totals on every row (2+4+1 / 1+0+0 / 3+5+2)
    // Raised excludes preorder: 2+4+1 normal + 1 leverage = 8; participants 3+5+2 = 10.
    for (const row of rows) {
      expect(row.id).toBe('123456789');
      expect(row.governanceChain).toBe(11155111);
      expect(row.omniRaised).toBe(8);
      expect(row.omniParticipantCount).toBe(10);
      // `participationSize` is the ranked size key: the cross-chain normal + leverage sum
      // (preorder excluded) — per-chain legs stay in normalRaised/leverageInterest.
      expect(row.participationSize).toBe(8);
    }
  });

  it('snapshot: a failed chain read is skipped — the omni totals stay partial sums', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    perChain({
      421614: [view(421614, 1n, { genesis: 1n * E, leveraged: 0n, preorder: 0n }, 1)],
      84532: null,
      11155111: [view(11155111, 1n, { genesis: 3n * E, leveraged: 0n, preorder: 0n }, 1)],
    });
    const rows = await adapter.getChainVerses();
    // 84532 failed; the verse still read on 421614 (1) and 11155111 (3): raised 1 + 3,
    // participants 1 + 1 — one outage never blanks the all-chain slots.
    expect(rows[0]!.omniRaised).toBe(4);
    expect(rows[0]!.omniParticipantCount).toBe(2);
  });

  it('an unrepresentable timestamp degrades its own slot instead of failing the list', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    // 8_640_000_000_001s is the first value past Date's ±8.64e15 ms range — toISOString
    // would throw and take the whole getter with it; the row must keep the rest of its data.
    perChain({
      421614: null,
      84532: null,
      11155111: [
        view(11155111, 7n, { genesis: 1n * E, leveraged: 0n, preorder: 0n }, 1, 8_640_000_000_001n),
      ],
    });
    const rows = await adapter.getChainVerses();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.endsAt).toBeNull();
    expect(rows[0]!.unlockTimeAt).toBeNull();
    expect(rows[0]!.normalRaised).toBe(1);
    expect(rows[0]!.createdAt).toBe(new Date(1_790_000_000_000).toISOString());
  });
});

describe('getChainVersePage server page', () => {
  const E = 10n ** 18n;
  const ok = (data: unknown) => ({ status: 'ok' as const, data });

  function summary(chainId: number, verseId: bigint, genesis: bigint, participants: number) {
    return {
      chainId,
      verseId,
      name: 'Omnichain Verse',
      symbol: 'OCV',
      stage: 'genesis' as const,
      flashGenesis: false,
      uAsset: '0x0000000000000000000000000000000000000uasset',
      memecoin: null,
      pol: null,
      yieldVault: null,
      governor: null,
      incentivizer: null,
      endTime: 1800000000n,
      unlockTime: 1800086400n,
      omnichainIds: [11155111n, 421614n],
      communities: [],
      registeredAt: 1790000000n,
      raised: { genesis, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
      participantCount: participants,
    };
  }

  beforeEach(() => {
    graphMock.getVerseSummaries.mockReset();
    graphMock.getVersePage.mockReset();
    graphMock.getRaisedSums.mockReset();
    graphMock.getVerseList.mockReset();
  });

  it('serves one chain window with local raised and page-scoped omni sidecar', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVersePage.mockResolvedValue(
      ok({ chainId: 11155111, verses: [summary(11155111, 7n, 3n * E, 2)], hasMore: true }),
    );
    graphMock.getRaisedSums.mockImplementation((chainId: number) =>
      Promise.resolve(
        chainId === 421614
          ? ok({
              sums: new Map([
                ['7', { genesis: 1n * E, leveraged: 0n, leveragedDebt: 0n, preorder: 0n }],
              ]),
              present: new Set(['7']),
            })
          : ok({ sums: new Map(), present: new Set() }),
      ),
    );
    const page = await adapter.getChainVersePage(11155111, { stage: 'genesis' }, 24, 0);
    expect(graphMock.getVersePage).toHaveBeenCalledWith(11155111, { stage: 'genesis' }, 24, 0, {
      field: 'registeredAtTimestamp',
      direction: 'desc',
    });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]!.chainId).toBe(11155111);
    expect(page.rows[0]!.normalRaised).toBe(3);
    expect(page.rows[0]!.omniRaised).toBe(4);
    // Landed set = the selected chain plus the sibling whose subgraph returned the verse row
    expect(page.rows[0]!.deployedChainIds).toEqual([421614, 11155111]);
    expect(page.hasMore).toBe(true);
    expect(page.chainIds).toEqual([421614, 84532, 11155111]);
  });

  it('a failed sibling read is skipped: omniRaised keeps the readable partial sum', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVersePage.mockResolvedValue(
      ok({ chainId: 11155111, verses: [summary(11155111, 7n, 3n * E, 2)], hasMore: false }),
    );
    graphMock.getRaisedSums.mockImplementation((chainId: number) =>
      Promise.resolve(
        chainId === 421614
          ? { status: 'unavailable' as const, reason: 'rpc-error' as const, detail: 'timeout' }
          : ok({ sums: new Map(), present: new Set() }),
      ),
    );
    const page = await adapter.getChainVersePage(11155111, { stage: 'genesis' }, 24, 0);
    // 421614 unread: the verse's own legs (3) and count (2) stand — never blanked.
    expect(page.rows[0]!.omniRaised).toBe(3);
    expect(page.rows[0]!.omniParticipantCount).toBe(2);
    // The fixture's uAsset address is outside the deployment tables: the cap slot stays null
    // because the raise asset is unresolvable, not because a sibling failed.
    expect(page.rows[0]!.marketCapUsd).toBeNull();
  });

  it('derived sort reads the full list and slices the global order', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseList.mockResolvedValue(
      ok([
        summary(11155111, 1n, 10n * E, 1),
        summary(11155111, 2n, 30n * E, 1),
        summary(11155111, 3n, 20n * E, 1),
      ]),
    );
    graphMock.getRaisedSums.mockResolvedValue(ok({ sums: new Map(), present: new Set() }));
    const first = await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis' },
      2,
      0,
      'size',
      'desc',
    );
    expect(graphMock.getVerseList).toHaveBeenCalled();
    expect(first.rows.map((row) => row.id)).toEqual(['2', '3']);
    expect(first.hasMore).toBe(true);
    const second = await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis' },
      2,
      2,
      'size',
      'desc',
    );
    expect(second.rows.map((row) => row.id)).toEqual(['1']);
    expect(second.hasMore).toBe(false);
  });

  it('applySizeUsdKey prices each raise asset once; unpriced/unresolved rows keep null', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const calls: string[] = [];
    const rows = [
      { raiseAsset: 'UUSD', participationSize: 100, participationSizeUsd: null },
      { raiseAsset: 'UUSD', participationSize: 50, participationSizeUsd: null },
      { raiseAsset: 'UUSD', participationSize: null, participationSizeUsd: null },
      { raiseAsset: 'UETH', participationSize: 10, participationSizeUsd: null },
      { raiseAsset: 'UBNB', participationSize: 7, participationSizeUsd: null },
      { raiseAsset: null, participationSize: 9, participationSizeUsd: null },
    ] as unknown as Parameters<typeof adapter.applySizeUsdKey>[0];
    await adapter.applySizeUsdKey(rows, async (asset) => {
      calls.push(asset);
      return asset === 'UUSD' ? 1 : asset === 'UETH' ? 2000 : null;
    });
    // One price read per distinct asset (Set order); UBNB unpriced, the unresolved
    // address and the uncomputed raw size keep the null key — those rows sink in the size sort.
    expect(calls).toEqual(['UUSD', 'UETH', 'UBNB']);
    expect(rows.map((row) => row.participationSizeUsd)).toEqual([
      100,
      50,
      null,
      20_000,
      null,
      null,
    ]);
  });

  it('chain-0 probe returns the static option set with zero reads', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const probe = await adapter.getChainVersePage(0, {}, 1, 0);
    expect(probe).toEqual({ rows: [], hasMore: false, chainIds: [421614, 84532, 11155111] });
    expect(graphMock.getVersePage).not.toHaveBeenCalled();
  });
});

describe('getVerse wallet-chain rows + omni participant count', () => {
  const E = 10n ** 18n;

  /** Raised legs for a detail view; the borrowed principal defaults to ten times the interest
   *  unless `leveragedDebt` is passed (null = the endpoint served none). */
  function detailView(
    chainId: number,
    raised: {
      genesis: bigint;
      leveraged: bigint;
      leveragedDebt?: bigint | null;
      preorder: bigint;
    },
    participantCount: number,
  ) {
    return {
      chainId,
      verseId: 77n,
      name: 'Omnichain Verse',
      symbol: 'OCV',
      stage: 'genesis' as const,
      flashGenesis: false,
      uAsset: '0x0000000000000000000000000000000000000uasset',
      memecoin: null,
      pol: null,
      yieldVault: null,
      governor: null,
      incentivizer: null,
      endTime: 1800000000n,
      unlockTime: 1800000000n + 86_400n,
      omnichainIds: [11155111n, 84532n, 421614n],
      communities: [],
      registeredAt: 1790000000n,
      raised: { leveragedDebt: raised.leveraged * 10n, ...raised },
      participantCount,
    };
  }

  beforeEach(() => {
    graphMock.getVerseDetail.mockReset();
    // Point reads: 11155111 and 84532 landed the verse, 421614 did not. The RPC overlay fails
    // (unstubbed env) → the verse returns before the financial overlay, exercising the map.
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve({
        status: 'ok' as const,
        data:
          String(id) === '77' && chainId !== 421614
            ? chainId === 11155111
              ? detailView(11155111, { genesis: 1n * E, leveraged: 0n, preorder: 0n }, 2)
              : detailView(84532, { genesis: 4n * E, leveraged: 2n * E, preorder: 0n }, 5)
            : null,
      }),
    );
  });

  it('carries a per-chain row for every landed chain (wallet-chain displays switch on it)', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const verse = await adapter.getVerse('77');
    expect(verse).not.toBeNull();
    expect(verse!.chainAggregates!['11155111']).toEqual({
      normalRaised: 1,
      leverageInterest: 0,
      preorderRaised: 0,
      participantCount: 2,
    });
    expect(verse!.chainAggregates!['84532']).toEqual({
      normalRaised: 4,
      leverageInterest: 2,
      preorderRaised: 0,
      participantCount: 5,
    });
    expect(verse!.chainAggregates!['421614']).toBeUndefined();
    expect(verse!.deployedChainIds).toEqual([84532, 11155111]);
  });

  it('sums the per-chain distinct participant counts across the landed set', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const verse = await adapter.getVerse('77');
    expect(verse!.omniParticipantCount).toBe(7);
    // A chain that answered ok(null) has simply not landed the verse — absence is a valid 0,
    // never a failure that voids the cross-chain totals.
    expect(verse!.omniRaised).toBe(7);
  });

  it('a failed chain read is skipped: the omni totals stay partial sums', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve(
        String(id) === '77' && chainId === 421614
          ? { status: 'unavailable' as const, reason: 'rpc-error' as const, detail: 'timeout' }
          : {
              status: 'ok' as const,
              data:
                String(id) === '77' && chainId !== 421614
                  ? chainId === 11155111
                    ? detailView(11155111, { genesis: 1n * E, leveraged: 0n, preorder: 0n }, 2)
                    : detailView(84532, { genesis: 4n * E, leveraged: 2n * E, preorder: 0n }, 5)
                  : null,
            },
      ),
    );
    const verse = await adapter.getVerse('77');
    // 421614 failed; the verse still read on 11155111 (1 raised, 2 count) and 84532 (6, 5).
    expect(verse!.omniRaised).toBe(7);
    expect(verse!.omniParticipantCount).toBe(7);
  });
});

// A `getVerse` miss has two causes that must render differently: every indexed chain
// positively answered "no record" (a not-found answer), or at least one read failed while
// none landed a copy (existence unknown — a load failure, never a "not found" claim).
describe('getVerseReadState', () => {
  const E = 10n ** 18n;
  const failed = {
    status: 'unavailable' as const,
    reason: 'rpc-error' as const,
    detail: 'timeout',
  };
  const absent = { status: 'ok' as const, data: null };
  const copy = (chainId: number) => ({
    chainId,
    verseId: 77n,
    name: 'Omnichain Verse',
    symbol: 'OCV',
    stage: 'genesis' as const,
    flashGenesis: false,
    uAsset: '0x0000000000000000000000000000000000000uasset',
    memecoin: null,
    pol: null,
    yieldVault: null,
    governor: null,
    incentivizer: null,
    endTime: 1800000000n,
    unlockTime: 1800000000n + 86_400n,
    omnichainIds: [11155111n, 84532n, 421614n],
    communities: [],
    registeredAt: 1790000000n,
    raised: { genesis: 1n * E, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
    participantCount: 2,
  });

  beforeEach(() => graphMock.getVerseDetail.mockReset());

  it('reports unavailable when every chain read fails; getVerse still answers null', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseDetail.mockResolvedValue(failed);

    expect(await adapter.getVerse('77')).toBeNull();
    expect(await adapter.getVerseReadState('77')).toBe('unavailable');
  });

  it('reports absent only when every chain positively answers no record', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseDetail.mockResolvedValue(absent);

    expect(await adapter.getVerseReadState('77')).toBe('absent');
  });

  it('keeps an unread id unavailable when a chain failed and none landed a copy', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseDetail.mockImplementation((chainId: number) =>
      Promise.resolve(chainId === 11155111 ? failed : absent),
    );

    expect(await adapter.getVerseReadState('77')).toBe('unavailable');
  });

  it('reports present when a chain landed a copy, even with a failed sibling', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseDetail.mockImplementation((chainId: number) =>
      Promise.resolve(chainId === 11155111 ? { status: 'ok', data: copy(11155111) } : failed),
    );

    expect((await adapter.getVerse('77'))?.id).toBe('77');
    expect(await adapter.getVerseReadState('77')).toBe('present');
  });

  it('treats a malformed id as absent: a garbage URL stays a not-found answer', async () => {
    const adapter = await import('../../../lib/data/onchain-source');

    expect(await adapter.getVerseReadState('not-a-verse')).toBe('absent');
    expect(graphMock.getVerseDetail).not.toHaveBeenCalled();
  });
});

// Detail market cap (spec §3.2): one formula shared with the discovery card.
//  genesis  = ((Σ normal + leveraged principal) × 7 / 10 + Σ preorder) × uAsset USD price
//             (the principal POLend lent = interest × 1e18 / rate, never the interest itself)
//  deployed = Σ per chain (local main-pool price × local supply) × uAsset USD price
//  refund   = 0 (an all-refund verse is 0, not null)
//  any testnet chain read failed → its contribution is skipped; the cap sums the rest
describe('getVerse detail market cap', () => {
  const E = 10n ** 18n;
  // Read from the deployment table rather than pinned: the raise-asset symbol resolves by
  // exact address, so a redeploy would otherwise null every cap under test.
  const UUSD = baseDeploy.contracts['UAsset.UUSD'];

  // The raise-asset symbol is resolved from the deployment tables, whose RPC templates require
  // env values. Stub them so the registry resolves here without real endpoints (kept by the
  // RPC mock below — no network read happens).
  beforeEach(() => {
    for (const key of [
      'ALCHEMY_KEY_ETHEREUM_SEPOLIA',
      'INFURA_KEY_ETHEREUM_SEPOLIA',
      'ALCHEMY_KEY_ARB_SEPOLIA',
      'INFURA_KEY_ARB_SEPOLIA',
      'ALCHEMY_KEY_BASE_SEPOLIA',
      'INFURA_KEY_BASE_SEPOLIA',
    ]) {
      vi.stubEnv(key, 'test');
    }
  });

  type Stage = 'genesis' | 'locked' | 'unlocked' | 'refund';

  function view(input: {
    chainId: number;
    verseId: bigint;
    stage: Stage;
    genesis: bigint;
    leveraged: bigint;
    /** Borrowed principal; defaults to ten times the interest, null = the endpoint served none. */
    leveragedDebt?: bigint | null;
    preorder: bigint;
    memecoin: string | null;
  }) {
    return {
      chainId: input.chainId,
      verseId: input.verseId,
      name: 'Omnichain Verse',
      symbol: 'OCV',
      description: null,
      stage: input.stage,
      flashGenesis: false,
      uAsset: UUSD,
      memecoin: input.memecoin,
      pol: null,
      yieldVault: null,
      governor: null,
      incentivizer: null,
      endTime: 1800000000n,
      unlockTime: 1800086400n,
      omnichainIds: [11155111n, 84532n, 421614n],
      communities: [],
      registeredAt: 1790000000n,
      raised: {
        genesis: input.genesis,
        leveraged: input.leveraged,
        // `undefined` takes the default; an explicit null must survive as "unknown"
        leveragedDebt:
          input.leveragedDebt === undefined ? input.leveraged * 10n : input.leveragedDebt,
        preorder: input.preorder,
      },
      participantCount: 1,
    };
  }

  function land(views: Array<ReturnType<typeof view>>) {
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) => {
      const found = views.find((entry) => entry.chainId === chainId && entry.verseId === id);
      return Promise.resolve({ status: 'ok' as const, data: found ?? null });
    });
  }

  it('genesis = per-chain (normal + leveraged principal) × 7 / 10 + preorder, then USD price', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    land([
      view({
        chainId: 11155111,
        verseId: 89n,
        stage: 'genesis',
        genesis: 10n * E,
        leveraged: 2n * E,
        preorder: 5n * E,
        memecoin: null,
      }),
      view({
        chainId: 84532,
        verseId: 89n,
        stage: 'genesis',
        genesis: 4n * E,
        leveraged: 0n,
        preorder: 100n * E,
        memecoin: null,
      }),
    ]);
    const verse = await adapter.getVerse('89');
    // Raised size keeps counting the interest the user paid (10 + 2 + 4).
    expect(verse!.omniRaised).toBe(16);
    // The 2 of interest borrows 20 of principal: (10 + 20) × 7 / 10 + 5 = 26;
    // (4 + 0) × 7 / 10 + 100 = 102.8; UUSD at $1. (The interest-based 13.4 is not added.)
    expect(verse!.marketCapUsd).toBeCloseTo(128.8, 10);
  });

  it('a leveraged chain without a known principal contributes nothing — the interest never stands in', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    land([
      // A pre-fix endpoint shape: the interest is served, the principal is not.
      view({
        chainId: 11155111,
        verseId: 90n,
        stage: 'genesis',
        genesis: 10n * E,
        leveraged: 2n * E,
        leveragedDebt: null,
        preorder: 5n * E,
        memecoin: null,
      }),
      // Nothing leveraged: the unknown principal is exactly 0, so this chain still counts.
      view({
        chainId: 84532,
        verseId: 90n,
        stage: 'genesis',
        genesis: 4n * E,
        leveraged: 0n,
        leveragedDebt: null,
        preorder: 100n * E,
        memecoin: null,
      }),
    ]);
    const verse = await adapter.getVerse('90');
    // Raised size still counts the interest; only the unknown chain leaves the cap — the
    // interest-based (10 + 2) × 7 / 10 + 5 = 13.4 is not published in its place.
    expect(verse!.omniRaised).toBe(16);
    expect(verse!.marketCapUsd).toBeCloseTo(102.8, 10);
  });

  it('a verse whose every genesis chain has an unknown principal publishes no cap', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    land([
      view({
        chainId: 11155111,
        verseId: 92n,
        stage: 'genesis',
        genesis: 10n * E,
        leveraged: 2n * E,
        leveragedDebt: null,
        preorder: 5n * E,
        memecoin: null,
      }),
    ]);
    const verse = await adapter.getVerse('92');
    // null (slot hidden), never a fabricated 0 and never the interest-based 13.4.
    expect(verse!.marketCapUsd).toBeNull();
    expect(verse!.omniRaised).toBe(12);
  });

  it('locked/unlocked = Σ per-chain price × per-chain supply × USD price', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const memeA = '0x00000000000000000000000000000000000000a1';
    const memeB = '0x00000000000000000000000000000000000000b2';
    land([
      view({
        chainId: 11155111,
        verseId: 88n,
        stage: 'locked',
        genesis: 0n,
        leveraged: 0n,
        preorder: 0n,
        memecoin: memeA,
      }),
      view({
        chainId: 84532,
        verseId: 88n,
        stage: 'unlocked',
        genesis: 0n,
        leveraged: 0n,
        preorder: 0n,
        memecoin: memeB,
      }),
    ]);
    graphMock.getVersePoolPrices.mockImplementation((chainId: number, ids: bigint[]) => {
      if (!ids.includes(88n)) return Promise.resolve({ status: 'ok' as const, data: new Map() });
      const memecoin = chainId === 11155111 ? memeA : memeB;
      // price = 1 uAsset on 11155111, 4 uAsset on 84532 (token1 per token0 raw)
      const sqrtPriceX96 = chainId === 11155111 ? 2n ** 96n : 2n ** 97n;
      return Promise.resolve({
        status: 'ok' as const,
        data: new Map([['88', { token0: memecoin, token1: UUSD, sqrtPriceX96 }]]),
      });
    });
    rpcMock.getTokenStats.mockImplementation((chainId: number, tokens: string[]) => {
      const meme = chainId === 11155111 ? memeA : memeB;
      const supply = chainId === 11155111 ? 100n * E : 50n * E;
      const data = new Map<string, { decimals: number; totalSupply: bigint }>();
      for (const token of tokens) {
        data.set(token.toLowerCase(), {
          decimals: 18,
          totalSupply: token.toLowerCase() === meme ? supply : E,
        });
      }
      return Promise.resolve({ status: 'ok' as const, data });
    });

    const verse = await adapter.getVerse('88');
    // 1 × 100 + 4 × 50 = 300 uAsset; UUSD reads at $1.
    expect(verse!.marketCapUsd).toBe(300);
    expect(verse!.omniParticipantCount).toBe(2);
  });

  it('a failed sibling chain read is skipped: the cap sums the readable chains', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) => {
      if (String(id) !== '91') return Promise.resolve({ status: 'ok' as const, data: null });
      if (chainId === 421614) {
        return Promise.resolve({
          status: 'unavailable' as const,
          reason: 'rpc-error' as const,
          detail: 'timeout',
        });
      }
      return Promise.resolve({
        status: 'ok' as const,
        data: view({
          chainId,
          verseId: 91n,
          stage: 'genesis',
          genesis: 5n * E,
          leveraged: 0n,
          preorder: 0n,
          memecoin: null,
        }),
      });
    });
    const verse = await adapter.getVerse('91');
    // 421614 failed; the two readable genesis chains stand: raised 5 + 5, cap (5 + 5) × 7/10
    // = 7 at UUSD $1 — a partial sum, never a blanked slot.
    expect(verse!.omniRaised).toBe(10);
    expect(verse!.marketCapUsd).toBe(7);
  });

  it('refund contributes 0, not null (spec §3.4 #1)', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    land([
      view({
        chainId: 11155111,
        verseId: 90n,
        stage: 'refund',
        genesis: 1n * E,
        leveraged: 0n,
        preorder: 0n,
        memecoin: null,
      }),
    ]);
    const verse = await adapter.getVerse('90');
    expect(verse!.marketCapUsd).toBe(0);
  });
});

// Search / degraded ranked lists share `getChainVersePage`; its cards must carry the same
// verse-wide cap and participant total as the detail page (spec v3.5 #2). The old path summed
// per-chain raised without stages and promoted this chain's participant count to the omni slot.
describe('getChainVersePage verse-wide card metrics', () => {
  const E = 10n ** 18n;
  // Read from the deployment table rather than pinned: the raise-asset symbol resolves by
  // exact address, so a redeploy would otherwise null every cap under test.
  const UUSD = baseDeploy.contracts['UAsset.UUSD'];
  const MEME = '0x00000000000000000000000000000000000000a1';
  const VERSE = 88n;

  const ok = <T>(data: T) => ({ status: 'ok' as const, data });

  function chainView(
    chainId: number,
    stage: 'locked' | 'genesis',
    args: {
      genesis: bigint;
      leveraged: bigint;
      preorder: bigint;
      memecoin: string | null;
      participantCount: number;
    },
  ) {
    return {
      chainId,
      verseId: VERSE,
      name: 'Omnichain Verse',
      symbol: 'OCV',
      description: null,
      stage,
      flashGenesis: false,
      uAsset: UUSD,
      memecoin: args.memecoin,
      pol: null,
      yieldVault: null,
      governor: null,
      incentivizer: null,
      endTime: 1800000000n,
      unlockTime: 1800086400n,
      omnichainIds: [11155111n, 84532n, 421614n],
      communities: [],
      registeredAt: 1790000000n,
      raised: {
        genesis: args.genesis,
        leveraged: args.leveraged,
        // the principal borrowed behind the interest (ten times it at a 10% rate)
        leveragedDebt: args.leveraged * 10n,
        preorder: args.preorder,
      },
      participantCount: args.participantCount,
    };
  }

  const lockedA = chainView(11155111, 'locked', {
    genesis: 0n,
    leveraged: 0n,
    preorder: 0n,
    memecoin: MEME,
    participantCount: 3,
  });
  const genesisB = chainView(421614, 'genesis', {
    genesis: 10n * E,
    leveraged: 2n * E,
    preorder: 5n * E,
    memecoin: null,
    participantCount: 4,
  });

  beforeEach(() => {
    for (const key of [
      'ALCHEMY_KEY_ETHEREUM_SEPOLIA',
      'INFURA_KEY_ETHEREUM_SEPOLIA',
      'ALCHEMY_KEY_ARB_SEPOLIA',
      'INFURA_KEY_ARB_SEPOLIA',
      'ALCHEMY_KEY_BASE_SEPOLIA',
      'INFURA_KEY_BASE_SEPOLIA',
    ]) {
      vi.stubEnv(key, 'test');
    }
    graphMock.getVersePage
      .mockReset()
      .mockResolvedValue(ok({ chainId: 11155111, verses: [lockedA], hasMore: false }));
    graphMock.getVerseVolumes.mockReset().mockResolvedValue(ok(new Map()));
    graphMock.getVerseDetail.mockReset().mockImplementation((chainId: number, id: bigint) => {
      if (id !== VERSE) return Promise.resolve(ok(null));
      if (chainId === 11155111) return Promise.resolve(ok(lockedA));
      if (chainId === 421614) return Promise.resolve(ok(genesisB));
      return Promise.resolve(ok(null));
    });
    graphMock.getRaisedSums.mockReset().mockImplementation((chainId: number) => {
      if (chainId !== 421614) {
        return Promise.resolve(
          ok({
            sums: new Map(),
            participants: new Map(),
            stages: new Map(),
            present: new Map(),
          }),
        );
      }
      return Promise.resolve(
        ok({
          sums: new Map([
            [
              '88',
              { genesis: 10n * E, leveraged: 2n * E, leveragedDebt: 20n * E, preorder: 5n * E },
            ],
          ]),
          participants: new Map([['88', 4]]),
          stages: new Map([['88', 'genesis' as const]]),
          present: new Map([['88', null]]),
        }),
      );
    });
    graphMock.getVersePoolPrices
      .mockReset()
      .mockResolvedValue(
        ok(new Map([['88', { token0: MEME, token1: UUSD, sqrtPriceX96: 2n ** 96n }]])),
      );
    rpcMock.getTokenStats.mockReset().mockImplementation((_chainId: number, tokens: string[]) => {
      const data = new Map<string, { decimals: number; totalSupply: bigint }>();
      for (const token of tokens) {
        data.set(token.toLowerCase(), {
          decimals: 18,
          totalSupply: token.toLowerCase() === MEME.toLowerCase() ? 100n * E : E,
        });
      }
      return Promise.resolve(ok(data));
    });
  });

  it('matches the detail cap for a mixed-stage multi-chain verse', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    // A (locked): 1 uAsset/meme × 100 supply = 100; B (genesis): the 2 of interest borrows
    // 20 of principal, so (10 + 20) × 7 / 10 + 5 = 26; C absent.
    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    const row = page.rows[0]!;
    expect(row.marketCapUsd).toBeCloseTo(126, 10);
    // Raised size still counts the interest (10 + 2).
    expect(row.omniRaised).toBe(12);
    // This chain's 3 is never promoted to the cross-chain total: 3 + 4 = 7.
    expect(row.participantCount).toBe(3);
    expect(row.omniParticipantCount).toBe(7);

    const detail = await adapter.getVerse('88', 11155111);
    expect(detail!.marketCapUsd).toBe(row.marketCapUsd);
    expect(detail!.omniParticipantCount).toBe(row.omniParticipantCount);
  });

  it('a landed sibling with an unknown participant count contributes 0 — the slot never blanks', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getRaisedSums.mockReset().mockImplementation((chainId: number) => {
      if (chainId === 421614) {
        // Landed (present has the id) but its count is unknown — contributes 0, never voids.
        return Promise.resolve(
          ok({
            sums: new Map([
              [
                '88',
                { genesis: 10n * E, leveraged: 2n * E, leveragedDebt: 20n * E, preorder: 5n * E },
              ],
            ]),
            participants: new Map(),
            stages: new Map([['88', 'genesis' as const]]),
            present: new Map([['88', null]]),
          }),
        );
      }
      return Promise.resolve(
        ok({
          sums: new Map(),
          participants: new Map(),
          stages: new Map(),
          present: new Map(),
        }),
      );
    });
    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    const row = page.rows[0]!;
    // Own chain's 3 stands (the sibling's unknown count is skipped, not voided); the raised
    // total only needs sums, so it keeps the full sibling sum.
    expect(row.omniParticipantCount).toBe(3);
    expect(row.omniRaised).toBe(12);
  });

  it('a landed sibling with an unknown stage is skipped: the cap keeps the readable chains', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getRaisedSums.mockReset().mockImplementation((chainId: number) => {
      if (chainId === 421614) {
        // Landed but its stage is unknown — its contribution cannot be computed, so the
        // cap falls back to the readable chains instead of blanking.
        return Promise.resolve(
          ok({
            sums: new Map([
              [
                '88',
                { genesis: 10n * E, leveraged: 2n * E, leveragedDebt: 20n * E, preorder: 5n * E },
              ],
            ]),
            participants: new Map([['88', 4]]),
            stages: new Map(),
            present: new Map([['88', null]]),
          }),
        );
      }
      return Promise.resolve(
        ok({
          sums: new Map(),
          participants: new Map(),
          stages: new Map(),
          present: new Map(),
        }),
      );
    });
    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    // Own locked chain alone: 1 uAsset/meme × 100 supply = 100 at UUSD $1.
    expect(page.rows[0]!.marketCapUsd).toBe(100);
  });

  it('batches market reads once per chain and issues none on a cache hit', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const MEMECOIN = '0x00000000000000000000000000000000000000c1';
    const rows = Array.from({ length: 24 }, (_, index) => ({
      ...chainView(11155111, 'locked', {
        genesis: 0n,
        leveraged: 0n,
        preorder: 0n,
        memecoin: MEMECOIN,
        participantCount: 1,
      }),
      verseId: 200n + BigInt(index),
    }));
    const ids = rows.map((view) => String(view.verseId));
    graphMock.getVerseList.mockReset().mockResolvedValue(ok(rows));
    graphMock.getRaisedSums.mockReset().mockImplementation(() =>
      Promise.resolve(
        ok({
          sums: new Map(ids.map((id) => [id, { genesis: 0n, leveraged: 0n, preorder: 0n }])),
          participants: new Map(ids.map((id) => [id, 2])),
          stages: new Map(ids.map((id) => [id, 'locked' as const])),
          present: new Map(ids.map((id) => [id, MEMECOIN])),
        }),
      ),
    );
    graphMock.getVersePoolPrices
      .mockReset()
      .mockImplementation((_chainId: number, ids: bigint[]) =>
        Promise.resolve(
          ok(
            new Map(
              ids.map((id) => [
                String(id),
                { token0: MEMECOIN, token1: UUSD, sqrtPriceX96: 2n ** 96n },
              ]),
            ),
          ),
        ),
      );
    rpcMock.getTokenStats.mockReset().mockImplementation((_chainId: number, tokens: string[]) => {
      const data = new Map<string, { decimals: number; totalSupply: bigint }>();
      for (const token of tokens) {
        data.set(token.toLowerCase(), {
          decimals: 18,
          totalSupply: token.toLowerCase() === MEMECOIN.toLowerCase() ? 100n * E : E,
        });
      }
      return Promise.resolve(ok(data));
    });

    // Derived sort so the page uses the derived-list cache; this filter key is unique here.
    const params = { stage: 'locked' as const };
    const first = await adapter.getChainVersePage(11155111, params, 24, 0, 'size', 'desc');
    expect(first.rows).toHaveLength(24);
    // Three deployed chains × 100 uAsset each; UUSD reads at $1.
    expect(first.rows[0]!.marketCapUsd).toBe(300);
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(3);
    expect(rpcMock.getTokenStats).toHaveBeenCalledTimes(3);

    const second = await adapter.getChainVersePage(11155111, params, 24, 0, 'size', 'desc');
    expect(second.rows).toHaveLength(24);
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(3);
    expect(rpcMock.getTokenStats).toHaveBeenCalledTimes(3);
  });

  it('a failed sibling read collapses the totals to the readable chains, never to null', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getRaisedSums.mockReset().mockImplementation((chainId: number) =>
      chainId === 421614
        ? Promise.resolve({
            status: 'unavailable' as const,
            reason: 'rpc-error' as const,
            detail: 'timeout',
          })
        : Promise.resolve(
            ok({
              sums: new Map(),
              participants: new Map(),
              stages: new Map(),
              present: new Map(),
            }),
          ),
    );
    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    const row = page.rows[0]!;
    expect(row.participantCount).toBe(3);
    // 421614 (the genesis sibling with the raise) is unread: the totals fall back to the
    // readable chains — own locked row raises 0 with 3 participants — instead of blanking.
    expect(row.omniParticipantCount).toBe(3);
    expect(row.omniRaised).toBe(0);
    // The cap is the readable chains' sum too: own locked chain alone = 1 × 100 = 100.
    expect(row.marketCapUsd).toBe(100);
  });

  it('uses the same hour-aligned 24h window as the DB rank path', async () => {
    const nowMs = Date.UTC(2026, 10, 3, 12, 34, 56);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(nowMs);
      const adapter = await import('../../../lib/data/onchain-source');
      await adapter.getChainVersePage(11155111, { query: 'volume-window-probe' }, 10, 0);

      const since = graphMock.getVerseVolumes.mock.calls.at(-1)![2];
      const nowSec = Math.floor(nowMs / 1000);
      expect(since).toBe(Math.floor(nowSec / 3600) * 3600 - 24 * 60 * 60);
      expect(since! % 3600).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sums 24h volume over the verse landed chains (db rank-table parity)', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    // The rank table's volume_uasset_24h is the all-chain sum; the live card must read every
    // landed chain, not just the viewed one.
    graphMock.getRaisedSums.mockReset().mockImplementation((chainId: number) =>
      Promise.resolve(
        ok(
          chainId === 421614
            ? {
                sums: new Map([
                  ['88', { genesis: 0n, leveraged: 0n, leveragedDebt: 0n, preorder: 0n }],
                ]),
                participants: new Map([['88', 1]]),
                stages: new Map([['88', 'locked' as const]]),
                present: new Map([['88', MEME]]),
              }
            : { sums: new Map(), participants: new Map(), stages: new Map(), present: new Map() },
        ),
      ),
    );
    graphMock.getVerseVolumes
      .mockReset()
      .mockImplementation((chainId: number) =>
        Promise.resolve(ok(new Map([['88', chainId === 11155111 ? 100n * E : 250n * E]]))),
      );

    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    // 100 + 250 uAsset at the UUSD $1 sample — same number the db card reads from verse_totals.
    expect(page.rows[0]!.volume24h).toBeCloseTo(350, 10);
    expect(graphMock.getVerseVolumes).toHaveBeenCalledWith(11155111, [88n], expect.any(Number));
    expect(graphMock.getVerseVolumes).toHaveBeenCalledWith(421614, [88n], expect.any(Number));
  });

  it('keeps the readable chains volume when a sibling volume read fails (partial sum)', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getRaisedSums.mockReset().mockImplementation((chainId: number) =>
      Promise.resolve(
        ok(
          chainId === 421614
            ? {
                sums: new Map([
                  ['88', { genesis: 0n, leveraged: 0n, leveragedDebt: 0n, preorder: 0n }],
                ]),
                participants: new Map([['88', 1]]),
                stages: new Map([['88', 'locked' as const]]),
                present: new Map([['88', MEME]]),
              }
            : { sums: new Map(), participants: new Map(), stages: new Map(), present: new Map() },
        ),
      ),
    );
    graphMock.getVerseVolumes.mockReset().mockImplementation((chainId: number) =>
      chainId === 11155111
        ? Promise.resolve(ok(new Map([['88', 100n * E]])))
        : Promise.resolve({
            status: 'unavailable' as const,
            reason: 'rpc-error' as const,
            detail: 'timeout',
          }),
    );

    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    // A failed sibling is skipped, never blanking the slot (same rule as the other omni sums).
    expect(page.rows[0]!.volume24h).toBeCloseTo(100, 10);
  });

  it('falls back to the readable sibling when the viewed chains volume read fails', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getRaisedSums.mockReset().mockImplementation((chainId: number) =>
      Promise.resolve(
        ok(
          chainId === 421614
            ? {
                sums: new Map([
                  ['88', { genesis: 0n, leveraged: 0n, leveragedDebt: 0n, preorder: 0n }],
                ]),
                participants: new Map([['88', 1]]),
                stages: new Map([['88', 'locked' as const]]),
                present: new Map([['88', MEME]]),
              }
            : { sums: new Map(), participants: new Map(), stages: new Map(), present: new Map() },
        ),
      ),
    );
    graphMock.getVerseVolumes.mockReset().mockImplementation((chainId: number) =>
      chainId === 11155111
        ? Promise.resolve({
            status: 'unavailable' as const,
            reason: 'rpc-error' as const,
            detail: 'timeout',
          })
        : Promise.resolve(ok(new Map([['88', 250n * E]]))),
    );

    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    // The unread viewed chain contributes nothing; the slot keeps the sibling's readable value.
    expect(page.rows[0]!.volume24h).toBeCloseTo(250, 10);
  });

  it('leaves the volume slot null when no landed chain read answers', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getRaisedSums.mockReset().mockImplementation((chainId: number) =>
      Promise.resolve(
        ok(
          chainId === 421614
            ? {
                sums: new Map([
                  ['88', { genesis: 0n, leveraged: 0n, leveragedDebt: 0n, preorder: 0n }],
                ]),
                participants: new Map([['88', 1]]),
                stages: new Map([['88', 'locked' as const]]),
                present: new Map([['88', MEME]]),
              }
            : { sums: new Map(), participants: new Map(), stages: new Map(), present: new Map() },
        ),
      ),
    );
    graphMock.getVerseVolumes.mockReset().mockResolvedValue({
      status: 'unavailable' as const,
      reason: 'rpc-error' as const,
      detail: 'timeout',
    });

    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    // Not a fabricated zero: an unread window renders the unavailable slot.
    expect(page.rows[0]!.volume24h).toBeNull();
  });

  it('reports a real zero for a verse with no buckets, querying only deployed chains', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    // The default sidecar holds the verse on 421614 in genesis only: no main pool, no volume
    // read — a genesis copy can never have traded. The readable chain answered with no buckets,
    // which spec §7 defines as a real 0 (the card renders $0.00 and the value can be ranked).
    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);

    expect(page.rows[0]!.volume24h).toBe(0);
    expect(graphMock.getVerseVolumes).toHaveBeenCalledTimes(1);
    expect(graphMock.getVerseVolumes).toHaveBeenCalledWith(11155111, [88n], expect.any(Number));
  });

  it('keeps the slot null when a sibling sidecar is unreadable, even with no buckets', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getRaisedSums.mockReset().mockImplementation((chainId: number) =>
      chainId === 421614
        ? Promise.resolve({
            status: 'unavailable' as const,
            reason: 'rpc-error' as const,
            detail: 'timeout',
          })
        : Promise.resolve(
            ok({
              sums: new Map(),
              participants: new Map(),
              stages: new Map(),
              present: new Map(),
            }),
          ),
    );
    // Both volume reads answer with no buckets; the unread sibling may still be landed with
    // volume, so the window is not known to be complete — null, never a fabricated zero.
    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    expect(page.rows[0]!.volume24h).toBeNull();
  });

  it('values a spoke page card from the governance-chain governor (live treasury scope)', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const GOVERNOR = '0x00000000000000000000000000000000000000b2';
    // The viewed chain is a spoke: its own Verse row carries no governor (registration zero).
    const spokeView = chainView(421614, 'locked', {
      genesis: 0n,
      leveraged: 0n,
      preorder: 0n,
      memecoin: MEME,
      participantCount: 3,
    });
    graphMock.getVersePage
      .mockReset()
      .mockResolvedValue(ok({ chainId: 421614, verses: [spokeView], hasMore: false }));
    graphMock.getRaisedSums.mockReset().mockImplementation((sibling: number) => {
      if (sibling === 11155111) {
        return Promise.resolve(
          ok({
            sums: new Map(),
            participants: new Map(),
            stages: new Map([['88', 'locked' as const]]),
            present: new Map([['88', MEME]]),
            governors: new Map([['88', GOVERNOR]]),
            uAssets: new Map([['88', UUSD]]),
          }),
        );
      }
      return Promise.resolve(
        ok({
          sums: new Map(),
          participants: new Map(),
          stages: new Map(),
          present: new Map(),
        }),
      );
    });
    rpcMock.getBalancesOf
      .mockReset()
      .mockImplementation((targetChain: number, token: string, owners: string[]) =>
        targetChain === 11155111 && token.toLowerCase() === UUSD.toLowerCase()
          ? Promise.resolve(ok(new Map(owners.map((owner) => [owner, 5n * E]))))
          : Promise.resolve(ok(new Map())),
      );

    const page = await adapter.getChainVersePage(421614, {}, 10, 0);
    const row = page.rows[0]!;
    // The spoke's own row has no governor; the value comes from the governance chain's governor:
    // 5 uAsset at the UUSD $1 sample.
    expect(row.treasuryFundUsd).toBeCloseTo(5, 10);
  });

  it('reads the governor from the page view when the page chain is the governance chain', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const GOVERNOR = '0x00000000000000000000000000000000000000b3';
    const govView = {
      ...chainView(11155111, 'locked', {
        genesis: 0n,
        leveraged: 0n,
        preorder: 0n,
        memecoin: MEME,
        participantCount: 3,
      }),
      governor: GOVERNOR,
    };
    graphMock.getVersePage
      .mockReset()
      .mockResolvedValue(ok({ chainId: 11155111, verses: [govView], hasMore: false }));
    rpcMock.getBalancesOf
      .mockReset()
      .mockImplementation((targetChain: number, token: string, owners: string[]) =>
        targetChain === 11155111 && token.toLowerCase() === UUSD.toLowerCase()
          ? Promise.resolve(ok(new Map(owners.map((owner) => [owner, 5n * E]))))
          : Promise.resolve(ok(new Map())),
      );

    const page = await adapter.getChainVersePage(11155111, {}, 10, 0);
    expect(page.rows[0]!.treasuryFundUsd).toBeCloseTo(5, 10);
  });

  it('leaves the spoke treasury null when the governance-chain sidecar is unreadable', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const spokeView = chainView(421614, 'locked', {
      genesis: 0n,
      leveraged: 0n,
      preorder: 0n,
      memecoin: MEME,
      participantCount: 3,
    });
    graphMock.getVersePage
      .mockReset()
      .mockResolvedValue(ok({ chainId: 421614, verses: [spokeView], hasMore: false }));
    graphMock.getRaisedSums.mockReset().mockResolvedValue({
      status: 'unavailable' as const,
      reason: 'rpc-error' as const,
      detail: 'test',
    });

    const page = await adapter.getChainVersePage(421614, {}, 10, 0);
    expect(page.rows[0]!.treasuryFundUsd).toBeNull();
  });
});

// One render asks for the page chain once; the governance-scoped getters then read contracts
// on the governance chain they find on the loaded verse instead of loading a second verse.
describe('governance-scoped getters on a non-governance view chain', () => {
  const VAULT = '0x00000000000000000000000000000000000000d1';

  function view(chainId: number) {
    return {
      chainId,
      verseId: 99n,
      name: 'Split Chain Verse',
      symbol: 'SCV',
      description: null,
      stage: 'locked' as const,
      flashGenesis: false,
      uAsset: '0x0000000000000000000000000000000000000uasset',
      memecoin: null,
      pol: null,
      yieldVault: VAULT,
      governor: null,
      incentivizer: null,
      endTime: 1800000000n,
      unlockTime: 1800086400n,
      omnichainIds: [11155111n, 84532n],
      communities: [],
      registeredAt: 1790000000n,
      raised: { genesis: 0n, leveraged: 0n, preorder: 0n },
      participantCount: 1,
    };
  }

  it('loads the verse on the page chain once and reads staking on the governance chain', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseDetail.mockReset().mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve({
        status: 'ok' as const,
        data: id === 99n && (chainId === 11155111 || chainId === 84532) ? view(chainId) : null,
      }),
    );
    // The vault read returns unavailable (global default), so the getter stops after the read
    // attempt; the assertion is only about which chain it targeted.
    expect(await adapter.getStaking('99', 84532)).toBeNull();
    const [askedChain, askedVault] = rpcMock.getVaultState.mock.calls[0]!;
    expect(askedChain).toBe(11155111);
    expect(askedVault).toBe(VAULT);
    // The page-chain view (84532) was never used as the vault read target.
    expect(rpcMock.getVaultState.mock.calls.some(([chainId]) => chainId === 84532)).toBe(false);
  });
});

describe('getChainVersePage live pagination performance and cap fallback', () => {
  const E = 10n ** 18n;
  const UUSD = baseDeploy.contracts['UAsset.UUSD'];
  const ok = (data: unknown) => ({ status: 'ok' as const, data });

  function summary(verseId: bigint, participants: number, registeredAt = 1790000000n) {
    return {
      chainId: 11155111,
      verseId,
      name: `Verse ${verseId}`,
      symbol: `V${verseId}`,
      stage: 'genesis' as const,
      flashGenesis: false,
      uAsset: '0x0000000000000000000000000000000000000uasset',
      memecoin: null,
      pol: null,
      yieldVault: null,
      governor: null,
      incentivizer: null,
      endTime: 1800000000n,
      unlockTime: 1800086400n,
      omnichainIds: [11155111n, 421614n],
      communities: [],
      registeredAt,
      raised: { genesis: 1n * E, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
      participantCount: participants,
    };
  }

  beforeEach(async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    adapter.clearDiscoveryListCache();
    graphMock.getVersePage.mockReset();
    graphMock.getVerseList.mockReset();
    graphMock.getRaisedSums.mockReset();
  });

  it('hits the entrance cache on page 2+ without re-running getVerseList', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const list = Array.from({ length: 6 }, (_, index) => summary(BigInt(index + 1), index + 1));
    graphMock.getVerseList.mockResolvedValue(ok(list));
    graphMock.getRaisedSums.mockResolvedValue(
      ok({ sums: new Map(), participants: new Map(), stages: new Map(), present: new Map() }),
    );

    const page1 = await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis' },
      2,
      0,
      'size',
      'desc',
    );
    const page2 = await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis' },
      2,
      2,
      'size',
      'desc',
    );

    expect(page1.rows).toHaveLength(2);
    expect(page2.rows).toHaveLength(2);
    expect(graphMock.getVerseList).toHaveBeenCalledTimes(1);
  });

  it('sorts participants by all-chain omniParticipantCount', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseList.mockResolvedValue(ok([summary(1n, 2), summary(2n, 5)]));
    graphMock.getRaisedSums.mockImplementation((chainId: number) =>
      Promise.resolve(
        chainId === 421614
          ? ok({
              sums: new Map(),
              participants: new Map([['1', 10]]),
              present: new Set(['1']),
            })
          : ok({ sums: new Map(), participants: new Map(), present: new Set() }),
      ),
    );

    const page = await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis' },
      24,
      0,
      'participants',
      'desc',
    );
    // Verse 1 has 2 local + 10 sibling = 12 omni participants > Verse 2's 5.
    expect(page.rows.map((row) => row.id)).toEqual(['1', '2']);
    expect(page.rows[0]!.omniParticipantCount).toBe(12);
  });

  it('falls back to subgraph-native createtime when a ranked derived sort hits the 1000-row cap', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const saturated = Array.from({ length: 1000 }, (_, index) => summary(BigInt(index + 1), 1));
    graphMock.getVerseList.mockResolvedValue(ok(saturated));
    graphMock.getVersePage.mockResolvedValue(
      ok({ chainId: 11155111, verses: [summary(999n, 1)], hasMore: true }),
    );
    graphMock.getRaisedSums.mockResolvedValue(
      ok({ sums: new Map(), participants: new Map(), present: new Set() }),
    );

    const page = await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis' },
      24,
      0,
      'size',
      'desc',
      { fallbackOnDerivedCap: true },
    );

    expect(page.derivedFallbackToDefault).toBe(true);
    expect(page.derivedSortsDisabled).toBe(true);
    expect(page.hasMore).toBe(true);
    expect(graphMock.getVersePage).toHaveBeenCalledWith(11155111, { stage: 'genesis' }, 24, 0, {
      field: 'registeredAtTimestamp',
      direction: 'desc',
    });
  });

  it('isolates volume and treasury Phase-1 reads and deduplicates concurrent derived loads', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const views = Array.from({ length: 48 }, (_, index) => ({
      ...summary(BigInt(index + 1), index + 1),
      stage: 'locked' as const,
      memecoin: `0x${String(index + 1).padStart(40, 'a')}`,
      governor: `0x${String(index + 1).padStart(40, 'b')}`,
      omnichainIds: [11155111n],
    }));

    const setupMocks = () => {
      graphMock.getVerseList.mockReset();
      graphMock.getRaisedSums.mockReset();
      graphMock.getVerseVolumes.mockReset();
      graphMock.getVersePoolPrices.mockReset();
      rpcMock.getTokenStats.mockReset();
      rpcMock.getBalancesOf.mockReset();

      graphMock.getVerseList.mockResolvedValue(ok(views));
      graphMock.getRaisedSums.mockResolvedValue(
        ok({
          sums: new Map(),
          participants: new Map(),
          stages: new Map(),
          present: new Set(),
          governors: new Map(),
          uAssets: new Map(),
        }),
      );
      graphMock.getVerseVolumes.mockResolvedValue(
        ok(new Map(views.map((v, i) => [String(v.verseId), BigInt((i + 1) * 1000) * E]))),
      );
      graphMock.getVersePoolPrices.mockResolvedValue(ok(new Map()));
      rpcMock.getTokenStats.mockResolvedValue(ok(new Map()));
      rpcMock.getBalancesOf.mockResolvedValue(
        ok(new Map(views.map((v, i) => [v.governor.toLowerCase(), BigInt((i + 1) * 500) * E]))),
      );
    };

    setupMocks();
    const [volA, volB] = await Promise.all([
      adapter.getChainVersePage(11155111, { stage: 'locked' }, 24, 0, 'volume', 'desc', {
        fallbackOnDerivedCap: true,
      }),
      adapter.getChainVersePage(11155111, { stage: 'locked' }, 24, 0, 'volume', 'desc', {
        fallbackOnDerivedCap: true,
      }),
    ]);
    expect(volA.rows).toHaveLength(24);
    expect(volB.rows).toHaveLength(24);
    expect(graphMock.getVerseList).toHaveBeenCalledTimes(1);
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(1);
    expect((graphMock.getVersePoolPrices.mock.calls[0]?.[1] as bigint[]).length).toBe(24);
    expect(rpcMock.getBalancesOf).toHaveBeenCalledTimes(1);
    expect((rpcMock.getBalancesOf.mock.calls[0]?.[2] as string[]).length).toBe(24);

    adapter.clearDiscoveryListCache();
    setupMocks();
    const treas = await adapter.getChainVersePage(
      11155111,
      { stage: 'locked' },
      24,
      0,
      'treasury',
      'desc',
      { fallbackOnDerivedCap: true },
    );
    expect(treas.rows).toHaveLength(24);
    expect(graphMock.getVerseVolumes).toHaveBeenCalledTimes(1);
    expect((graphMock.getVerseVolumes.mock.calls[0]?.[1] as bigint[]).length).toBe(24);
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(1);
    expect((graphMock.getVersePoolPrices.mock.calls[0]?.[1] as bigint[]).length).toBe(24);
  });

  it('bounds 500-row derived pagination calls and serves page 2 from entrance cache', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const views = Array.from({ length: 500 }, (_, index) => ({
      ...summary(BigInt(index + 1), index + 1),
      raised: { genesis: BigInt(index + 1) * E, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
    }));
    graphMock.getVerseList.mockResolvedValue(ok(views));
    graphMock.getRaisedSums.mockResolvedValue(
      ok({
        sums: new Map(),
        participants: new Map(),
        stages: new Map(),
        present: new Set(),
        governors: new Map(),
        uAssets: new Map(),
      }),
    );

    const p1 = await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis' },
      24,
      0,
      'size',
      'desc',
      { fallbackOnDerivedCap: true },
    );
    const p2 = await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis' },
      24,
      24,
      'size',
      'desc',
      { fallbackOnDerivedCap: true },
    );

    expect(p1.rows).toHaveLength(24);
    expect(p1.rows[0]?.id).toBe('500');
    expect(p2.rows).toHaveLength(24);
    expect(p2.rows[0]?.id).toBe('476');
    expect(graphMock.getVerseList).toHaveBeenCalledTimes(1);
    expect(graphMock.getVersePoolPrices).toHaveBeenCalledTimes(0);
  });

  it('skips caching incomplete Phase-1 volume sort and recovers accurate order on next request', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const views = [
      {
        ...summary(1n, 1),
        stage: 'locked' as const,
        uAsset: UUSD,
        memecoin: '0x0000000000000000000000000000000000000011',
      },
      {
        ...summary(2n, 2),
        stage: 'locked' as const,
        uAsset: UUSD,
        memecoin: '0x0000000000000000000000000000000000000022',
      },
    ];
    graphMock.getVerseList.mockResolvedValue(ok(views));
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
    graphMock.getVersePoolPrices.mockResolvedValue(ok(new Map()));
    rpcMock.getTokenStats.mockResolvedValue(ok(new Map()));
    rpcMock.getBalancesOf.mockResolvedValue(ok(new Map()));
    graphMock.getVerseVolumes
      .mockResolvedValueOnce({ status: 'unavailable', reason: 'rpc-error', detail: 'transient' })
      .mockResolvedValueOnce(
        ok(
          new Map([
            ['1', 5n * E],
            ['2', 2n * E],
          ]),
        ),
      );

    const first = await adapter.getChainVersePage(
      11155111,
      { stage: 'locked' },
      24,
      0,
      'volume',
      'desc',
      { fallbackOnDerivedCap: true },
    );
    expect(first.rows).toHaveLength(2);
    expect(first.rows.every((row) => row.volume24h == null)).toBe(true);
    expect(graphMock.getVerseVolumes).toHaveBeenCalledTimes(1);

    const second = await adapter.getChainVersePage(
      11155111,
      { stage: 'locked' },
      24,
      0,
      'volume',
      'desc',
      { fallbackOnDerivedCap: true },
    );
    expect(graphMock.getVerseList).toHaveBeenCalledTimes(2);
    expect(graphMock.getVerseVolumes).toHaveBeenCalledTimes(2);
    expect(second.rows.map((row) => row.id)).toEqual(['1', '2']);
  });

  it('treats partial multicallSettled token stats as incomplete so marketcap sort is not pinned', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const tokenA = '0x00000000000000000000000000000000000000a1';
    const tokenB = '0x00000000000000000000000000000000000000b2';
    const uAsset = UUSD.toLowerCase();
    const views = [
      { ...summary(1n, 1), stage: 'locked' as const, memecoin: tokenA, uAsset: UUSD },
      { ...summary(2n, 2), stage: 'locked' as const, memecoin: tokenB, uAsset: UUSD },
    ];
    graphMock.getVerseList.mockResolvedValue(ok(views));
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
    graphMock.getVersePoolPrices.mockResolvedValue(ok(new Map()));
    graphMock.getVerseVolumes.mockResolvedValue(ok(new Map()));
    rpcMock.getBalancesOf.mockResolvedValue(ok(new Map()));
    rpcMock.getTokenStats.mockResolvedValueOnce(
      ok(
        new Map([
          [tokenA, { decimals: 18, totalSupply: 1000n * E }],
          [uAsset, { decimals: 18, totalSupply: 1000n * E }],
        ]),
      ),
    );
    rpcMock.getTokenStats.mockResolvedValue(
      ok(
        new Map([
          [tokenA, { decimals: 18, totalSupply: 1000n * E }],
          [tokenB, { decimals: 18, totalSupply: 2000n * E }],
          [uAsset, { decimals: 18, totalSupply: 1000n * E }],
        ]),
      ),
    );

    await adapter.getChainVersePage(11155111, { stage: 'locked' }, 24, 0, 'marketcap', 'desc', {
      fallbackOnDerivedCap: true,
    });
    await adapter.getChainVersePage(11155111, { stage: 'locked' }, 24, 0, 'marketcap', 'desc', {
      fallbackOnDerivedCap: true,
    });

    expect(graphMock.getVerseList).toHaveBeenCalledTimes(2);
  });

  it('canonicalizes filter cache keys across key order and trimmed query', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const views = [summary(1n, 1)];
    graphMock.getVerseList.mockResolvedValue(ok(views));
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

    await adapter.getChainVersePage(
      11155111,
      { stage: 'genesis', fastGenesis: true },
      24,
      0,
      'size',
      'desc',
      { fallbackOnDerivedCap: true },
    );
    await adapter.getChainVersePage(
      11155111,
      { fastGenesis: true, stage: 'genesis' },
      24,
      0,
      'size',
      'desc',
      { fallbackOnDerivedCap: true },
    );

    expect(graphMock.getVerseList).toHaveBeenCalledTimes(1);
  });

  it('retains readable sibling sidecars during Phase-2 enrichment when another sibling fails', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    const localMemecoin = '0x00000000000000000000000000000000000000c1';
    const siblingMemecoin = '0x00000000000000000000000000000000000000c2';
    const siblingGovernor = '0x00000000000000000000000000000000000000a1';
    const views = [
      {
        ...summary(1n, 2),
        stage: 'locked' as const,
        uAsset: UUSD,
        memecoin: localMemecoin,
        omnichainIds: [421614n, 11155111n, 84532n],
      },
    ];
    graphMock.getVerseList.mockResolvedValue(ok(views));
    graphMock.getRaisedSums.mockImplementation(async (chainId: number) => {
      if (chainId === 421614) {
        return ok({
          sums: new Map([
            ['1', { genesis: 1n * E, leveraged: 0n, leveragedDebt: 0n, preorder: 0n }],
          ]),
          participants: new Map([['1', 3]]),
          stages: new Map([['1', 'locked' as const]]),
          present: new Map([['1', siblingMemecoin]]),
          governors: new Map([['1', siblingGovernor]]),
          uAssets: new Map([['1', UUSD]]),
        });
      }
      return { status: 'unavailable' as const, reason: 'rpc-error' as const, detail: 'down' };
    });
    graphMock.getVersePoolPrices.mockImplementation(async (chainId: number) => {
      if (chainId === 421614) {
        const sqrtPrice1 = 1n << 96n;
        return ok(
          new Map([
            [
              '1',
              {
                token0: siblingMemecoin.toLowerCase(),
                token1: UUSD.toLowerCase(),
                sqrtPriceX96: sqrtPrice1,
              },
            ],
          ]),
        );
      }
      return ok(new Map());
    });
    rpcMock.getTokenStats.mockImplementation(async (chainId: number) => {
      if (chainId === 421614) {
        return ok(
          new Map([
            [siblingMemecoin.toLowerCase(), { decimals: 18, totalSupply: 100n * E }],
            [UUSD.toLowerCase(), { decimals: 18, totalSupply: 1000n * E }],
          ]),
        );
      }
      return ok(new Map());
    });
    graphMock.getVerseVolumes.mockResolvedValue(ok(new Map()));
    rpcMock.getBalancesOf.mockImplementation(async (chainId: number) => {
      if (chainId === 421614) {
        return ok(new Map([[siblingGovernor.toLowerCase(), 50n * E]]));
      }
      return ok(new Map());
    });

    const page = await adapter.getChainVersePage(
      11155111,
      { stage: 'locked' },
      24,
      0,
      'participants',
      'desc',
      { fallbackOnDerivedCap: true },
    );

    expect(page.rows).toHaveLength(1);
    const row = page.rows[0]!;
    expect(row.marketCapUsd).toBeCloseTo(100, 6);
    expect(row.treasuryFundUsd).toBeCloseTo(50, 6);
    expect(row.volume24h).toBeNull();

    await adapter.getChainVersePage(11155111, { stage: 'locked' }, 24, 0, 'participants', 'desc', {
      fallbackOnDerivedCap: true,
    });
    expect(graphMock.getVerseList).toHaveBeenCalledTimes(2);
  });
});
