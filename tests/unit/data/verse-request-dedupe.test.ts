// Per-render dedupe of the verse source reads. React's `cache` keys on the raw argument list,
// so one detail-page render reached `loadVerse` three times for the same verse — generateMetadata
// calls getVerse(id), the page body getVerse(id, <view chain>), the trade desk
// getVerse(id, verse.chainId) — and every run repeated the token-stats multicall, the one read
// under loadVerse with no process-level dedupe. The reads are memoized on what they depend on:
// a verse copy on (chain, verse id), the token stats on (chain, tokens).
// vitest resolves the client React build, whose `cache` is a plain call, so this suite loads the
// react-server build's real `cache` and hands it a per-render scope the way the Next server
// runtime does (one cache root per render).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Loaded by absolute path: the react package's `exports` map does not expose its build files.
vi.mock('react', async () => {
  const { createRequire } = await import('node:module');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const file = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    '..',
    'node_modules',
    'react',
    'cjs',
    'react.react-server.development.js',
  );
  return { ...createRequire(import.meta.url)(file) };
});

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const deployment = JSON.parse(readFileSync(join(repo, 'deployments/11155111.json'), 'utf8')) as {
  contracts: Record<string, `0x${string}`>;
};

// Chain resolution fails closed without RPC env placeholders — provision before the import.
process.env.ALCHEMY_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
process.env.INFURA_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
process.env.SUBGRAPH_ENDPOINT_ETHEREUM_SEPOLIA ??= 'http://subgraph.test';

const E = 10n ** 18n;
const ok = <T>(data: T) => ({ status: 'ok' as const, data });
const HUB = 11155111;
const SPOKE = 421614;
const VERSE = 123n;

const MEMECOIN = getAddress('0x0a0aa00000000000000000000000000000000001');
const POL = getAddress('0x0a0aa00000000000000000000000000000000002');
const VAULT = getAddress('0x0a0aa00000000000000000000000000000000005');
const GOVERNOR = getAddress('0x0a0aa00000000000000000000000000000000006');
const INCENTIVIZER = getAddress('0x0a0aa00000000000000000000000000000000007');
const UUSD = deployment.contracts['UAsset.UUSD']!;

// A settled verse landed on two chains: the market-cap read (pool prices + token stats) runs.
function view(chainId: number) {
  return {
    chainId,
    verseId: VERSE,
    name: 'Osmosis Kitty',
    symbol: 'OSMK',
    stage: 'unlocked' as const,
    flashGenesis: false,
    uAsset: UUSD,
    memecoin: MEMECOIN,
    pol: POL,
    yieldVault: VAULT,
    governor: GOVERNOR,
    incentivizer: INCENTIVIZER,
    endTime: 1800000000n,
    unlockTime: 1800000000n,
    omnichainIds: [BigInt(HUB)],
    communities: [],
    registeredAt: 1790000000n,
    raised: { genesis: 0n, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
    participantCount: 0,
  };
}

const graphMock = vi.hoisted(() => ({
  getVerseDetail: vi.fn<(chainId: number, id: bigint) => Promise<unknown>>(),
  getVersePoolPrices: vi.fn<() => Promise<unknown>>(),
}));
vi.mock('@/lib/data/graph/graph-repository', () => ({
  getGraphRepository: () => graphMock,
}));

const rpcMock = vi.hoisted(() => ({
  getVerseStage: vi.fn<() => Promise<unknown>>(),
  getVerseFinancials: vi.fn<() => Promise<unknown>>(),
  getVerseRuntime: vi.fn<() => Promise<unknown>>(),
  getTokenStats: vi.fn<(chainId: number, tokens: readonly string[]) => Promise<unknown>>(),
}));
vi.mock('@/lib/data/repository', () => ({
  getOnchainRepository: () => rpcMock,
}));

// Config reads (stage, financials) ride the persisted SWR cache: keep them off the disk.
vi.mock('@/lib/data/persisted-swr', () => ({
  readSeed: () => null,
  writeSeed: () => undefined,
  deleteSeed: () => undefined,
  deleteSeedsMatching: () => undefined,
}));

type RenderDispatcher = {
  getCacheForType: (create: () => unknown) => unknown;
  cacheSignal: () => null;
};
type ServerReact = {
  __SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { A: RenderDispatcher | null };
};
const serverReact = createRequire(import.meta.url)(
  join(repo, 'node_modules', 'react', 'cjs', 'react.react-server.development.js'),
) as ServerReact;
const dispatcher = () =>
  serverReact.__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

/** One render: a fresh cache root per cached reader, as the Next server runtime scopes it. */
function beginRender(): void {
  const roots = new Map<() => unknown, unknown>();
  dispatcher().A = {
    getCacheForType: (create) => {
      let root = roots.get(create);
      if (root === undefined) roots.set(create, (root = create()));
      return root;
    },
    cacheSignal: () => null,
  };
}

const byChain = (calls: readonly [chainId: number, ...unknown[]][]) =>
  calls.map(([chainId]) => chainId).sort((a, b) => a - b);

const { getVerse, getVerseForPage, getVerseReadState, invalidateVerseConfig } =
  await import('@/lib/data/onchain-source');

it.each(['locked', 'unlocked', 'genesis', 'refund'] as const)(
  'uses the overlaid %s stage to omit only the unused desk aggregate, without poisoning full reads',
  async (stage) => {
    beginRender();
    invalidateVerseConfig('123');
    rpcMock.getVerseStage.mockResolvedValue(ok(stage));
    const row = await getVerseForPage('123', HUB);
    expect(row?.stage).toBe(stage);
    if (stage === 'locked' || stage === 'unlocked') {
      expect.soft(graphMock.getVersePoolPrices).not.toHaveBeenCalled();
      expect.soft(rpcMock.getTokenStats).not.toHaveBeenCalled();
      expect(row?.marketCapUsd).toBeNull();
    } else {
      expect(byChain(rpcMock.getTokenStats.mock.calls)).toEqual([SPOKE]);
      expect(row?.marketCapUsd).toBe(0);
    }
    const full = await getVerse('123', HUB);
    expect(full).toEqual(row);
    expect(byChain(rpcMock.getTokenStats.mock.calls)).toEqual(
      stage === 'locked' || stage === 'unlocked' ? [SPOKE, HUB] : [SPOKE],
    );
    expect(graphMock.getVerseDetail).toHaveBeenCalledTimes(3);
    invalidateVerseConfig('123');
  },
);

beforeEach(() => {
  graphMock.getVerseDetail.mockImplementation((chainId, id) =>
    Promise.resolve(
      ok(id === VERSE && (chainId === HUB || chainId === SPOKE) ? view(chainId) : null),
    ),
  );
  graphMock.getVersePoolPrices.mockResolvedValue(ok(new Map()));
  rpcMock.getVerseStage.mockResolvedValue(ok('unlocked'));
  rpcMock.getVerseFinancials.mockResolvedValue(
    ok({
      minTotalFund: 100n * E,
      interestRate: 5n * E,
      debtCap: 50n * E,
      preorderCapRatioBps: 5000n,
    }),
  );
  rpcMock.getVerseRuntime.mockResolvedValue(ok({ remainingPreorderCapacity: 10n * E }));
  rpcMock.getTokenStats.mockResolvedValue(ok(new Map()));
});

afterEach(() => {
  vi.clearAllMocks();
  dispatcher().A = null;
});

describe('verse source reads, per render', () => {
  it.each([undefined, HUB, SPOKE])(
    'starts only the resolved chain overlay while a sibling waits (%s)',
    async (chain) => {
      beginRender();
      invalidateVerseConfig('123');
      const slow = Promise.withResolvers<unknown>();
      graphMock.getVerseDetail.mockImplementation((cid) =>
        cid === 84532 ? slow.promise : Promise.resolve(ok(view(cid))),
      );
      const result = getVerseForPage('123', chain);
      await new Promise((resolve) => setImmediate(resolve));
      expect.soft(rpcMock.getVerseStage).toHaveBeenCalledWith(chain ?? HUB, VERSE);
      expect.soft(rpcMock.getVerseFinancials).toHaveBeenCalledWith(chain ?? HUB, VERSE, UUSD);
      slow.resolve(ok({ ...view(84532), participantCount: 17 }));
      const row = await result;
      expect(row?.chainId).toBe(chain ?? HUB);
      expect(row?.chainAggregates?.['84532']?.participantCount).toBe(17);
      expect(rpcMock.getVerseStage).toHaveBeenCalledTimes(1);
      expect(graphMock.getVerseDetail).toHaveBeenCalledTimes(3);
      invalidateVerseConfig('123');
    },
  );

  it('reports the selected canonical view while a sibling Graph read is still pending', async () => {
    beginRender();
    invalidateVerseConfig('123');
    const slow = Promise.withResolvers<unknown>();
    graphMock.getVerseDetail.mockImplementation((cid) =>
      cid === 84532 ? slow.promise : Promise.resolve(ok(view(cid))),
    );
    const seen: Array<{ verseId: bigint; omnichainIds: readonly bigint[] }> = [];
    const result = getVerseForPage('123', SPOKE, (selected) => {
      seen.push(selected);
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect
      .soft(seen.map((s) => ({ verseId: s.verseId, omnichainIds: [...s.omnichainIds] })))
      .toEqual([{ verseId: VERSE, omnichainIds: [BigInt(HUB)] }]);
    slow.resolve(ok(null));
    expect((await result)?.chainId).toBe(SPOKE);
    expect(seen).toHaveLength(1);
    invalidateVerseConfig('123');
  });

  it('discards an early stage invalidated by a write while another chain is pending', async () => {
    beginRender();
    invalidateVerseConfig('123');
    const slow = Promise.withResolvers<unknown>();
    graphMock.getVerseDetail.mockImplementation((cid) =>
      cid === HUB ? Promise.resolve(ok(view(HUB))) : slow.promise,
    );
    rpcMock.getVerseStage.mockResolvedValue(ok('locked'));
    const result = getVerseForPage('123', HUB);
    await new Promise((resolve) => setImmediate(resolve));
    expect.soft(rpcMock.getVerseStage).toHaveBeenCalledTimes(1);
    invalidateVerseConfig('123');
    rpcMock.getVerseStage.mockResolvedValue(ok('unlocked'));
    slow.resolve(ok(null));
    expect((await result)?.stage).toBe('unlocked');
    expect(rpcMock.getVerseStage).toHaveBeenCalledTimes(2);
    invalidateVerseConfig('123');
  });

  it('discards a stage invalidated after the overlay check, while its RPC read is in flight', async () => {
    beginRender();
    invalidateVerseConfig('123');
    const stageGate = Promise.withResolvers<{ status: 'ok'; data: string }>();
    rpcMock.getVerseStage.mockReturnValueOnce(stageGate.promise);
    const result = getVerseForPage('123', HUB);
    await new Promise((resolve) => setImmediate(resolve));
    expect.soft(rpcMock.getVerseStage).toHaveBeenCalledTimes(1);
    // The copies and the current()-check have passed by now; the write lands while the
    // stage RPC itself is still in flight.
    invalidateVerseConfig('123');
    rpcMock.getVerseStage.mockResolvedValue(ok('unlocked'));
    stageGate.resolve(ok('locked'));
    expect((await result)?.stage).toBe('unlocked');
    expect(rpcMock.getVerseStage).toHaveBeenCalledTimes(2);
    invalidateVerseConfig('123');
  });

  it('reads each (chain, verse) copy once, however the caller spells the id or passes the view chain', async () => {
    beginRender();

    const rows = await Promise.all([
      getVerse('123'),
      getVerse('verse-123', undefined),
      getVerse('0123', HUB),
    ]);

    expect(rows.map((row) => row?.id)).toEqual(['123', '123', '123']);
    // Three chains, one point read each.
    expect(byChain(graphMock.getVerseDetail.mock.calls)).toEqual([84532, 421614, 11155111]);
  });

  it('still views the requested chain from the shared copies', async () => {
    beginRender();

    const [spoke, canonical] = await Promise.all([getVerse('123', SPOKE), getVerse('123')]);

    expect([spoke?.chainId, canonical?.chainId]).toEqual([SPOKE, HUB]);
    expect(graphMock.getVerseDetail).toHaveBeenCalledTimes(3);
  });

  it('reads each chain token stats once for a settled verse', async () => {
    beginRender();

    await Promise.all([getVerse('123'), getVerse('verse-123', undefined), getVerse('0123', HUB)]);

    // The two landed chains carry the memecoin; one multicall each.
    expect(byChain(rpcMock.getTokenStats.mock.calls)).toEqual([SPOKE, HUB]);
  });

  it('reads again on the next render', async () => {
    beginRender();
    await getVerse('123');
    beginRender();
    await getVerse('123');

    expect(graphMock.getVerseDetail).toHaveBeenCalledTimes(6);
  });

  it('answers the reason for a miss without another point read', async () => {
    beginRender();
    graphMock.getVerseDetail.mockImplementation(() =>
      Promise.resolve({ status: 'unavailable', reason: 'rpc-error', detail: 'timeout' }),
    );

    expect(await getVerse('123')).toBeNull();
    const pointReads = graphMock.getVerseDetail.mock.calls.length;
    expect(await getVerseReadState('123')).toBe('unavailable');

    // The detail page asks this on its miss path; the copies are already in this render.
    expect(graphMock.getVerseDetail.mock.calls).toHaveLength(pointReads);
  });
});
