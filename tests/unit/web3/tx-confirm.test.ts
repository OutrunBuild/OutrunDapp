// @vitest-environment jsdom
// Confirm-window routing: external wallets keep their own confirmation (direct execute),
// embedded wallets stage a review; the staged spec is released by Confirm and cleared when
// the flow confirms. These are the silent-failure directions — a wrong route either skips
// the review Privy cannot show or executes on a shadow tx center.
import { act, render, screen, waitFor } from '@testing-library/react';
import { createElement, useMemo } from 'react';
import type { Hex } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  confirmRoute,
  TxConfirmDialog,
  useTxConfirm,
  type TxConfirmFlow,
} from '../../../components/global/tx-confirm-dialog';
import type { WriteFlow } from '../../../components/global/use-tx-center';
import { INITIAL_TX_CONTEXT } from '../../../lib/web3/tx-center';
import type { WriteSpec } from '../../../lib/web3/tx-executor';

const H = vi.hoisted(() => ({
  address: '0x1111111111111111111111111111111111111111',
  executeSession: vi.fn(async (_spec: WriteSpec) => 'confirmed' as const),
  executeDirect: vi.fn(async (_spec: WriteSpec) => 'confirmed' as const),
  reset: vi.fn(),
  chainHex: '0x61',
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
    ready: true,
    settled: true,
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

function spec(): WriteSpec {
  return {
    account: EOA,
    kernel: KERNEL,
    expectedChainId: 97,
    batchCallData: '0x1234',
    quoteId: 'test',
    minOutput: '—',
    slippageBps: 0,
    deadline: 0,
    manifestVersion: 'test',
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

function confirmFlow(overrides: Partial<TxConfirmFlow> = {}): TxConfirmFlow {
  return {
    open: true,
    preparing: false,
    pendingSpec: spec(),
    running: false,
    invalid: false,
    gasFailed: false,
    gasEditing: false,
    gasQuote: {
      ready: true,
      settled: true,
      wallet: 'embedded',
      invalid: false,
      rowValue: '0.001 BNB',
      rowUsd: null,
    } as TxConfirmFlow['gasQuote'],
    request: async () => undefined,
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

  it('renders the ledger nameplate and every token leg', () => {
    render(
      createElement(TxConfirmDialog, {
        locale: 'en',
        confirm: confirmFlow(),
        title: 'Claim',
        confirmLabel: 'Claim',
        review: {
          kind: 'ledger',
          nameplate: { title: 'Genesis YT', groupLabel: 'Claimable' },
          legs: [
            { symbol: 'UUSD', amount: '12.5' },
            { symbol: 'PT-CCRB', amount: '3' },
          ],
          note: 'Paid once.',
        },
      }),
    );

    expect(screen.getByText('Genesis YT')).toBeTruthy();
    expect(screen.getAllByText('UUSD').length).toBeGreaterThan(0);
    expect(screen.getAllByText('PT-CCRB').length).toBeGreaterThan(0);
    expect(screen.getByText('Paid once.')).toBeTruthy();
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
});
