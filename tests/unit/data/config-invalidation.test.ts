// Post-write config invalidation (invalidateVerseConfig): every verse-scoped cachedConfig
// group must drop for the written verse — a missed group replays pre-write numbers after a
// confirmed write (30s TTL, and the SWR second leg can stretch the stale window further),
// breaking the write-refresh converge-once contract (docs/engineering/performance.md).
// Priming goes through the real getters; the seed deletes are the key-space observable and
// per-group RPC re-reads are the freshness observable.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress } from 'viem';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const deployment = JSON.parse(readFileSync(join(repo, 'deployments/11155111.json'), 'utf8'));

// Chain resolution fails closed without RPC env placeholders — provision before the import.
process.env.ALCHEMY_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
process.env.INFURA_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
process.env.SUBGRAPH_ENDPOINT_ETHEREUM_SEPOLIA ??= 'http://subgraph.test';

const E = 10n ** 18n;
const ok = <T>(data: T) => ({ status: 'ok' as const, data });

const MEMECOIN = getAddress('0x0a0aa00000000000000000000000000000000001');
const POL = getAddress('0x0a0aa00000000000000000000000000000000002');
const PT = getAddress('0x0a0aa00000000000000000000000000000000003');
const YT = getAddress('0x0a0aa00000000000000000000000000000000004');
const VAULT = getAddress('0x0a0aa00000000000000000000000000000000005');
const GOVERNOR = getAddress('0x0a0aa00000000000000000000000000000000006');
const INCENTIVIZER = getAddress('0x0a0aa00000000000000000000000000000000007');
const UUSD = deployment.contracts['UAsset.UUSD'];

// Locked stage with governance contracts set: the detail getters bail early on
// genesis/refund or zero contracts — either bail would leave its key group unwarmed.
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
    raised: { genesis: 0n, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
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

const seedMock = vi.hoisted(() => ({
  readSeed: vi.fn(() => null),
  writeSeed: vi.fn(),
  deleteSeed: vi.fn(),
  deleteSeedsMatching: vi.fn(),
}));
vi.mock('@/lib/data/persisted-swr', () => seedMock);

// Pending-fee reads reach the viem client directly for the fee previews; the real client
// would hold the test open on a network call. Zero/empty reads keep the branch fast and let
// the test observe the seed guard rather than the contract math.
const publicClientMock = vi.hoisted(() => ({
  getPublicClient: vi.fn(() => ({
    multicall: vi.fn(async () => []),
    readContract: vi.fn(async () => 0n),
    getStorageAt: vi.fn(async () => '0x'),
  })),
}));
vi.mock('@/lib/web3/public-client', () => publicClientMock);

async function wireAllReadsOk(verseId: bigint) {
  graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
    Promise.resolve(chainId === 11155111 && id === verseId ? ok(view(verseId)) : ok(null)),
  );
  graphMock.getGovernanceStatus.mockResolvedValue(ok(null));
  // APR windows read settlement age + the price at each cutoff through the same group
  graphMock.getVaultAprStates.mockResolvedValue(ok(new Map()));
  graphMock.getVerseLockedAt.mockResolvedValue(1_700_000_000);
  graphMock.getVaultAccrualBefore.mockResolvedValue(ok({ timestamp: 1_700_000_000, rate: `${E}` }));
  rpcMock.getVerseFinancials.mockResolvedValue(
    ok({
      minTotalFund: 100n * E,
      interestRate: 5n * E,
      debtCap: 50n * E,
      preorderCapRatioBps: 5000n,
    }),
  );
  rpcMock.getVerseRuntime.mockResolvedValue(ok({ remainingPreorderCapacity: 10n * E }));
  // Head stage agrees with the subgraph row (the overlay no-ops); the settlement timestamp
  // rides the RPC event log — the graph fallback only answers in the dedicated fallback test
  rpcMock.getVerseStage.mockResolvedValue(ok('locked'));
  rpcMock.getVerseLockedAt.mockResolvedValue(ok(1_700_000_000));
  rpcMock.getVersePtAddress.mockResolvedValue(ok(PT));
  rpcMock.getTokenBalances.mockResolvedValue(ok([]));
  rpcMock.getTokenTotalSupply.mockResolvedValue(ok(1_000_000n * E));
  rpcMock.getPoolLpSupply.mockResolvedValue(ok(1_000n * E));
  rpcMock.getPoolReserveAmounts.mockResolvedValue(ok([200_000n * E, 1_000n * E]));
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
  rpcMock.getVerseSplitInfo.mockResolvedValue(
    ok({
      settled: true,
      settlementMemecoin: 1_000n * E,
      yt: YT,
      ptBackingNumerator: 1_000n * E,
      ptBackingDenominator: 2_000n * E,
    }),
  );
  rpcMock.getPreviewRedeemYtUAsset.mockResolvedValue(ok(5n * E));
  rpcMock.getVaultState.mockResolvedValue(ok({ totalAssets: 500n * E, assetsPerShareBase: E }));
  rpcMock.getGovernanceSnapshot.mockResolvedValue(
    ok({
      treasury: { tokens: [], balances: [] },
      rewards: { tokens: [], amounts: [] },
      previousTreasury: null,
      previous: null,
      currentCycleId: 1n,
      cycleDurationSecs: 604_800n,
      current: { totalVotes: 1_000n * E, endTime: 1_900_000_000n },
    }),
  );
}

// One counter per cache group; each is the group's backing RPC read, so a warm replay must
// leave them flat and a post-invalidation pass must move each one again.
function readCount() {
  return {
    fin: rpcMock.getVerseFinancials.mock.calls.length,
    trade: rpcMock.getPoolReserveAmounts.mock.calls.length,
    supply: rpcMock.getTokenTotalSupply.mock.calls.length,
    vault: rpcMock.getVaultState.mock.calls.length,
    split: rpcMock.getVerseSplitInfo.mock.calls.length,
    gov: rpcMock.getGovernanceSnapshot.mock.calls.length,
    stage: rpcMock.getVerseStage.mock.calls.length,
    lockedat: rpcMock.getVerseLockedAt.mock.calls.length,
  };
}

// One pass over every getter warms all five verse-scoped groups plus the supply sum
async function warmAll(adapter: typeof import('../../../lib/data/onchain-source')) {
  await adapter.getVerse('9001');
  await adapter.getVerseTrade('9001');
  await adapter.getStaking('9001');
  await adapter.getPolPosition('9001');
  await adapter.getGovernanceState('9001');
}

beforeEach(() => {
  for (const fn of [
    ...Object.values(graphMock),
    ...Object.values(rpcMock),
    seedMock.writeSeed,
    seedMock.deleteSeed,
    seedMock.deleteSeedsMatching,
  ]) {
    fn.mockReset();
  }
  seedMock.readSeed.mockReset().mockReturnValue(null);
  // The detail cap derives each deployed chain's local value; an empty price/supply answer
  // leaves the cap null (these suites assert the trade/staking/gov surfaces, not the cap).
  graphMock.getVersePoolPrices.mockResolvedValue(ok(new Map()));
  // getVerseTrade reads the 7d fee legs before building the pools; an empty fee answer
  // keeps apr7d slotted (these suites assert the trade surfaces, not the fee APR)
  graphMock.getPoolLpFeesSince.mockResolvedValue(ok(new Map()));
  rpcMock.getTokenStats.mockResolvedValue(ok(new Map()));
});

describe('invalidateVerseConfig', () => {
  it('detaches an in-flight unlock timestamp on invalidation without touching other verses', async () => {
    const { cachedConfig, invalidateVerseConfig } =
      await import('../../../lib/data/onchain-source');
    const key = 'verse-unlockedat-11155111-9009';
    const stale = cachedConfig(key, async () => 101);
    invalidateVerseConfig('9009');
    const fresh = cachedConfig(key, async () => 202);
    await expect(stale).resolves.toBe(101);
    await expect(fresh).resolves.toBe(202);
    await expect(cachedConfig(key, async () => 303)).resolves.toBe(202);
  });

  it('drops every verse-scoped config key group and forces the re-reads', async () => {
    await wireAllReadsOk(9001n);
    const adapter = await import('../../../lib/data/onchain-source');

    await warmAll(adapter);

    // Warm replay must be read-free — this proves each group cached a fresh (non-null)
    // value, without which the re-read assertions below would pass on a broken drop too.
    const warm = readCount();
    await warmAll(adapter);
    expect(readCount()).toEqual(warm);

    seedMock.deleteSeed.mockClear();
    adapter.invalidateVerseConfig('9001');

    // Exactly this verse's eight keys left the cache (and the seed disk); nothing else did.
    const dropped = seedMock.deleteSeed.mock.calls.map((call) => call[1]).sort();
    expect(dropped).toEqual(
      [
        'verse-fin-11155111-9001',
        'verse-meme-supply-9001',
        'verse-trade-11155111-9001',
        'verse-vault-11155111-9001',
        'verse-split-11155111-9001',
        'verse-gov-11155111-9001',
        'verse-stage-11155111-9001',
        'verse-lockedat-11155111-9001',
      ].sort(),
    );

    // Namespace pin across all four seed mounts: the v2 files carry the post-bump encoding —
    // a silent revert to the v1 namespace (whose files hold pre-bump 0n legs that v2 reads as
    // honest zeros) would otherwise pass every assertion in this file
    const seedNamespaces = new Set([
      ...(seedMock.readSeed.mock.calls as unknown[][]).map((call) => call[0]),
      ...seedMock.writeSeed.mock.calls.map((call) => call[0]),
      ...seedMock.deleteSeed.mock.calls.map((call) => call[0]),
      ...seedMock.deleteSeedsMatching.mock.calls.map((call) => call[0]),
    ]);
    expect([...seedNamespaces]).toEqual(['adapter-config-v2']);

    // The disk pass enumerates the seed namespace with the same predicate, so keys the
    // process never materialized (restart leftovers) drop by the same rule
    expect(seedMock.deleteSeedsMatching).toHaveBeenCalledTimes(2);
    const diskMatch = seedMock.deleteSeedsMatching.mock.calls[0]![1] as (key: string) => boolean;
    for (const key of [
      'verse-fin-11155111-9001',
      'verse-trade-11155111-9001',
      'verse-split-11155111-9001',
      'verse-gov-11155111-9001',
      'verse-vault-11155111-9001',
      'verse-stage-11155111-9001',
      'verse-lockedat-11155111-9001',
    ]) {
      expect(diskMatch(key)).toBe(true);
    }
    expect(diskMatch('verse-fin-11155111-9002')).toBe(false);
    expect(diskMatch('threshold-x')).toBe(false);
    const supplyMatch = seedMock.deleteSeedsMatching.mock.calls[1]![1] as (key: string) => boolean;
    expect(supplyMatch('verse-meme-supply-9001')).toBe(true);
    expect(supplyMatch('verse-meme-supply-9002')).toBe(false);
    expect(supplyMatch('verse-fin-11155111-9001')).toBe(false);

    await warmAll(adapter);
    const after = readCount();
    expect(after.fin).toBeGreaterThan(warm.fin);
    expect(after.trade).toBeGreaterThan(warm.trade);
    expect(after.supply).toBeGreaterThan(warm.supply);
    expect(after.vault).toBeGreaterThan(warm.vault);
    expect(after.split).toBeGreaterThan(warm.split);
    expect(after.gov).toBeGreaterThan(warm.gov);
    expect(after.stage).toBeGreaterThan(warm.stage);
    expect(after.lockedat).toBeGreaterThan(warm.lockedat);
  });

  it('matches every surface spelling of the id and ignores unknown ids', async () => {
    await wireAllReadsOk(9001n);
    const adapter = await import('../../../lib/data/onchain-source');
    const expected = [
      'verse-fin-11155111-9001',
      'verse-meme-supply-9001',
      'verse-trade-11155111-9001',
      'verse-vault-11155111-9001',
      'verse-split-11155111-9001',
      'verse-gov-11155111-9001',
      'verse-stage-11155111-9001',
      'verse-lockedat-11155111-9001',
    ].sort();

    // An id nothing was warmed under drops nothing (guards the match from over-reaching)
    await warmAll(adapter);
    seedMock.deleteSeed.mockClear();
    adapter.invalidateVerseConfig('9002');
    expect(seedMock.deleteSeed).not.toHaveBeenCalled();

    // Each surface spelling a hand-typed URL can carry must fold to the canonical decimal
    // the keys hold (loadVerse's own id convention) — proven per spelling on a freshly
    // warmed cache, so a folding regression cannot hide behind an already-emptied cache
    for (const spelling of ['9001', 'verse-9001', '09001', 'VERSE-09001']) {
      await warmAll(adapter);
      seedMock.deleteSeed.mockClear();
      adapter.invalidateVerseConfig(spelling);
      const dropped = seedMock.deleteSeed.mock.calls.map((call) => call[1]).sort();
      expect(dropped).toEqual(expected);
    }
  });

  it('sweeps both pending-fee key spellings for the written verse', async () => {
    const adapter = await import('../../../lib/data/onchain-source');
    seedMock.deleteSeedsMatching.mockClear();

    adapter.invalidateVerseConfig('9001');

    const predicates = seedMock.deleteSeedsMatching.mock.calls.map(
      (call) => call[1] as (key: string) => boolean,
    );
    expect(predicates.some((matches) => matches('pending-protocol-fees-11155111-9001'))).toBe(true);
    expect(predicates.some((matches) => matches('verse-pending-protocol-fees-11155111-9001'))).toBe(
      true,
    );
    expect(predicates.some((matches) => matches('pending-protocol-fees-11155111-9002'))).toBe(
      false,
    );
  });
});

describe('loadVerse stage overlay (RPC head truth over the subgraph entity)', () => {
  // Distinct ids per case: the module-level cachedConfig map outlives each test, and a
  // carryover from an earlier case would mask the behavior under test
  it('a head stage that has advanced past the lagging subgraph entity wins', async () => {
    await wireAllReadsOk(9002n);
    // Re-indexing subgraph still reports genesis; the launcher at head already locked
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve(
        chainId === 11155111 && id === 9002n ? ok({ ...view(9002n), stage: 'genesis' }) : ok(null),
      ),
    );
    rpcMock.getVerseStage.mockResolvedValue(ok('locked'));

    const adapter = await import('../../../lib/data/onchain-source');
    const verse = await adapter.getVerse('9002');
    expect(verse!.stage).toBe('locked');
  });

  it('a failed head read keeps the subgraph stage (degrade, never fabricate)', async () => {
    await wireAllReadsOk(9003n);
    graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
      Promise.resolve(
        chainId === 11155111 && id === 9003n ? ok({ ...view(9003n), stage: 'genesis' }) : ok(null),
      ),
    );
    rpcMock.getVerseStage.mockResolvedValue({
      status: 'unavailable',
      reason: 'rpc-error',
      detail: 'down',
    });

    const adapter = await import('../../../lib/data/onchain-source');
    const verse = await adapter.getVerse('9003');
    expect(verse!.stage).toBe('genesis');
  });

  it('the RPC settlement timestamp wins; the subgraph log only answers a failed RPC', async () => {
    await wireAllReadsOk(9004n);
    const adapter = await import('../../../lib/data/onchain-source');
    graphMock.getVerseLockedAt.mockClear();
    // warm the verse-lockedat group through the staking APR fallback path
    await adapter.getStaking('9004');
    expect(rpcMock.getVerseLockedAt).toHaveBeenCalled();
    expect(graphMock.getVerseLockedAt).not.toHaveBeenCalled();

    // Post-invalidation with the RPC down: the graph stage-change log answers instead —
    // an unreachable RPC must not take the settlement timestamp down with it
    adapter.invalidateVerseConfig('9004');
    rpcMock.getVerseLockedAt.mockResolvedValue({
      status: 'unavailable',
      reason: 'rpc-error',
      detail: 'down',
    });
    await adapter.getStaking('9004');
    expect(graphMock.getVerseLockedAt).toHaveBeenCalledWith(11155111, 9004n);
  });

  it('never persists per-verse config keys to the seed disk', async () => {
    await wireAllReadsOk(9005n);
    const adapter = await import('../../../lib/data/onchain-source');
    await adapter.getVerse('9005');
    await adapter.getVerseTrade('9005');

    const persisted = seedMock.writeSeed.mock.calls.map((call) => String(call[1]));
    expect(persisted.filter((key) => key.startsWith('verse-'))).toEqual([]);
    // The cold read must carry the config tier's 2× age window; dropping the third arg
    // would make a restart serve an arbitrarily old seed again.
    expect(seedMock.readSeed).toHaveBeenCalledWith(
      'adapter-config-v2',
      expect.stringContaining('verse-fin-'),
      60_000,
    );
  });

  it('never persists the per-verse pending-fee seed', async () => {
    await wireAllReadsOk(9006n);
    const adapter = await import('../../../lib/data/onchain-source');
    await adapter.getVerse('9006'); // warm the snapshot view getPendingProtocolFees reads
    seedMock.readSeed.mockClear();
    seedMock.writeSeed.mockClear();

    const fees = await adapter.getPendingProtocolFees('9006');
    // A non-null result makes the no-write assertion discriminating: with a null run the
    // `value != null` guard would suppress the write regardless of the key predicate.
    expect(fees).not.toBeNull();

    // Reaching the config cache with the verse-prefixed key is what proves the guard ran.
    expect(seedMock.readSeed).toHaveBeenCalledWith(
      'adapter-config-v2',
      expect.stringContaining('verse-pending-protocol-fees-'),
      60_000,
    );
    const persisted = seedMock.writeSeed.mock.calls.map((call) => String(call[1]));
    expect(persisted.filter((key) => key.includes('pending-protocol-fees'))).toEqual([]);
  });
});
