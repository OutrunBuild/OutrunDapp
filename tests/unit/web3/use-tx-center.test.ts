// @vitest-environment jsdom
// Post-write refresh gate (use-tx-center): a confirmed write that declares a verse scope must
// converge that verse's server data exactly once, carrying the write's own hash. A run that a
// later reset() abandoned must NOT refresh — its lastHashRef still points at an earlier write,
// so firing would invalidate + prime against the wrong block and re-cache pre-write numbers
// (the stale-numbers class write-refresh-core.ts:11-18 describes). Both directions are silent
// in every other suite: the component tests replace this module with a stub. The negative
// controls pin the gate's other two conjuncts: a non-confirmed outcome and a scope-less spec
// refresh nothing (the executor's "omit writeScope = no server refresh" contract).
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import type { Hex } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetTxActivityStoreForTest,
  useTxActivity,
} from '../../../components/global/tx-activity';
import { useTxCenter, type WriteFlow } from '../../../components/global/use-tx-center';
import {
  TX_ACTIVITY_JOURNAL_KEY,
  type TxActivityRecord,
} from '../../../lib/web3/tx-activity-journal';
import type { ExecDeps, WriteOutcome, WriteSpec } from '../../../lib/web3/tx-executor';

const H = vi.hoisted(() => ({
  EOA: '0x1111111111111111111111111111111111111111',
  TARGET: '0x2222222222222222222222222222222222222222',
  HASH_FIRST: `0x${'ab'.repeat(32)}`,
  runDirect: vi.fn(),
  refreshFetch: vi.fn(),
  notifyVerseWrite: vi.fn(),
  routerRefresh: vi.fn(),
  provider: { request: vi.fn() },
}));

vi.mock('@privy-io/react-auth', () => ({
  // A Privy wallet makes the hook route as 'embedded' (no external unlock gate, no 5792 probe).
  useWallets: () => ({ wallets: [{ address: H.EOA, walletClientType: 'privy' }] }),
  useSign7702Authorization: () => ({ signAuthorization: vi.fn() }),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: H.routerRefresh }) }));

vi.mock('../../../lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => H.provider,
  useActiveEip1193Provider: () => H.provider,
  isWeb3Configured: () => true,
}));

vi.mock('../../../components/global/verse-write-signal', () => ({
  notifyVerseWrite: H.notifyVerseWrite,
}));

vi.mock('../../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    address: H.EOA,
    dispatchAccount: vi.fn(),
    reportProviderLimitation: vi.fn(),
  }),
}));

// The 5792 capability probe rides the page chain; the embedded route never reaches it.
vi.mock('../../../components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: 11155111, setPageChain: vi.fn() }),
}));

// Only the wallet send is replaced; the rest of the executor (route table, types) stays real.
vi.mock('../../../lib/web3/tx-executor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/web3/tx-executor')>();
  return { ...actual, runDirect: H.runDirect };
});

// Pin the build branch: the suite always exercises useTxCenter's real implementation, never a no-op harness.

function writeSpec(overrides: Partial<WriteSpec> = {}): WriteSpec {
  return {
    review: {
      chainId: 11155111,
      account: H.EOA,
      targetContract: H.TARGET,
      functionName: 'claim',
      inputs: '',
      minOutput: '—',
      fee: '',
      gasPayer: '',
      authorizationChange: '',
      estimatedGas: '',
      nativeBalance: '',
    },
    expectedChainId: 11155111,
    batchCallData: '0x',
    quoteId: 'unit-refresh-gate',
    minOutput: '—',
    slippageBps: 0,
    deadline: 0,
    manifestVersion: 'v1-rc',
    direct: { to: H.TARGET as Hex, data: '0x' },
    writeScope: { kind: 'verse', chainId: 11155111, verseId: '21' },
    ...overrides,
  };
}

/** Invalidate + prime must land before the re-render, or the page replays warm pre-write data. */
function expectRefreshBeforeReRender(): void {
  expect(H.refreshFetch.mock.invocationCallOrder[0]).toBeLessThan(
    H.routerRefresh.mock.invocationCallOrder[0],
  );
}

/** The refresh route body of the most recent POST (the fetch that replaced the bound action). */
function lastRefreshBody(): unknown {
  const call = H.refreshFetch.mock.calls.at(-1);
  if (!call) return undefined;
  return JSON.parse((call[1] as RequestInit).body as string);
}

function renderFlow(): () => WriteFlow {
  let flow: WriteFlow | null = null;
  function Harness(): null {
    flow = useTxCenter();
    return null;
  }
  render(createElement(Harness));
  return () => {
    if (!flow) throw new Error('outrun: use-tx-center harness never rendered');
    return flow;
  };
}

describe('use-tx-center post-write refresh gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem(TX_ACTIVITY_JOURNAL_KEY);
    __resetTxActivityStoreForTest();
    H.refreshFetch.mockImplementation(async () => ({ ok: true }));
    vi.stubGlobal('fetch', H.refreshFetch);
    H.runDirect.mockImplementation(
      async (_spec: WriteSpec, deps: ExecDeps): Promise<WriteOutcome> => {
        deps.dispatch({ type: 'tx-signed', hash: H.HASH_FIRST });
        return 'confirmed';
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('converges the verse scope once, carrying the write hash, on a confirmed outcome', async () => {
    const flow = renderFlow();

    await act(async () => {
      await flow().executeSession(writeSpec());
    });

    await waitFor(() => expect(H.refreshFetch).toHaveBeenCalledTimes(1));
    expect(H.refreshFetch.mock.calls[0]?.[0]).toBe('/api/verse-write-refresh');
    expect(lastRefreshBody()).toEqual({
      chainId: 11155111,
      verseId: '21',
      txHash: H.HASH_FIRST,
    });
    // The client-side twin fires in the same gate, and the re-render rides the refresh
    // (invalidate + prime BEFORE router.refresh — the reverse order replays warm pre-write data).
    expect(H.notifyVerseWrite).toHaveBeenCalledTimes(1);
    expect(H.notifyVerseWrite).toHaveBeenCalledWith({
      chainId: 11155111,
      verseId: '21',
      txHash: H.HASH_FIRST,
    });
    await waitFor(() => expect(H.routerRefresh).toHaveBeenCalledTimes(1));
    expectRefreshBeforeReRender();
  });

  it('does not reuse a previous run hash when this run dispatches no hash', async () => {
    const flow = renderFlow();
    H.runDirect.mockImplementation(async (_spec: WriteSpec, deps: ExecDeps) => {
      deps.dispatch({ type: 'tx-signed', hash: H.HASH_FIRST });
      return 'confirmed';
    });

    await act(async () => {
      await flow().executeSession(writeSpec());
    });
    await waitFor(() => expect(H.notifyVerseWrite).toHaveBeenCalledTimes(1));
    expect(H.notifyVerseWrite).toHaveBeenLastCalledWith({
      chainId: 11155111,
      verseId: '21',
      txHash: H.HASH_FIRST,
    });

    // Second run: the wallet omits a transaction hash (5792 bundle without receipts). The
    // previous run's hash must not leak into this run's signal or server gate.
    H.notifyVerseWrite.mockClear();
    H.refreshFetch.mockClear();
    H.runDirect.mockImplementation(async (): Promise<WriteOutcome> => 'confirmed');
    await act(async () => {
      flow().reset();
      await flow().executeSession(writeSpec());
    });

    await waitFor(() => expect(H.notifyVerseWrite).toHaveBeenCalledTimes(1));
    expect(H.notifyVerseWrite).toHaveBeenLastCalledWith({
      chainId: 11155111,
      verseId: '21',
    });
    await waitFor(() => expect(H.refreshFetch).toHaveBeenCalledTimes(1));
    expect(lastRefreshBody()).toEqual({
      chainId: 11155111,
      verseId: '21',
    });
  });

  it('refreshes nothing for an abandoned run (reset bumps the generation mid-flight)', async () => {
    const flow = renderFlow();

    // Run 1 lands: this seeds lastHashRef with the hash a stale refresh would wrongly reuse.
    await act(async () => {
      await flow().executeSession(writeSpec());
    });
    await waitFor(() => expect(H.refreshFetch).toHaveBeenCalledTimes(1));

    let settle: (outcome: WriteOutcome) => void = () => undefined;
    H.runDirect.mockImplementation(
      () =>
        new Promise<WriteOutcome>((resolve) => {
          settle = resolve;
        }),
    );

    let abandoned: Promise<WriteOutcome> = Promise.resolve('failed');
    await act(async () => {
      abandoned = flow().executeSession(writeSpec());
      // The synchronous part of run() already captured the generation at this point.
      flow().reset();
      settle('confirmed');
      await abandoned;
    });

    // The settled outcome still goes back to the caller…
    await expect(abandoned).resolves.toBe('confirmed');
    // …but the central refresh does not fire on it: one call total, from run 1 only.
    expect(H.refreshFetch).toHaveBeenCalledTimes(1);
    expect(H.refreshFetch.mock.calls[0]?.[0]).toBe('/api/verse-write-refresh');
    expect(lastRefreshBody()).toEqual({
      chainId: 11155111,
      verseId: '21',
      txHash: H.HASH_FIRST,
    });
    expect(H.notifyVerseWrite).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(H.routerRefresh).toHaveBeenCalledTimes(1));
    expectRefreshBeforeReRender();
  });

  it('refreshes nothing when the outcome is not confirmed (negative control on the conjunct)', async () => {
    const flow = renderFlow();
    H.runDirect.mockImplementation(async (): Promise<WriteOutcome> => 'cancelled');

    await act(async () => {
      await flow().executeSession(writeSpec());
    });
    await waitFor(() => expect(H.runDirect).toHaveBeenCalledTimes(1));
    // Flush the refresh chain before counting: a broadened gate would still fire here.
    await act(async () => {});

    expect(H.refreshFetch).not.toHaveBeenCalled();
    expect(H.notifyVerseWrite).not.toHaveBeenCalled();
    expect(H.routerRefresh).not.toHaveBeenCalled();
  });

  it('refreshes nothing when the spec declares no writeScope (omit = no server refresh)', async () => {
    const flow = renderFlow();
    const scopeless = writeSpec({ writeScope: undefined });

    await act(async () => {
      await flow().executeSession(scopeless);
    });
    await waitFor(() => expect(H.runDirect).toHaveBeenCalledTimes(1));
    await act(async () => {});

    expect(H.refreshFetch).not.toHaveBeenCalled();
    expect(H.notifyVerseWrite).not.toHaveBeenCalled();
    expect(H.routerRefresh).not.toHaveBeenCalled();
  });

  it('notifies client probes with the write chain and hash for a portfolio write (no server refresh)', async () => {
    const flow = renderFlow();
    const portfolio = writeSpec({
      writeScope: { kind: 'portfolio', chainId: 11155111 },
    });

    await act(async () => {
      await flow().executeSession(portfolio);
    });

    await waitFor(() => expect(H.notifyVerseWrite).toHaveBeenCalledTimes(1));
    expect(H.notifyVerseWrite).toHaveBeenCalledWith({
      chainId: 11155111,
      txHash: H.HASH_FIRST,
    });
    expect(H.refreshFetch).not.toHaveBeenCalled();
    expect(H.routerRefresh).not.toHaveBeenCalled();
  });

  it('carries the stage-only hint so the refresh gates on the served stage, not the graph index', async () => {
    const flow = renderFlow();
    const advance = writeSpec({
      writeScope: { kind: 'verse', chainId: 11155111, verseId: '21', stageOnly: 'locked' },
    });

    await act(async () => {
      await flow().executeSession(advance);
    });

    await waitFor(() => expect(H.refreshFetch).toHaveBeenCalledTimes(1));
    expect(lastRefreshBody()).toEqual({
      chainId: 11155111,
      verseId: '21',
      txHash: H.HASH_FIRST,
      stageOnly: 'locked',
    });
    await waitFor(() => expect(H.routerRefresh).toHaveBeenCalledTimes(1));
    expectRefreshBeforeReRender();
  });

  it('records confirmed and failed writes in tx-activity and discards pre-broadcast rejections', async () => {
    let activity: readonly TxActivityRecord[] = [];
    let flow: WriteFlow | null = null;
    function Harness(): null {
      flow = useTxCenter();
      activity = useTxActivity(H.EOA);
      return null;
    }
    render(createElement(Harness));

    // 1. Confirmed write with hash
    H.runDirect.mockImplementationOnce(async (_spec: WriteSpec, deps: ExecDeps) => {
      deps.dispatch({ type: 'tx-signed', hash: H.HASH_FIRST });
      deps.dispatch({ type: 'receipt-success', hash: H.HASH_FIRST });
      return 'confirmed';
    });
    await act(async () => {
      await flow!.executeSession(writeSpec());
    });
    expect(activity).toHaveLength(1);
    expect(activity[0]?.status).toBe('confirmed');
    expect(activity[0]?.txHash).toBe(H.HASH_FIRST);
    expect(activity[0]?.action).toBe('faucet-claim');

    // 2. Pre-broadcast user rejection is discarded rather than stored as a failure
    H.runDirect.mockImplementationOnce(async (_spec: WriteSpec, deps: ExecDeps) => {
      deps.dispatch({ type: 'user-rejected' });
      return 'cancelled';
    });
    await act(async () => {
      flow!.reset();
      await flow!.executeSession(writeSpec());
    });
    expect(activity).toHaveLength(1);

    // 3. Reverted write records failed status + errorKind + hash
    H.runDirect.mockImplementationOnce(async (_spec: WriteSpec, deps: ExecDeps) => {
      deps.dispatch({ type: 'tx-signed', hash: H.HASH_FIRST });
      deps.dispatch({ type: 'tx-reverted', kind: 'reverted', hash: H.HASH_FIRST });
      return 'failed';
    });
    await act(async () => {
      flow!.reset();
      await flow!.executeSession(writeSpec());
    });
    expect(activity).toHaveLength(2);
    expect(activity[0]?.status).toBe('failed');
    expect(activity[0]?.errorKind).toBe('reverted');
    expect(activity[0]?.txHash).toBe(H.HASH_FIRST);
  });
});
