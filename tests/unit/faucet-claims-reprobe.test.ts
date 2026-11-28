// @vitest-environment jsdom
// FaucetClaims post-claim re-probe timing (regression: rows stuck on Ready after a claim).
// The touched-row re-read must fire from onOutcome('confirmed') — after the receipt — not
// from startClaim's finally: for embedded wallets request() resolves at staging (before the
// signature), so a finally-side probe reads pre-claim storage and nothing re-reads after the
// claim lands. The mocked request mirrors those staging semantics (resolves immediately,
// hands the options back), and the test drives the outcome callback the way the confirm
// dialog's execute does.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Faucet, Locale } from '@/lib/data/site-data';
import { FaucetClaims } from '../../components/faucet/faucet-claims';

const EOA = '0x00000000000000000000000000000000000000cc';
const ZERO_SLOT = '0x0000000000000000000000000000000000000000000000000000000000000000';

const state = vi.hoisted(() => ({
  storageFails: false,
  lastClaimedSec: 0n,
  probeReads: 0,
  capturedOutcome: null as ((outcome: string) => void) | null,
  tx: {
    active: false,
    display: 'idle' as string,
    reviewing: false,
    running: false,
    context: { txHash: null, review: null, errorKind: undefined as string | undefined },
    reset: () => undefined,
    executeDirect: vi.fn(),
  },
}));

vi.mock('@/components/global/tx-confirm-dialog', () => ({
  // Only request() matters here and only for its resolve timing; the dialog shell never
  // opens in these suites.
  TxConfirmDialog: () => null,
  useTxConfirm: () => ({
    open: false,
    preparing: false,
    pendingSpec: null,
    gasQuote: {
      ready: false,
      settled: false,
      wallet: null,
      invalid: false,
      rowValue: '—',
      rowUsd: null,
    },
    gasEditing: false,
    request: async (_spec: unknown, options?: { onOutcome?: (outcome: string) => void }) => {
      state.capturedOutcome = options?.onOutcome ?? null;
      return undefined;
    },
    enterGas: () => undefined,
    leaveGas: () => undefined,
    execute: async () => undefined,
    reset: () => undefined,
    running: false,
    invalid: false,
    gasFailed: false,
  }),
}));

vi.mock('viem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem')>();
  return {
    ...actual,
    // FaucetClaims probes lastClaimed via client.getStorageAt; the mounted swap dialog's
    // readContract reads fail into its own silent degrade.
    createPublicClient: (() => ({
      getStorageAt: async () => {
        state.probeReads += 1;
        if (state.storageFails) throw new Error('storage read failed');
        return state.lastClaimedSec === 0n ? ZERO_SLOT : `0x${state.lastClaimedSec.toString(16)}`;
      },
    })) as unknown as typeof actual.createPublicClient,
  };
});

vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => ({
    getStorageAt: async () => {
      state.probeReads += 1;
      if (state.storageFails) throw new Error('storage read failed');
      return state.lastClaimedSec === 0n ? ZERO_SLOT : `0x${state.lastClaimedSec.toString(16)}`;
    },
  }),
}));

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: EOA,
    switchChainAction: () => undefined,
    connectAction: () => undefined,
  }),
}));

// The probe's chain scope is the page chain (execution twin); the wallet follows silently.
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: 11155111, setPageChain: vi.fn() }),
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => state.tx,
  useClearOnConfirmed: () => undefined,
}));

vi.mock('@/components/global/use-psm-swap', () => ({
  usePsmSwap: () => ({
    center: {
      source: 'real',
      connected: true,
      address: EOA,
      chainId: 11155111,
      chainSupported: true,
    },
    connected: true,
    toggle: () => undefined,
    tx: state.tx,
    executionReady: true,
    start: vi.fn(),
    resolving: false,
    resolveFailed: false,
    walletUnsupported: false,
    executionFailed: false,
    confirm: {
      open: false,
      preparing: false,
      pendingSpec: null,
      running: false,
      invalid: false,
      gasEditing: false,
      gasQuote: {
        ready: false,
        settled: false,
        wallet: null,
        invalid: false,
        rowValue: '—',
        rowUsd: null,
      },
      enterGas: () => undefined,
      leaveGas: () => undefined,
      request: async () => undefined,
      execute: async () => undefined,
      reset: () => undefined,
    },
  }),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => undefined }),
  useActiveEip1193Provider: () => null,
}));

vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));

const FAUCET: Faucet = {
  chainId: 11155111,
  chainName: 'Ethereum Sepolia',
  tokens: [
    { symbol: 'USDC', name: 'Mock USDC', dailyLimit: 1_000_000, cooldownRemainingMs: null },
    { symbol: 'sUSDS', name: 'Mock sUSDS', dailyLimit: 1_000_000, cooldownRemainingMs: null },
    { symbol: 'aUSDC', name: 'Mock aUSDC', dailyLimit: 1_000_000, cooldownRemainingMs: null },
  ],
  swap: {
    uAssetSymbol: 'UUSD',
    reserveSymbol: 'USDC',
    feeIn: 0.001,
    feeOut: 0.001,
    feeInWad: '1000000000000000',
    feeOutWad: '1000000000000000',
    headroom: 999,
    myUAsset: 50,
    myReserve: 120,
  },
};

function renderClaims() {
  render(createElement(FaucetClaims, { locale: 'en' as Locale, faucet: FAUCET }));
}

const claimButtons = () => screen.getAllByRole('button', { name: 'Claim' }) as HTMLButtonElement[];

/** Drive the write to its settlement the way the confirm dialog's execute does. */
async function settle(outcome: string) {
  await act(async () => {
    state.capturedOutcome?.(outcome);
  });
}

beforeEach(() => {
  state.storageFails = false;
  state.lastClaimedSec = 0n;
  state.probeReads = 0;
  state.capturedOutcome = null;
});

afterEach(() => {
  cleanup();
});

describe('FaucetClaims post-claim re-probe timing', () => {
  it('re-reads only the touched row after the confirmed outcome — never at staging', async () => {
    renderClaims(); // never claimed → three Ready rows after the initial full probe
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3));
    expect(state.probeReads).toBe(3);

    fireEvent.click(claimButtons()[0]!);
    // request() has resolved (staging): the outcome callback is captured, but no re-probe
    // may have run yet — the claim has not landed.
    await waitFor(() => expect(state.capturedOutcome).not.toBeNull());
    expect(state.probeReads).toBe(3);

    state.lastClaimedSec = BigInt(Math.floor(Date.now() / 1000));
    await settle('confirmed');
    // Exactly one more storage read (the touched row) flips it to a countdown; the
    // untouched rows keep Ready without a flash.
    await waitFor(() => expect(state.probeReads).toBe(4));
    await waitFor(() => expect(screen.getByText(/Ready in 2[34]h/)).toBeDefined());
    expect(screen.getAllByText('Ready')).toHaveLength(2);
  });

  it('a cancelled outcome leaves the rows untouched (no re-probe)', async () => {
    renderClaims();
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3));
    expect(state.probeReads).toBe(3);

    fireEvent.click(claimButtons()[0]!);
    await waitFor(() => expect(state.capturedOutcome).not.toBeNull());
    await settle('cancelled');
    expect(state.probeReads).toBe(3);
    expect(screen.getAllByText('Ready')).toHaveLength(3);
  });

  it('a failed post-claim re-probe never overwrites the landed value (no degrade flag)', async () => {
    renderClaims();
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3));

    state.storageFails = true;
    fireEvent.click(claimButtons()[0]!);
    await waitFor(() => expect(state.capturedOutcome).not.toBeNull());
    await settle('confirmed');
    // The re-probe ran and failed: the row keeps its landed value and the degrade flag
    // must not surface over it.
    await waitFor(() => expect(state.probeReads).toBe(4));
    expect(screen.getAllByText('Ready')).toHaveLength(3);
    expect(screen.queryByText('Failed to read claim status.')).toBeNull();
  });
});
