// Graph onchain-repository tests. These lock the three onchain-source guarantees:
//  ① a lagging `_meta` block still returns aggregates unchanged, with NO degraded/stale marker
//    injected anywhere (silent degrade, §9/§24)
//  ② RPC-authoritative fields (balances/allowances/account code/tx outcomes) never appear in
//    graph-sourced views — indexed data structurally cannot override them
//  ③ graph transport/query failures collapse to structured unavailable (rpc-error), never throw
// Plus cache/dedup behavior (single port hit for concurrent and TTL-window calls).
import { describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGraphRepository } from '../../../lib/data/graph/graph-repository';
import type { GraphPort, GraphResponse } from '../../../lib/data/graph/graph-port';
import { readSeed, writeSeed } from '../../../lib/data/persisted-swr';
import { resolveOutrunChain } from '../../../lib/web3/chains.server';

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
};

const AGGREGATE_DATA = {
  verses: [
    {
      verseId: '1',
      name: 'Moon',
      symbol: 'MOON',
      stage: 'genesis',
      flashGenesis: true,
      uAsset: '0xuusd',
      memecoin: '0xmemecoin',
      pol: '0xpol',
      yieldVault: '0xvault',
      governor: '0xgov',
      incentivizer: '0xinc',
      endTime: '1770000000',
      unlockTime: '1801536000',
      omnichainIds: ['40231', '40245'],
      communities: ['x'],
      registeredAtTimestamp: '1768000000',
      totalGenesisFunds: '3000000000000000000',
      totalLeveragedInterest: '250000000000000000',
      // The principal borrowed behind the 0.25 of interest (a 10% rate).
      totalLeveragedDebt: '2500000000000000000',
      totalPreorderFunds: '500000000000000000',
      participantCount: 4,
    },
  ],
  genesisParticipations: [
    { verseId: '1', payer: '0xc', depositer: '0xa', amount: '1000000000000000000' },
    { verseId: '1', payer: '0xc', depositer: '0xb', amount: '2000000000000000000' },
  ],
  preorderParticipations: [
    { verseId: '1', caller: '0xa', user: '0xc', amountInUAsset: '500000000000000000' },
  ],
  // payer/caller deliberately collide with already-counted addresses (the contracts emit
  // payer and user as independent params — POLend natspec: "may differ from the payer"),
  // so the shape stays swap-sensitive should row-summing ever consume these legs; the live
  // detection case is the pre-totals test below (these verse rows serve stored totals,
  // where a same-address row keeps every count equal and stays blind).
  leveragedGenesisParticipations: [
    { verseId: '1', payer: '0xa', user: '0xd', amount: '250000000000000000' },
  ],
};

// Pre-totals verse row (all aggregate totals null): the scoped-legs fallback path.
const preTotalsVerseRow = () => ({
  verseId: '1',
  name: 'Moon',
  symbol: 'MOON',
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
  omnichainIds: ['40231'],
  communities: [],
  registeredAtTimestamp: '1768000000',
  totalGenesisFunds: null,
  totalLeveragedInterest: null,
  totalLeveragedDebt: null,
  totalPreorderFunds: null,
  participantCount: null,
});

const HISTORY_DATA = {
  genesisParticipations: [
    {
      verseId: '1',
      payer: '0xa',
      depositer: '0xa',
      amount: '1000000000000000000',
      blockTimestamp: '1769000000',
    },
  ],
  preorderParticipations: [],
  leveragedGenesisParticipations: [],
  participationClaims: [
    { verseId: '1', kind: 'normal-yt', receiver: '0xa', blockTimestamp: '1769000100' },
  ],
};

const REFERRAL_DATA = {
  referralRebates: [
    {
      kind: 'accrued',
      currency: '0xuusd',
      amount: '1000000000000000',
      blockTimestamp: '1769000000',
    },
    {
      kind: 'claimed',
      currency: '0xuusd',
      amount: '900000000000000',
      blockTimestamp: '1769000200',
    },
  ],
};

class StubGraphPort implements GraphPort {
  calls = 0;
  metaBlock = 1_000;
  failNext = false;
  /** every request the repository issued (cache misses only) */
  requests: Array<{ document: string; variables: Record<string, unknown> }> = [];
  /** meta.block.number served for each recorded request */
  servedMetaBlocks: number[] = [];
  /** stored genesis total the aggregate query answers with (tests move it to model a write) */
  genesis = AGGREGATE_DATA.verses[0]!.totalGenesisFunds;
  async query<T>(
    _endpoint: string,
    document: string,
    variables?: Record<string, unknown>,
  ): Promise<GraphResponse<T>> {
    this.calls += 1;
    this.requests.push({ document, variables: variables ?? {} });
    this.servedMetaBlocks.push(this.metaBlock);
    if (this.failNext) {
      this.failNext = false;
      throw new Error('graph endpoint HTTP 502');
    }
    // Point read: honour the verseId argument so a miss is a miss
    if (document.includes('query VerseDetail(')) {
      const id = String(variables?.id ?? '');
      return {
        data: {
          verses: AGGREGATE_DATA.verses.filter((verse) => verse.verseId === id),
        } as unknown as T,
        meta: { block: { number: this.metaBlock, hasIndexingErrors: false } },
      };
    }
    // DAO sidecar: one active cycle, two proposals (one of them still active)
    if (document.includes('query GovernanceStatus(')) {
      return {
        data: {
          governanceCycles: [{ status: 'started' }],
          governanceProposals: [{ status: 'active' }, { status: 'executed' }],
          vaultVoteStats: { activeDelegateCount: 12 },
        } as unknown as T,
        meta: { block: { number: this.metaBlock, hasIndexingErrors: false } },
      };
    }
    // Stage-change point read: one Unlocked transition for verse 5, none for any other
    if (document.includes('query VerseStageChangeAt(')) {
      return {
        data: {
          verseStageChanges:
            String(variables?.id ?? '') === '5' && document.includes('stage: "unlocked"')
              ? [{ blockTimestamp: '1825226760' }]
              : [],
        } as unknown as T,
        meta: { block: { number: this.metaBlock, hasIndexingErrors: false } },
      };
    }
    const data = document.includes('ParticipationHistory')
      ? HISTORY_DATA
      : document.includes('ReferralHistory')
        ? REFERRAL_DATA
        : {
            ...AGGREGATE_DATA,
            verses: AGGREGATE_DATA.verses.map((verse) => ({
              ...verse,
              totalGenesisFunds: this.genesis,
            })),
          };
    return {
      data: data as unknown as T,
      meta: { block: { number: this.metaBlock, hasIndexingErrors: false } },
    };
  }
}

const setup = () => {
  const port = new StubGraphPort();
  const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
  return { repo, port };
};

describe('① silent degrade: index lag never changes the payload', () => {
  it('returns identical aggregates whether the index is at head or 500 blocks behind', async () => {
    const fresh = setup();
    const freshResult = await fresh.repo.getVerseSummaries(421614);
    const stale = setup();
    stale.port.metaBlock = fresh.port.metaBlock - 500;
    const staleResult = await stale.repo.getVerseSummaries(421614);
    // Both stubs really served different meta block numbers; otherwise this compares two
    // identical defaults and proves nothing about index lag.
    expect(fresh.port.servedMetaBlocks.length).toBeGreaterThan(0);
    expect(stale.port.servedMetaBlocks.length).toBeGreaterThan(0);
    expect(new Set(fresh.port.servedMetaBlocks)).toEqual(new Set([1_000]));
    expect(new Set(stale.port.servedMetaBlocks)).toEqual(new Set([500]));
    expect(freshResult).toEqual(staleResult);
    expect(freshResult.status).toBe('ok');
  });

  it('injects no lag/degrade/sync marker anywhere in the result', async () => {
    const { repo } = setup();
    const r = await repo.getVerseSummaries(421614);
    expect(r.status).toBe('ok');
    const serialized = JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(serialized).not.toMatch(/lag|degrad|stale|sync|pending|outofdate/i);
  });

  it('getVerseHeads selects only portfolio scan fields and skips aggregate totals', async () => {
    const { repo, port } = setup();
    const r = await repo.getVerseHeads(421614);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data).toEqual([
      {
        chainId: 421614,
        verseId: 1n,
        name: 'Moon',
        symbol: 'MOON',
        stage: 'genesis',
        uAsset: '0xuusd',
        endTime: 1770000000n,
        unlockTime: 1801536000n,
      },
    ]);
    expect(port.requests[0]!.document).toContain('query VerseScanHeads');
    expect(port.requests[0]!.document).not.toContain('totalGenesisFunds');
  });
});

describe('② RPC-authoritative fields never come from the graph', () => {
  const FORBIDDEN = /balance|allowance|delegation|nonce|receipt|codehash|accountcode/i;
  it('verse/home views carry no balance/allowance/code/receipt keys', async () => {
    const { repo } = setup();
    const summaries = await repo.getVerseSummaries(421614);
    const metrics = await repo.getHomeMetrics(421614);
    const replacer = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
    for (const result of [summaries, metrics]) {
      expect(result.status).toBe('ok');
      expect(JSON.stringify(result, replacer)).not.toMatch(FORBIDDEN);
    }
  });
});

describe('③ failures collapse to structured unavailable', () => {
  it('transport failure → rpc-error, never a throw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { repo, port } = setup();
      port.failNext = true;
      const r = await repo.getVerseSummaries(421614);
      expect(r).toMatchObject({
        status: 'unavailable',
        reason: 'rpc-error',
        detail: expect.stringContaining('502'),
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('a transport failure leaves a one-line structured record (§13)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { repo, port } = setup();
      port.failNext = true;
      await repo.getVerseSummaries(421614);
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]![0]);
      expect(line).toContain('class=http-502');
      expect(line).toContain('query=VerseAggregates');
      expect(line).toContain('endpoint=api.thegraph.com');
      expect(line).toContain('detail=graph endpoint HTTP 502');
    } finally {
      warn.mockRestore();
    }
  });

  it('the Unlocked transition reads the stage-change entity by its own stage', async () => {
    const port = new StubGraphPort();
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    expect(await repo.getVerseUnlockedAt(11155111, 5n)).toBe(1_825_226_760);
    expect(port.requests.at(-1)?.document).toContain('stage: "unlocked"');
    expect(port.requests.at(-1)?.variables).toEqual({ id: '5' });
    expect(await repo.getVerseUnlockedAt(11155111, 6n)).toBeNull();
  });

  it('a config-resolution failure leaves a one-line locked-at record (§13)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // The locked-at warn site sits one level above the cached() fold: the fault must enter
      // through querySilently itself, not through the port — a port throw collapses to
      // unavailable at the query-failed site and this catch never runs.
      const repo = buildGraphRepository(new StubGraphPort(), () => {
        throw new Error('config resolver down');
      });
      expect(await repo.getVerseLockedAt(11155111, 1n)).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]![0]);
      expect(line).toContain('stage-change-at read failed');
      expect(line).toContain('chain=11155111');
      expect(line).toContain('detail=config resolver down');
    } finally {
      warn.mockRestore();
    }
  });

  it('missing subgraph endpoint → not-configured', async () => {
    const port = new StubGraphPort();
    const repo = buildGraphRepository(port, (chainId) =>
      resolveOutrunChain(chainId, { ...ENV, SUBGRAPH_ENDPOINT_ARB_SEPOLIA: '' }),
    );
    const r = await repo.getVerseSummaries(421614);
    expect(r).toMatchObject({ status: 'unavailable', reason: 'not-configured' });
  });
});

describe('mapping correctness (interface-mocked port)', () => {
  it('maps verse rows and participation aggregates', async () => {
    const { repo } = setup();
    const r = await repo.getVerseSummaries(421614);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data).toHaveLength(1);
    const verse = r.data[0]!;
    expect(verse.verseId).toBe(1n);
    expect(verse.stage).toBe('genesis');
    expect(verse.raised).toEqual({
      genesis: 3_000_000_000_000_000_000n,
      leveraged: 250_000_000_000_000_000n,
      leveragedDebt: 2_500_000_000_000_000_000n,
      preorder: 500_000_000_000_000_000n,
    });
    expect(verse.participantCount).toBe(4); // 0xa 0xb via genesis + 0xc via preorder + 0xd via leveraged
    expect(verse.omnichainIds).toEqual([40231n, 40245n]);
    // Detail must agree with the summaries row for the same verse; on a totals-bearing
    // endpoint both reads serve stored values, so divergence here is view-mapping drift.
    const detail = await repo.getVerseDetail(421614, 1n);
    expect(detail).toMatchObject({
      status: 'ok',
      data: { participantCount: verse.participantCount },
    });
  });

  it('detail lookup finds by numeric verseId or returns null', async () => {
    const { repo } = setup();
    const hit = await repo.getVerseDetail(421614, 1n);
    expect(hit.status).toBe('ok');
    if (hit.status === 'ok') expect(hit.data?.verseId).toBe(1n);
    const miss = await repo.getVerseDetail(421614, 99n);
    expect(miss).toEqual({ status: 'ok', data: null });
  });

  it('home metrics sum all participation kinds and count distinct addresses', async () => {
    const { repo } = setup();
    const r = await repo.getHomeMetrics(421614);
    expect(r).toEqual({
      status: 'ok',
      data: {
        verseCount: 1,
        deployedVerseCount: 0,
        participantCount: 4, // 0xa 0xb 0xc 0xd
        participationTotal: 3_750_000_000_000_000_000n,
      },
    });
  });

  it('pre-totals endpoint: summaries, detail and home metrics fall back to verse-scoped legs', async () => {
    const E = 10n ** 18n;
    const calls: Array<{ document: string; variables?: Record<string, unknown> }> = [];
    const port: GraphPort = {
      async query<T>(_endpoint: string, document: string, variables?: Record<string, unknown>) {
        calls.push({ document, variables });
        if (!document.includes('Legs')) {
          return {
            data: {
              verses: [preTotalsVerseRow()],
            } as unknown as T,
            meta: { block: { number: 1_000, hasIndexingErrors: false } },
          };
        }
        return {
          data: {
            // Same collision-payer shape as AGGREGATE_DATA: this dataset is what actually
            // exercises sumPageRows field selection (AGGREGATE_DATA's verse rows take the
            // stored path), so a user→payer / depositer→payer / user→caller swap must drop
            // the count below the anchors.
            genesisParticipations: [
              { verseId: '1', payer: '0xc', depositer: '0xa', amount: String(3n * E) },
            ],
            preorderParticipations: [
              { verseId: '1', caller: '0xa', user: '0xc', amountInUAsset: String(1n * E) },
            ],
            leveragedGenesisParticipations: [
              { verseId: '1', payer: '0xa', user: '0xd', amount: String(1n * E) },
            ],
          } as unknown as T,
          meta: { block: { number: 1_000, hasIndexingErrors: false } },
        };
      },
    };
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    const summaries = await repo.getVerseSummaries(421614);
    expect(summaries.status).toBe('ok');
    if (summaries.status !== 'ok') return;
    // The leg rows carry the interest only: the borrowed principal stays unknown.
    expect(summaries.data[0]!.raised).toEqual({
      genesis: 3n * E,
      leveraged: 1n * E,
      leveragedDebt: null,
      preorder: 1n * E,
    });
    expect(summaries.data[0]!.participantCount).toBe(3); // 0xa genesis + 0xc preorder + 0xd leveraged
    // aggregate + verse-scoped legs: two round trips, legs carry verseId_in
    expect(calls).toHaveLength(2);
    expect(calls[1]!.variables).toMatchObject({ ids: ['1'] });
    const metrics = await repo.getHomeMetrics(421614);
    expect(metrics).toEqual({
      status: 'ok',
      data: {
        verseCount: 1,
        deployedVerseCount: 0,
        participantCount: 3,
        participationTotal: 5n * E,
      },
    });
    // Detail on the same null-totals endpoint: point read; its scoped legs share one document
    // with the aggregate fallback, so the identical ids are a cache hit.
    const detail = await repo.getVerseDetail(421614, 1n);
    expect(detail.status).toBe('ok');
    if (detail.status !== 'ok') return;
    expect(detail.data).not.toBeNull();
    expect(detail.data!.raised).toEqual({
      genesis: 3n * E,
      leveraged: 1n * E,
      leveragedDebt: null,
      preorder: 1n * E,
    });
    expect(detail.data!.participantCount).toBe(3);
    // aggregate + legs + home-metrics probe + detail point read (legs reused from cache)
    expect(calls).toHaveLength(4);
    expect(calls[3]!.document).toContain('query VerseDetail(');
  });
});

describe('short cache + in-flight dedup (§9)', () => {
  it('serves concurrent and TTL-window calls from one port hit', async () => {
    const { repo, port } = setup();
    const [a, b] = await Promise.all([
      repo.getVerseSummaries(421614),
      repo.getVerseSummaries(421614),
    ]);
    await repo.getVerseSummaries(421614);
    expect(a.status).toBe('ok');
    expect(b.status).toBe('ok');
    expect(port.calls).toBe(1);
  });

  it('serves stale past the TTL window immediately and refreshes in background', async () => {
    const port = new StubGraphPort();
    let clock = 0;
    const repo = buildGraphRepository(
      port,
      (chainId) => resolveOutrunChain(chainId, ENV),
      1_000,
      () => clock,
    );
    const first = await repo.getVerseSummaries(421614);
    clock = 2_000;
    const served = await repo.getVerseSummaries(421614);
    expect(served).toEqual(first); // expired key: last ok value returns without waiting
    await new Promise((resolve) => setImmediate(resolve)); // background refresh lands
    expect(port.calls).toBe(2);
  });

  it('seeds a cold process from the persisted store and refreshes in background', async () => {
    const ns = 'test-graph-seed';
    const port = new StubGraphPort();
    const make = () =>
      buildGraphRepository(
        port,
        (chainId) => resolveOutrunChain(chainId, ENV),
        60_000,
        () => 0,
        ns,
      );
    const first = await make().getVerseSummaries(421614); // populates memory + disk seed
    expect(first.status).toBe('ok');
    // a second instance (≈ a cold process after restart) serves the seed instantly…
    const second = await make().getVerseSummaries(421614);
    expect(second).toEqual(first);
    // …while its background refresh still lands on the port
    await new Promise((resolve) => setImmediate(resolve));
    expect(port.calls).toBe(2);
  });

  it('blocks on the refresh once the last value leaves the bounded stale window', async () => {
    const port = new StubGraphPort();
    let clock = 1_000_000;
    const repo = buildGraphRepository(
      port,
      (chainId) => resolveOutrunChain(chainId, ENV),
      60_000,
      () => clock,
    );
    const first = await repo.getVerseSummaries(421614);
    expect(first.status === 'ok' && first.data[0]!.raised.genesis).toBe(
      BigInt(AGGREGATE_DATA.verses[0]!.totalGenesisFunds),
    );
    // A write lands while the process sits idle for 12 h; the next render must read the new
    // total, not replay the pre-idle value (the "discovery page shows zeros" report).
    port.genesis = String(22_000n * 10n ** 18n);
    clock += 12 * 60 * 60 * 1000;
    const second = await repo.getVerseSummaries(421614);
    expect(second.status === 'ok' && second.data[0]!.raised.genesis).toBe(22_000n * 10n ** 18n);
  });

  it('does not serve an hours-old disk seed on a cold start', async () => {
    const ns = `test-graph-stale-seed-${process.pid}`;
    const port = new StubGraphPort();
    let clock = 1_000_000;
    const build = () =>
      buildGraphRepository(
        port,
        (chainId) => resolveOutrunChain(chainId, ENV),
        60_000,
        () => clock,
        ns,
      );
    await build().getVerseSummaries(421614); // process A settles the seed
    port.genesis = String(22_000n * 10n ** 18n);
    clock += 12 * 60 * 60 * 1000;
    const second = await build().getVerseSummaries(421614); // process B boots 12 h later
    expect(second.status === 'ok' && second.data[0]!.raised.genesis).toBe(22_000n * 10n ** 18n);
    rmSync(join(tmpdir(), 'outrun-dapp-swr', `${ns}.json`), { force: true });
  });

  it('falls back to the last ok value when the forced refresh fails', async () => {
    const port = new StubGraphPort();
    let clock = 1_000_000;
    const repo = buildGraphRepository(
      port,
      (chainId) => resolveOutrunChain(chainId, ENV),
      60_000,
      () => clock,
    );
    const first = await repo.getVerseSummaries(421614);
    port.failNext = true;
    clock += 12 * 60 * 60 * 1000;
    const second = await repo.getVerseSummaries(421614);
    // An unreachable source never blanks a warm page: the old totals still render.
    expect(second).toEqual(first);
  });
});

describe('④ paged verse listing (no full pulls at any volume)', () => {
  const E = 10n ** 18n;
  // `totals` = the mapping-accumulated fields the redeployed subgraphs now serve; omitting it
  // models a pre-totals endpoint (null fields), which must fall back to the scoped legs. The
  // borrowed principal defaults to ten times the interest (a 10% rate).
  const row = (
    verseId: string,
    totals?: {
      genesis: bigint;
      leveraged: bigint;
      debt?: bigint;
      preorder: bigint;
      participants: number;
    },
  ) => ({
    verseId,
    name: `Verse ${verseId}`,
    symbol: `V${verseId}`,
    stage: 'genesis',
    flashGenesis: false,
    uAsset: '0xuusd',
    memecoin: null,
    pol: null,
    yieldVault: null,
    governor: null as string | null,
    incentivizer: null,
    endTime: '1800000000',
    unlockTime: '1831536000',
    omnichainIds: ['11155111'],
    communities: [],
    registeredAtTimestamp: '1790000000',
    ...(totals
      ? {
          totalGenesisFunds: String(totals.genesis),
          totalLeveragedInterest: String(totals.leveraged),
          totalLeveragedDebt: String(totals.debt ?? totals.leveraged * 10n),
          totalPreorderFunds: String(totals.preorder),
          participantCount: totals.participants,
        }
      : {
          totalGenesisFunds: null,
          totalLeveragedInterest: null,
          totalLeveragedDebt: null,
          totalPreorderFunds: null,
          participantCount: null,
        }),
  });

  class PagePort implements GraphPort {
    calls: Array<{ document: string; variables?: Record<string, unknown> }> = [];
    constructor(private readonly rows: ReturnType<typeof row>[]) {}
    async query<T>(endpoint: string, document: string, variables?: Record<string, unknown>) {
      void endpoint;
      this.calls.push({ document, variables });
      if (document.includes('VersePageRows')) {
        const skip = (variables?.skip as number) ?? 0;
        const first = (variables?.first as number) ?? 100;
        return {
          data: { verses: this.rows.slice(skip, skip + first) } as unknown as T,
          meta: { block: { number: 1_000, hasIndexingErrors: false } },
        };
      }
      // legs / sums: scope to the requested ids
      const ids = new Set((variables?.ids as string[]) ?? []);
      const inScope = (verseId: string) => ids.size === 0 || ids.has(verseId);
      return {
        data: {
          verses: this.rows.filter((r) => inScope(r.verseId)),
          genesisParticipations: [
            { verseId: '1', payer: '0xa', depositer: '0xa', amount: String(2n * E) },
            { verseId: '2', payer: '0xb', depositer: '0xb', amount: String(1n * E) },
          ].filter((r) => inScope(r.verseId)),
          preorderParticipations: [],
          leveragedGenesisParticipations: [],
        } as unknown as T,
        meta: { block: { number: 1_000, hasIndexingErrors: false } },
      };
    }
  }

  const paged = (rows: ReturnType<typeof row>[]) => {
    const port = new PagePort(rows);
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    return { repo, port };
  };

  it('serves a fully-indexed page in ONE round trip using stored totals', async () => {
    const { repo, port } = paged([
      row('1', { genesis: 5n * E, leveraged: 1n * E, preorder: 2n * E, participants: 7 }),
      row('2', { genesis: 10n * E, leveraged: 0n, preorder: 0n, participants: 3 }),
    ]);
    const page = await repo.getVersePage(11155111, { stage: 'genesis' }, 2, 0);
    expect(page.status).toBe('ok');
    if (page.status !== 'ok') return;
    expect(page.data.verses[0]!.raised).toEqual({
      genesis: 5n * E,
      leveraged: 1n * E,
      leveragedDebt: 10n * E,
      preorder: 2n * E,
    });
    expect(page.data.verses[0]!.participantCount).toBe(7);
    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]!.document).toContain('totalGenesisFunds');
    expect(port.calls[0]!.document).toContain('totalLeveragedDebt');
  });

  it('falls back to scoped legs only for pre-totals rows', async () => {
    const { repo, port } = paged([row('1'), row('2'), row('3')]);
    const page = await repo.getVersePage(11155111, { stage: 'genesis' }, 2, 0);
    expect(page.status).toBe('ok');
    if (page.status !== 'ok') return;
    expect(page.data.verses.map((v) => String(v.verseId))).toEqual(['1', '2']);
    expect(page.data.hasMore).toBe(true);
    expect(page.data.verses[0]!.raised).toEqual({
      genesis: 2n * E,
      leveraged: 0n,
      leveragedDebt: null, // the legs carry no borrowed principal
      preorder: 0n,
    });
    expect(page.data.verses[0]!.participantCount).toBe(1);
    expect(page.data.verses[1]!.raised.genesis).toBe(1n * E);
    // verse window + scoped legs: two round trips, legs carry verseId_in
    expect(port.calls).toHaveLength(2);
    expect(port.calls[1]!.variables).toMatchObject({ ids: ['1', '2'] });
  });

  it('empty window returns an empty page without touching the legs', async () => {
    const { repo, port } = paged([row('1'), row('2')]);
    const page = await repo.getVersePage(11155111, {}, 10, 99);
    expect(page.status).toBe('ok');
    if (page.status !== 'ok') return;
    expect(page.data).toEqual({ chainId: 11155111, verses: [], hasMore: false });
    expect(port.calls).toHaveLength(1);
  });

  it('builds O(1) (field, id) keyset where clauses for desc/asc and validates order inputs', async () => {
    const { repo, port } = paged([]);

    await repo.getVersePage(11155111, { stage: 'genesis' }, 24, 99, {
      field: 'registeredAtTimestamp',
      direction: 'desc',
      cursor: { value: '1700000000', verseId: '42' },
    });
    expect(port.calls[0]!.variables).toEqual({
      first: 25,
      skip: 0,
      where: {
        and: [
          { stage: 'genesis' },
          {
            or: [
              { registeredAtTimestamp_lt: '1700000000' },
              {
                and: [{ registeredAtTimestamp: '1700000000' }, { id_lt: '11155111-42' }],
              },
            ],
          },
        ],
      },
    });

    await repo.getVersePage(11155111, {}, 24, 0, {
      field: 'endTime',
      direction: 'asc',
      cursor: { value: '1700000500', verseId: '10' },
    });
    expect(port.calls[1]!.variables).toEqual({
      first: 25,
      skip: 0,
      where: {
        or: [
          { endTime_gt: '1700000500' },
          { and: [{ endTime: '1700000500' }, { id_gt: '11155111-10' }] },
        ],
      },
    });

    const badField = await repo.getVersePage(11155111, {}, 24, 0, {
      field: 'verseId } injected {' as unknown as 'endTime',
      direction: 'asc',
    });
    expect(badField.status).toBe('unavailable');

    const badCursor = await repo.getVersePage(11155111, {}, 24, 0, {
      field: 'endTime',
      direction: 'asc',
      cursor: { value: 'not-a-number', verseId: '10' },
    });
    expect(badCursor.status).toBe('unavailable');
    expect(port.calls).toHaveLength(2);
  });

  it('getVaultAprStates requests first: 1000 and chunks >1000 vaults in parallel', async () => {
    const calls: Array<{ query: string; variables?: Record<string, unknown> }> = [];
    const port: GraphPort = {
      async query<T>(
        endpoint: string,
        query: string,
        variables?: Record<string, unknown>,
      ): Promise<GraphResponse<T>> {
        void endpoint;
        calls.push({ query, variables });
        const ids = (variables?.ids as string[]) ?? [];
        return {
          data: {
            vaults: ids.map((id) => ({
              id,
              verseId: '1',
              deployedAt: '1700000000',
              lastRate: '1000000000000000000',
              lastRateAt: '1700003600',
              startRate7d: '1000000000000000000',
              startRate14d: '1000000000000000000',
              startRate30d: '1000000000000000000',
            })),
          } as T,
          meta: { block: { number: 100, hasIndexingErrors: false } },
        };
      },
    };
    const repo = buildGraphRepository(port, (id) => resolveOutrunChain(id, ENV));
    const vaults = Array.from(
      { length: 1005 },
      (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`,
    );
    const res = await repo.getVaultAprStates(11155111, vaults);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data.size).toBe(1005);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.query).toContain('first: 1000');
  });

  it('getVerseVolumes paginates with id_gt keyset and parallel batches', async () => {
    const calls: Array<{ query: string; variables?: Record<string, unknown> }> = [];
    const port: GraphPort = {
      async query<T>(
        endpoint: string,
        query: string,
        variables?: Record<string, unknown>,
      ): Promise<GraphResponse<T>> {
        void endpoint;
        calls.push({ query, variables });
        const where = (variables?.where ?? {}) as { id_gt?: string; verseId_in?: string[] };
        if (!where.id_gt) {
          return {
            data: {
              verseHourDatas: Array.from({ length: 1000 }, (_, i) => ({
                id: `11155111-1-${String(i).padStart(6, '0')}`,
                verseId: '1',
                volumeUAsset: '1',
              })),
            } as T,
            meta: { block: { number: 100, hasIndexingErrors: false } },
          };
        }
        return {
          data: {
            verseHourDatas: [{ id: '11155111-1-999999', verseId: '1', volumeUAsset: '5' }],
          } as T,
          meta: { block: { number: 100, hasIndexingErrors: false } },
        };
      },
    };
    const repo = buildGraphRepository(port, (id) => resolveOutrunChain(id, ENV));
    const res = await repo.getVerseVolumes(11155111, [1n], 1700000000);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data.get('1')).toBe(1005n);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.query).toContain('orderBy: id');
    expect((calls[1]!.variables?.where as { id_gt?: string }).id_gt).toBe('11155111-1-000999');
  });

  it('getRaisedSums answers the omni sidecar and landed presence for an explicit verse set', async () => {
    const { repo } = paged([row('1'), row('2')]);
    const sidecar = await repo.getRaisedSums(11155111, [1n, 2n]);
    expect(sidecar.status).toBe('ok');
    if (sidecar.status !== 'ok') return;
    expect(sidecar.data.sums.get('1')).toEqual({
      genesis: 2n * E,
      leveraged: 0n,
      leveragedDebt: null,
      preorder: 0n,
    });
    expect(sidecar.data.sums.get('2')).toEqual({
      genesis: 1n * E,
      leveraged: 0n,
      leveragedDebt: null,
      preorder: 0n,
    });
    expect([...sidecar.data.present.keys()].sort()).toEqual(['1', '2']);
  });

  it('getRaisedSums carries the stored leveraged principal next to the interest', async () => {
    const { repo } = paged([
      row('1', { genesis: 5n * E, leveraged: 1n * E, preorder: 2n * E, participants: 7 }),
    ]);
    const sidecar = await repo.getRaisedSums(11155111, [1n]);
    expect(sidecar.status).toBe('ok');
    if (sidecar.status !== 'ok') return;
    expect(sidecar.data.sums.get('1')).toEqual({
      genesis: 5n * E,
      leveraged: 1n * E,
      leveragedDebt: 10n * E,
      preorder: 2n * E,
    });
  });

  it('getRaisedSums carries the governor and uAsset for the governance-scoped treasury read', async () => {
    const GOVERNOR = '0x00000000000000000000000000000000000000b2';
    const { repo, port } = paged([{ ...row('1'), governor: GOVERNOR }]);
    const sidecar = await repo.getRaisedSums(11155111, [1n]);
    expect(sidecar.status).toBe('ok');
    if (sidecar.status !== 'ok') return;
    // The governor and its uAsset ride the same governance-chain row so the live card can read
    // the balance there instead of the viewed (spoke) chain.
    expect(sidecar.data.governors?.get('1')).toBe(GOVERNOR);
    expect(sidecar.data.uAssets?.get('1')).toBe('0xuusd');
    expect(port.calls[0]!.document).toContain('governor');
    expect(port.calls[0]!.document).toContain('uAsset');
  });
});

describe('post-write refresh support (invalidateVerse / getIndexedBlock)', () => {
  it('getIndexedBlock reads the live index head off the port (uncached)', async () => {
    const { repo, port } = setup();
    expect(await repo.getIndexedBlock(11155111)).toBe(1_000);
    expect(port.calls).toBe(1);
    await repo.getIndexedBlock(11155111);
    expect(port.calls).toBe(2); // never served from the query cache
  });

  it('a failing meta read degrades to null (gate treats it as unknown)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { repo, port } = setup();
      port.failNext = true;
      expect(await repo.getIndexedBlock(11155111)).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('meta read failed');
    } finally {
      warn.mockRestore();
    }
  });

  it('invalidateVerse drops that verse’s detail entries — the next read is a cold fetch', async () => {
    const { repo, port } = setup();
    await repo.getVerseDetail(11155111, 1n);
    await repo.getVerseDetail(11155111, 1n);
    const warmCalls = port.calls;
    expect(warmCalls).toBeGreaterThan(0);
    repo.invalidateVerse(1n);
    await repo.getVerseDetail(11155111, 1n);
    expect(port.calls).toBeGreaterThan(warmCalls); // cache miss → fresh port round trip
  });

  it('other verses and list aggregates survive the invalidation', async () => {
    const { repo, port } = setup();
    await repo.getVerseDetail(11155111, 2n); // miss (no such verse) still caches ok(null)
    await repo.getVerseSummaries(11155111);
    const before = port.calls;
    repo.invalidateVerse(1n); // different verse
    await repo.getVerseDetail(11155111, 2n);
    await repo.getVerseSummaries(11155111);
    expect(port.calls).toBe(before); // both still served from cache
  });

  it('invalidation also clears verse seeds this process never materialized (restart leftover)', () => {
    const ns = 'test-graph-invalidate-seed';
    const seedFile = join(tmpdir(), 'outrun-dapp-swr', `${ns}.json`);
    rmSync(seedFile, { force: true });
    const key = (document: string, variables: string) =>
      `${ENV.SUBGRAPH_ENDPOINT_ETHEREUM_SEPOLIA}|${document}|${variables}`;
    const detail1 = key('query VerseDetail($id: BigInt!)', '{"id":"1"}');
    const legs1 = key('query VerseParticipationLegs($ids: [BigInt!])', '{"ids":["1"]}');
    const detail2 = key('query VerseDetail($id: BigInt!)', '{"id":"2"}');
    const sums2 = key('query VerseRaisedSums($ids: [BigInt!])', '{"ids":["2"]}');
    const listAgg = key('query VerseAggregates', '{}');
    for (const k of [detail1, legs1, detail2, sums2, listAgg]) writeSeed(ns, k, 0, { ok: true });

    // This instance's Map is empty (no read ever happened here) — exactly the restart state
    // where Map-borrowed seed deletion dropped nothing and a later cold start would serve
    // the pre-write value
    const repo = buildGraphRepository(
      new StubGraphPort(),
      (chainId) => resolveOutrunChain(chainId, ENV),
      60_000,
      () => 0,
      ns,
    );
    repo.invalidateVerse(1n);

    expect(readSeed(ns, detail1)).toBeNull();
    expect(readSeed(ns, legs1)).toBeNull();
    expect(readSeed(ns, detail2)).not.toBeNull(); // other verse survives
    expect(readSeed(ns, sums2)).not.toBeNull(); // other verse's sums survive
    expect(readSeed(ns, listAgg)).not.toBeNull(); // list aggregates keep their TTL
    rmSync(seedFile, { force: true });
  });

  it('invalidateVerse drops the pre-totals VerseParticipationLegs entry too (next read refetches legs)', async () => {
    const calls: Array<{ document: string; variables?: Record<string, unknown> }> = [];
    const nullTotalsRow = preTotalsVerseRow();
    const port: GraphPort = {
      async query<T>(_endpoint: string, document: string, variables?: Record<string, unknown>) {
        void variables;
        calls.push({ document, variables });
        const data = document.includes('VerseParticipationLegs')
          ? {
              genesisParticipations: [
                { verseId: '1', payer: '0xa', depositer: '0xa', amount: '1000000000000000000' },
              ],
              preorderParticipations: [],
              leveragedGenesisParticipations: [],
            }
          : { verses: [nullTotalsRow] };
        return {
          data: data as unknown as T,
          meta: { block: { number: 1_000, hasIndexingErrors: false } },
        };
      },
    };
    const repo = buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV));
    await repo.getVerseDetail(11155111, 1n); // detail point read + VerseParticipationLegs follow-up
    await repo.getVerseDetail(11155111, 1n); // both warm: no new calls
    const warm = calls.length;
    repo.invalidateVerse(1n);
    await repo.getVerseDetail(11155111, 1n);
    // Both the detail key and the legs key must be cold again — a surviving legs key would
    // answer the post-write read from pre-write participation rows for one TTL window
    expect(calls.length).toBe(warm + 2);
    expect(calls[calls.length - 1]!.document).toContain('VerseParticipationLegs');
  });
});

describe('⑤ list-path query shapes', () => {
  const build = (port: GraphPort, clock: () => number = () => 0) =>
    buildGraphRepository(port, (chainId) => resolveOutrunChain(chainId, ENV), 60_000, clock);

  it('a full CA query adds the Bytes address filter; a name query does not', async () => {
    const ca = new StubGraphPort();
    await build(ca).getVersePage(
      421614,
      { query: '0xAbC0000000000000000000000000000000000001' },
      24,
      0,
    );
    const caWhere = ca.requests[0]!.variables.where as { or: Array<Record<string, unknown>> };
    expect(
      caWhere.or.some((entry) => entry.memecoin === '0xabc0000000000000000000000000000000000001'),
    ).toBe(true);

    const name = new StubGraphPort();
    await build(name).getVersePage(421614, { query: 'moon' }, 24, 0);
    const nameWhere = name.requests[0]!.variables.where as { or: Array<Record<string, unknown>> };
    expect(nameWhere.or.some((entry) => 'memecoin' in entry)).toBe(false);
  });

  it('stored totals: the sibling read is one round trip without participation legs', async () => {
    const port = new StubGraphPort();
    const sums = await build(port).getRaisedSums(421614, [1n]);
    expect(sums.status).toBe('ok');
    expect(port.requests).toHaveLength(1);
    expect(port.requests[0]!.document).toContain('VerseRaisedSums(');
    expect(port.requests[0]!.document).not.toContain('genesisParticipations');
  });

  it('pre-totals rows: participation legs are fetched only for the missing ids', async () => {
    const port = {
      calls: 0,
      async query<T>(_endpoint: string, document: string): Promise<GraphResponse<T>> {
        (this as unknown as { calls: number }).calls += 1;
        if (document.includes('VerseRaisedSums(')) {
          return {
            data: {
              verses: [
                {
                  verseId: '1',
                  totalGenesisFunds: null,
                  totalLeveragedInterest: null,
                  totalLeveragedDebt: null,
                  totalPreorderFunds: null,
                },
                {
                  verseId: '2',
                  totalGenesisFunds: '5',
                  totalLeveragedInterest: '0',
                  totalLeveragedDebt: '0',
                  totalPreorderFunds: '0',
                },
              ],
            } as unknown as T,
            meta: { block: { number: 1, hasIndexingErrors: false } },
          };
        }
        return {
          data: {
            genesisParticipations: [{ verseId: '1', payer: '0xa', depositer: '0xa', amount: '7' }],
            preorderParticipations: [],
            leveragedGenesisParticipations: [],
          } as unknown as T,
          meta: { block: { number: 1, hasIndexingErrors: false } },
        };
      },
    } as GraphPort & { calls: number };
    const result = await build(port).getRaisedSums(421614, [1n, 2n]);
    expect(result.status).toBe('ok');
    expect(port.calls).toBe(2);
    if (result.status === 'ok') {
      expect(result.data.sums.get('1')!.genesis).toBe(7n);
      expect(result.data.sums.get('2')!.genesis).toBe(5n);
    }
  });

  it('presence read asks for ids only', async () => {
    const port = new StubGraphPort();
    const present = await build(port).getVersePresence(421614, [1n]);
    expect(present.status).toBe('ok');
    expect(port.requests[0]!.document).toContain('VersePresence');
    expect(port.requests[0]!.document).not.toContain('totalGenesisFunds');
  });

  it('reads the vault active-delegate aggregate only when a vault is supplied', async () => {
    const { repo, port } = setup();
    const withVault = await repo.getGovernanceStatus(421614, '0xGOv', '0xInc', 2n, '0xVAULT');
    expect(withVault.status).toBe('ok');
    if (withVault.status === 'ok') {
      expect(withVault.data).toEqual({
        finalized: false,
        proposalTotal: 2,
        proposalActive: 1,
        activeDelegates: 12,
      });
    }
    const query = port.requests[0]!;
    expect(query.document).toContain('vaultVoteStats(id: $vaultStatsId)');
    expect(query.variables.vaultStatsId).toBe('421614-0xvault-vote-stats');

    const withoutVault = await repo.getGovernanceStatus(421614, '0xGOv', '0xInc', 3n);
    expect(withoutVault.status).toBe('ok');
    if (withoutVault.status === 'ok') expect(withoutVault.data.activeDelegates).toBeNull();
    expect(port.requests[1]!.document).not.toContain('vaultVoteStats');
    expect(port.requests[1]!.variables).not.toHaveProperty('vaultStatsId');
  });

  it('invalidateLists drops the chain list cache so the next read refetches', async () => {
    const port = new StubGraphPort();
    let clock = 1_000_000;
    const repo = build(port, () => clock);
    clock += 1;
    await repo.getVersePage(421614, { stage: 'genesis' }, 24, 0);
    await repo.getVersePage(421614, { stage: 'genesis' }, 24, 0);
    expect(port.calls).toBe(1);
    await repo.getVersePoolPrices(421614, [1n]);
    const before = port.calls;
    repo.invalidateLists(421614);
    await repo.getVersePage(421614, { stage: 'genesis' }, 24, 0);
    await repo.getVersePoolPrices(421614, [1n]);
    expect(port.calls).toBe(before + 2);
  });

  // The documents a write actually moves, beyond the page rows: each pair warms the cache,
  // drops it, and proves the next read really goes back to the port (no TTL luck).
  it('invalidateLists drops the settlement- and swap-driven documents too', async () => {
    const port = new StubGraphPort();
    let clock = 1_000_000;
    const repo = build(port, () => clock);
    clock += 1;
    const warm = async () => {
      // Argument-less documents: the prefix must stop at the name (an entry with `(` matches
      // no key at all, which is how the aggregates flush silently stopped working).
      await repo.getVerseSummaries(421614);
      await repo.getDeployedVerseIds(421614);
      await repo.getGovernanceStatus(421614, '0xgov', '0xinc', 1n);
      await repo.getPoolLpFeesSince(421614, ['0xcur'], 1_700_000_000);
      await repo.getVerseUnlockedAt(421614, 5n);
    };
    await warm();
    const before = port.calls;
    await warm();
    expect(port.calls).toBe(before); // all served from cache

    repo.invalidateLists(421614);
    await warm();
    expect(port.calls).toBeGreaterThan(before);
  });

  it('invalidateVerse drops the stage-change log, leaving another verse’s entry alone', async () => {
    const port = new StubGraphPort();
    let clock = 1_000_000;
    const repo = build(port, () => clock);
    clock += 1;
    const warm = async (verseId: bigint) => repo.getVerseUnlockedAt(421614, verseId);
    await warm(5n);
    await warm(6n);
    const before = port.calls;

    repo.invalidateVerse(5n);
    await warm(5n);
    expect(port.calls).toBe(before + 1); // this verse refetched
    await warm(6n);
    expect(port.calls).toBe(before + 1); // the other verse stayed warm
  });

  it('traverses (orderField, id) keyset pages without duplicates or skips and handles numericTieBreak', async () => {
    const dataset = [
      { verseId: '8', registeredAtTimestamp: '100', id: '421614-8' },
      { verseId: '9', registeredAtTimestamp: '100', id: '421614-9' },
      { verseId: '10', registeredAtTimestamp: '100', id: '421614-10' },
      { verseId: '11', registeredAtTimestamp: '200', id: '421614-11' },
      { verseId: '12', registeredAtTimestamp: '300', id: '421614-12' },
    ].map((row) => ({
      ...row,
      name: `V${row.verseId}`,
      symbol: `V${row.verseId}`,
      description: '',
      stage: 'Genesis',
      flashGenesis: false,
      uAsset: '0x0000000000000000000000000000000000000001',
      memecoin: null,
      pol: null,
      yieldVault: null,
      governor: null,
      incentivizer: null,
      endTime: '1700000000',
      unlockTime: '1700000000',
      omnichainIds: [421614],
      communities: [],
      totalGenesisFunds: '0',
      totalLeveragedInterest: '0',
      totalLeveragedDebt: '0',
      totalPreorderFunds: '0',
      participantCount: 0,
    }));

    const matchesClause = (
      row: (typeof dataset)[number],
      clause: Record<string, unknown>,
    ): boolean => {
      if (Array.isArray(clause.and)) {
        return clause.and.every((sub) => matchesClause(row, sub as Record<string, unknown>));
      }
      if (Array.isArray(clause.or)) {
        return clause.or.some((sub) => matchesClause(row, sub as Record<string, unknown>));
      }
      for (const [key, value] of Object.entries(clause)) {
        if (key === 'registeredAtTimestamp') {
          if (row.registeredAtTimestamp !== String(value)) return false;
        } else if (key === 'registeredAtTimestamp_gt') {
          if (BigInt(row.registeredAtTimestamp) <= BigInt(String(value))) return false;
        } else if (key === 'registeredAtTimestamp_lt') {
          if (BigInt(row.registeredAtTimestamp) >= BigInt(String(value))) return false;
        } else if (key === 'id_gt') {
          if (!(row.id > String(value))) return false;
        } else if (key === 'id_lt') {
          if (!(row.id < String(value))) return false;
        }
      }
      return true;
    };

    const port: GraphPort = {
      async query<T>(_endpoint: string, doc: string, vars?: Record<string, unknown>) {
        const dir = doc.includes('orderDirection: asc') ? 1 : -1;
        const where = (vars?.where as Record<string, unknown> | undefined) ?? {};
        const first = Number(vars?.first ?? 100);
        const filtered = dataset
          .filter((row) => matchesClause(row, where))
          .sort((a, b) => {
            const ta = BigInt(a.registeredAtTimestamp);
            const tb = BigInt(b.registeredAtTimestamp);
            if (ta !== tb) return (ta < tb ? -1 : 1) * dir;
            return a.id === b.id ? 0 : (a.id < b.id ? -1 : 1) * dir;
          })
          .slice(0, first);
        return {
          data: { verses: filtered } as T,
          meta: { block: { number: 1, hasIndexingErrors: false } },
        };
      },
    };
    const repo = build(port);

    const invalid = await repo.getVersePage(421614, {}, 2, 0, {
      field: 'registeredAtTimestamp',
      direction: 'sideways' as 'asc',
    });
    expect(invalid.status).toBe('unavailable');

    const collected: string[] = [];
    let cursor: { value: string; verseId: string } | undefined;
    for (let i = 0; i < 5; i += 1) {
      const page = await repo.getVersePage(421614, {}, 2, 0, {
        field: 'registeredAtTimestamp',
        direction: 'asc',
        cursor,
      });
      expect(page.status).toBe('ok');
      if (page.status !== 'ok') break;
      collected.push(...page.data.verses.map((v) => String(v.verseId)));
      if (!page.data.hasMore) break;
      const last = page.data.verses.at(-1)!;
      cursor = { value: String(last.registeredAt), verseId: String(last.verseId) };
    }
    expect(collected).toHaveLength(5);
    expect(new Set(collected).size).toBe(5);

    const numericAsc = await repo.getVersePage(421614, {}, 2, 0, {
      field: 'registeredAtTimestamp',
      direction: 'asc',
      cursor: { value: '100', verseId: '9', numericTieBreak: true },
    });
    expect(numericAsc.status).toBe('ok');
    if (numericAsc.status === 'ok') {
      expect(numericAsc.data.verses.map((v) => String(v.verseId))).toEqual(['10', '11']);
      expect(numericAsc.data.hasMore).toBe(true);
    }

    const numericDesc = await repo.getVersePage(421614, {}, 2, 0, {
      field: 'registeredAtTimestamp',
      direction: 'desc',
      cursor: { value: '100', verseId: '10', numericTieBreak: true },
    });
    expect(numericDesc.status).toBe('ok');
    if (numericDesc.status === 'ok') {
      expect(numericDesc.data.verses.map((v) => String(v.verseId))).toEqual(['9', '8']);
      expect(numericDesc.data.hasMore).toBe(false);
    }
  });
});
