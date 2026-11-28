// @vitest-environment jsdom
// Confirm-window routing: external wallets keep their own confirmation (direct execute),
// embedded wallets stage a review; the staged spec is released by Confirm and cleared when
// the flow confirms. These are the silent-failure directions — a wrong route either skips
// the review Privy cannot show or executes on a shadow tx center.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { createElement, Fragment, useMemo } from 'react';
import type { Hex } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  confirmRoute,
  TX_FEE_FALLBACK_MS,
  TxConfirmDialog,
  useTxConfirm,
  type TxConfirmFlow,
} from '../../../components/global/tx-confirm-dialog';
import { getCopy } from '../../../components/global/copy';
import type { WriteFlow } from '../../../components/global/use-tx-center';
import { INITIAL_TX_CONTEXT } from '../../../lib/web3/tx-center';
import type { WriteSpec } from '../../../lib/web3/tx-executor';

const H = vi.hoisted(() => ({
  address: '0x1111111111111111111111111111111111111111',
  executeSession: vi.fn(async (_spec: WriteSpec) => 'confirmed' as const),
  executeDirect: vi.fn(async (_spec: WriteSpec) => 'confirmed' as const),
  reset: vi.fn(),
  chainHex: '0x61',
  // What the gas-quote mock reports; a test flips it to model a quote still in flight.
  gas: { ready: true, settled: true },
}));

vi.mock('@privy-io/react-auth', () => ({
  useWallets: () => ({ wallets: [] }),
  useSign7702Authorization: () => ({ signAuthorization: vi.fn() }),
}));

vi.mock('../../../lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => ({
    request: async () => H.chainHex,
  }),
  useActiveEip1193Provider: () => ({
    request: async () => H.chainHex,
  }),
}));

vi.mock('../../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({ connected: true, address: H.address }),
}));

vi.mock('../../../components/global/use-gas-quote', () => ({
  useGasQuote: () => ({
    ready: H.gas.ready,
    settled: H.gas.settled,
    wallet: 'embedded' as const,
    invalid: false,
    options: [],
    mode: 'market' as const,
    select: vi.fn(),
    rowValue: '0.001 BNB',
    rowUsd: null,
    symbol: 'BNB',
    customOpen: false,
    toggleCustom: vi.fn(),
    baseGwei: '',
    tipGwei: '',
    setBase: vi.fn(),
    setTip: vi.fn(),
    baseInvalid: false,
    tipInvalid: false,
    baseHint: '',
    tipHint: '',
    customFee: '—',
    feeLabel: '',
    customLabel: '',
    baseLabel: '',
    tipLabel: '',
    doneLabel: '',
    gweiUnit: 'GWEI',
  }),
  sanitizeGwei: (value: string) => value,
}));

const EOA = H.address as Hex;
const KERNEL = '0x2222222222222222222222222222222222222222' as Hex;

// One window per test: a body case that looks a button or a row up by name must not see the
// previous case's window.
afterEach(cleanup);

function spec(overrides: Partial<WriteSpec> = {}): WriteSpec {
  return {
    account: EOA,
    kernel: KERNEL,
    expectedChainId: 97,
    batchCallData: '0x1234',
    quoteId: 'test',
    minOutput: '—',
    slippageBps: 0,
    // 0 = the flow declared no validity (direct claims); see the validity suite below.
    deadline: 0,
    manifestVersion: 'test',
    ...overrides,
  };
}

function txFlow(kind: 'embedded' | 'external', display: 'idle' | 'confirmed'): WriteFlow {
  return {
    context: INITIAL_TX_CONTEXT,
    display,
    reviewing: false,
    active: false,
    executeDirect: H.executeDirect,
    executeSession: H.executeSession,
    previewAuthorization: async () => null,
    reset: H.reset,
    running: false,
    walletKind: kind,
  };
}

function Harness({
  kind,
  display,
  sink,
}: {
  kind: 'embedded' | 'external';
  display: 'idle' | 'confirmed';
  sink: { current: TxConfirmFlow | null };
}) {
  // The tx flow is a fresh object per render; the hook must not create its own state.
  const tx = useMemo(() => txFlow(kind, display), [kind, display]);
  const flow = useTxConfirm('en', tx);
  sink.current = flow;
  return null;
}

function mount(kind: 'embedded' | 'external', display: 'idle' | 'confirmed' = 'idle') {
  const sink: { current: TxConfirmFlow | null } = { current: null };
  const view = render(createElement(Harness, { kind, display, sink }));
  return {
    view,
    sink,
    get flow(): TxConfirmFlow {
      return sink.current as TxConfirmFlow;
    },
  };
}

describe('confirmRoute', () => {
  it('sends external wallets straight to their own confirmation', () => {
    expect(confirmRoute('external')).toBe('direct');
    expect(confirmRoute('embedded')).toBe('confirm');
    expect(confirmRoute('unknown')).toBe('confirm');
  });
});

describe('useTxConfirm routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    H.gas.ready = true;
    H.gas.settled = true;
  });

  it('opens the review the moment the write is staged — it never waits for the gas quote', async () => {
    // A slow RPC used to hold the card back for up to four seconds while the form sat there
    // with a greyed button. The fee row now holds its own place instead (see the body suite).
    H.gas.ready = false;
    H.gas.settled = false;
    const harness = mount('embedded');
    await act(async () => {
      await harness.flow.request(spec());
    });
    expect(harness.flow.open).toBe(true);
    expect(harness.flow.preparing).toBe(false);
  });

  it('executes immediately for external wallets and never opens the review', async () => {
    const harness = mount('external');
    await act(async () => {
      await harness.flow.request(spec());
    });
    expect(H.executeSession).toHaveBeenCalledTimes(1);
    expect(harness.flow.open).toBe(false);
    expect(harness.flow.pendingSpec).toBeNull();
  });

  it('stages embedded writes and executes only on Confirm', async () => {
    const harness = mount('embedded');
    await act(async () => {
      await harness.flow.request(spec());
    });
    await waitFor(() => expect(harness.flow.open).toBe(true));
    expect(H.executeSession).not.toHaveBeenCalled();
    expect(harness.flow.pendingSpec).not.toBeNull();

    await act(async () => {
      await harness.flow.execute();
    });
    expect(H.executeSession).toHaveBeenCalledTimes(1);
  });

  it('clears the staged spec once the flow confirms', async () => {
    const harness = mount('embedded');
    await act(async () => {
      await harness.flow.request(spec());
    });
    await waitFor(() => expect(harness.flow.open).toBe(true));

    harness.view.rerender(
      createElement(Harness, {
        kind: 'embedded',
        display: 'confirmed',
        sink: harness.sink,
      }),
    );
    await waitFor(() => expect(harness.flow.open).toBe(false));
    expect(harness.flow.pendingSpec).toBeNull();
  });
});

// A staged spec is priced only up to its own deadline (swap legs revert on-chain past theirs;
// every other leg was quoted against a chain state that has moved). The window must never send
// past it — an allowance or an amount quoted an hour ago is not what the chain will execute.
describe('staged spec validity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    H.gas.ready = true;
    H.gas.settled = true;
  });

  it('never sends a spec whose deadline has already passed', async () => {
    const harness = mount('embedded');
    await act(async () => {
      await harness.flow.request(spec({ deadline: Math.floor(Date.now() / 1000) - 1 }));
    });
    await waitFor(() => expect(harness.flow.open).toBe(false));
    expect(harness.flow.pendingSpec).toBeNull();
    await act(async () => {
      await harness.flow.execute();
    });
    expect(H.executeSession).not.toHaveBeenCalled();
  });

  it('closes the window when the deadline passes while it sits open', async () => {
    const harness = mount('embedded');
    await act(async () => {
      await harness.flow.request(spec({ deadline: Math.floor(Date.now() / 1000) + 1 }));
    });
    await waitFor(() => expect(harness.flow.open).toBe(true));
    await waitFor(() => expect(harness.flow.open).toBe(false), { timeout: 5_000 });
    expect(H.executeSession).not.toHaveBeenCalled();
  });

  it('leaves a spec that declared no deadline alone', async () => {
    const harness = mount('embedded');
    await act(async () => {
      await harness.flow.request(spec());
    });
    await waitFor(() => expect(harness.flow.open).toBe(true));
    await act(async () => {
      await harness.flow.execute();
    });
    expect(H.executeSession).toHaveBeenCalledTimes(1);
  });
});

function confirmFlow(overrides: Partial<TxConfirmFlow> = {}): TxConfirmFlow {
  return {
    open: true,
    preparing: false,
    pendingSpec: spec(),
    running: false,
    invalid: false,
    gasFailed: false,
    gasEditing: false,
    checkingPrice: false,
    priceNote: null,
    gasQuote: {
      ready: true,
      settled: true,
      wallet: 'embedded',
      invalid: false,
      rowValue: '0.001 BNB',
      rowUsd: null,
    } as TxConfirmFlow['gasQuote'],
    request: async () => undefined,
    prewarm: () => undefined,
    enterGas: () => undefined,
    leaveGas: () => undefined,
    execute: async () => undefined,
    reset: () => undefined,
    ...overrides,
  };
}

describe('TxConfirmDialog body', () => {
  it('renders the exchange legs, protective minimum, detail rows and Network Fee', () => {
    render(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow(),
        title: 'Add Liquidity',
        confirmLabel: 'Add Liquidity',
        review: {
          kind: 'exchange',
          input: [
            { label: 'You supply', amount: '1.5', symbol: 'TEST' },
            { label: 'You supply', amount: '30', symbol: 'UUSD' },
          ],
          output: [{ label: 'You receive', amount: '≈ 42', symbol: 'TEST/UUSD LP' }],
          min: { label: 'Minimum received', value: '41 LP' },
          rows: [{ label: 'Max slippage', value: '0.5%' }],
        },
      }),
    );

    expect(screen.getByText('TEST')).toBeTruthy();
    expect(screen.getByText('TEST/UUSD LP')).toBeTruthy();
    expect(screen.getByText('41 LP')).toBeTruthy();
    expect(screen.getByText('Max slippage')).toBeTruthy();
    expect(screen.getByText('Network fee')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Liquidity' })).toBeTruthy();
  });

  it('names the classified gas-quote failure instead of asserting a revert', () => {
    const copy = getCopy('en');
    const quote = (failureKind: 'unknown' | 'gas') =>
      ({
        ready: false,
        settled: false,
        failed: true,
        failureKind,
        wallet: 'embedded',
        invalid: false,
        rowValue: '—',
        rowUsd: null,
      }) as TxConfirmFlow['gasQuote'];

    const unclassified = render(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow({ gasFailed: true, gasQuote: quote('unknown') }),
        title: 'Get UUSD',
        confirmLabel: 'Get UUSD',
        review: { kind: 'ledger', legs: [] },
      }),
    );
    expect(screen.getByText(copy.verse.gasQuoteFailed)).toBeTruthy();
    expect(screen.queryByText(copy.verse.gasQuoteRevert)).toBeNull();
    unclassified.unmount();

    render(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow({ gasFailed: true, gasQuote: quote('gas') }),
        title: 'Get UUSD',
        confirmLabel: 'Get UUSD',
        review: { kind: 'ledger', legs: [] },
      }),
    );
    expect(screen.getByText(copy.wallet.errors.gas)).toBeTruthy();
  });

  it('renders the ledger nameplate and every token leg', () => {
    render(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow(),
        title: 'Claim',
        confirmLabel: 'Claim',
        review: {
          kind: 'ledger',
          nameplate: { title: 'Genesis YT' },
          legs: [
            { symbol: 'UUSD', amount: '12.5' },
            { symbol: 'PT-CCRB', amount: '3' },
          ],
        },
      }),
    );

    expect(screen.getByText('Genesis YT')).toBeTruthy();
    expect(screen.getAllByText('UUSD').length).toBeGreaterThan(0);
    expect(screen.getAllByText('PT-CCRB').length).toBeGreaterThan(0);
  });

  it('keys refund legs by kind label and never borrows the ticker voice for copy', () => {
    const view = render(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow(),
        title: 'Claim',
        confirmLabel: 'Claim',
        review: {
          kind: 'ledger',
          legs: [
            {
              label: 'Standard funds',
              amount: createElement(
                Fragment,
                null,
                '10,000 ',
                createElement('span', { className: 'ax-ticker claim-confirm__unit' }, 'UUSD'),
              ),
            },
            { label: 'Preorder', amount: '1,000 UUSD' },
          ],
        },
      }),
    );

    // Kind labels stay in the body voice — the ticker voice belongs to the paid asset only.
    for (const key of ['Standard funds', 'Preorder']) {
      expect(view.getByText(key).className).not.toContain('ax-ticker');
    }
    // The amount node is the caller's: it must reach the DOM untouched (the unit ticker
    // itself is pinned where the flow builds it — tests/unit/refund-claim-dialogs.test.ts).
    expect(view.getByText('10,000')).toBeTruthy();
  });

  it('does not enable Confirm before the spec is staged', () => {
    render(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow({ pendingSpec: null }),
        title: 'Claim',
        confirmLabel: 'Claim',
        review: { kind: 'custom', content: null },
      }),
    );
    const confirmButtons = screen.getAllByRole('button', { name: 'Claim' });
    expect((confirmButtons[confirmButtons.length - 1] as HTMLButtonElement).disabled).toBe(true);
  });

  it('holds the Network fee row while the quote lands, and keeps Confirm locked until it shows', () => {
    const copy = getCopy('en');
    const inFlight = {
      ready: false,
      settled: false,
      failed: false,
      wallet: 'embedded',
      invalid: false,
      rowValue: '—',
      rowUsd: null,
    } as TxConfirmFlow['gasQuote'];
    const view = render(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow({ gasQuote: inFlight }),
        title: 'Get UUSD',
        confirmLabel: 'Get UUSD',
        review: { kind: 'ledger', legs: [] },
      }),
    );
    // The row is there from the first paint, saying it is working: the number takes its place
    // later, so the card never jumps when it arrives.
    expect(screen.getByText(copy.verse.gasNetworkFee)).toBeTruthy();
    expect(screen.getByText(copy.verse.gasPending)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Get UUSD' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    view.rerender(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow(),
        title: 'Get UUSD',
        confirmLabel: 'Get UUSD',
        review: { kind: 'ledger', legs: [] },
      }),
    );
    expect(screen.queryByText(copy.verse.gasPending)).toBeNull();
    expect(screen.getByText('0.001 BNB')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Get UUSD' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('releases Confirm once the quote has had long enough, so a stalled RPC cannot trap the window', () => {
    vi.useFakeTimers();
    try {
      const inFlight = {
        ready: false,
        settled: false,
        failed: false,
        wallet: 'embedded',
        invalid: false,
        rowValue: '—',
        rowUsd: null,
      } as TxConfirmFlow['gasQuote'];
      render(
        createElement(TxConfirmDialog, {
          locale: 'en',
          confirm: confirmFlow({ gasQuote: inFlight }),
          title: 'Get UUSD',
          confirmLabel: 'Get UUSD',
          review: { kind: 'ledger', legs: [] },
        }),
      );
      const confirm = () => screen.getByRole('button', { name: 'Get UUSD' }) as HTMLButtonElement;
      expect(confirm().disabled).toBe(true);
      act(() => {
        vi.advanceTimersByTime(TX_FEE_FALLBACK_MS - 1);
      });
      expect(confirm().disabled).toBe(true);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      // The send prices itself when there is no quote; the row keeps saying it is pending.
      expect(confirm().disabled).toBe(false);
      expect(screen.getByText(getCopy('en').verse.gasPending)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws no fee row in a window that has no staged write', () => {
    // A prepare that failed opens the window with nothing staged. No quote is coming there, so
    // a "calculating" row would spin for good — it has none, as before the pending row existed.
    const copy = getCopy('en');
    const noSpec = {
      ready: false,
      settled: false,
      failed: false,
      wallet: 'embedded',
      invalid: false,
      rowValue: '—',
      rowUsd: null,
    } as TxConfirmFlow['gasQuote'];
    render(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow({ pendingSpec: null, gasQuote: noSpec }),
        open: true,
        title: 'Review',
        confirmLabel: 'Confirm',
        review: { kind: 'custom', content: null },
      }),
    );
    expect(screen.queryByText(copy.verse.gasPending)).toBeNull();
    expect(screen.queryByText(copy.verse.gasNetworkFee)).toBeNull();
  });

  it('hands a host that draws its own action row the same lock as the default Confirm', () => {
    const inFlight = {
      ready: false,
      settled: false,
      failed: false,
      wallet: 'embedded',
      invalid: false,
      rowValue: '—',
      rowUsd: null,
    } as TxConfirmFlow['gasQuote'];
    const renderOwn = (gasQuote: TxConfirmFlow['gasQuote']) =>
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow({ gasQuote }),
        title: 'Advance',
        confirmLabel: 'Advance',
        review: { kind: 'ledger', legs: [] },
        actions: (lock: { disabled: boolean; feePending: boolean }) =>
          createElement(
            'button',
            { type: 'button', disabled: lock.disabled, 'data-fee-pending': lock.feePending },
            'Go',
          ),
      });
    const view = render(renderOwn(inFlight));
    const own = () => screen.getByRole('button', { name: 'Go' }) as HTMLButtonElement;
    // The fee is still landing: the host's Confirm is locked exactly like the shell's would be.
    expect(own().disabled).toBe(true);
    expect(own().getAttribute('data-fee-pending')).toBe('true');

    view.rerender(renderOwn(confirmFlow().gasQuote));
    expect(own().disabled).toBe(false);
    expect(own().getAttribute('data-fee-pending')).toBe('false');
  });
});
