// @vitest-environment jsdom
// Layer 2 wiring for the faucet swap: the click resolves the product prewarmed for this
// draft and hands it to the shared PSM start, instead of building again.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import { FaucetSwapDialog } from '../../components/faucet/faucet-swap-dialog';

const H = vi.hoisted(() => ({
  start: vi.fn(async (..._args: unknown[]) => undefined),
  resolved: null as unknown,
  prepare: vi.fn(async () => ({ spec: { quoteId: 'prepared' }, chainId: 11155111, pair: {} })),
  prewarmSpec: vi.fn(),
  resolve: vi.fn(async () => ({ spec: { quoteId: 'prepared' }, chainId: 11155111, pair: {} })),
  prewarmOptions: null as null | { enabled: boolean; draftKey: string },
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: '0x00000000000000000000000000000000000000cc',
    connectAction: () => undefined,
    switchChainAction: async () => true,
  }),
}));
vi.mock('../../components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: null, setPageChain: () => undefined }),
}));
vi.mock('../../lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
  isWeb3Configured: () => true,
}));
vi.mock('../../components/global/use-tx-center', () => ({
  useClearOnConfirmed: () => undefined,
}));
vi.mock('../../components/global/tx-confirm-dialog', () => ({
  TxConfirmDialog: () => null,
}));
vi.mock('../../components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));
vi.mock('../../components/global/tx-progress-dialog', () => ({ TxProgressDialog: () => null }));
vi.mock('../../components/global/tx-success-dialog', () => ({ TxSuccessDialog: () => null }));
vi.mock('../../components/global/amount-input', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/global/amount-input')>();
  // The dialog's balance pre-read is out of scope here: the gate reports unread as blocked.
  return { ...actual, evaluateAmountBalance: () => ({ blocked: false }) };
});
vi.mock('../../components/global/use-psm-swap', () => ({
  usePsmSwap: () => ({
    center: {
      source: 'real',
      connected: true,
      address: '0x00000000000000000000000000000000000000cc',
    },
    connected: true,
    toggle: () => undefined,
    tx: { display: 'idle', active: false, running: false, context: {}, reset: () => undefined },
    executionReady: true,
    resolving: false,
    resolveFailed: false,
    walletUnsupported: false,
    executionFailed: false,
    pair: null,
    // The real start resolves the prewarmed product AFTER aligning: model that here.
    start: H.start,
    prepare: H.prepare,
    confirm: { open: false, preparing: false, prewarm: H.prewarmSpec, reset: () => undefined },
  }),
}));
vi.mock('../../components/global/write-prewarm', () => ({
  useWritePrewarm: (options: { enabled: boolean; draftKey: string }) => {
    H.prewarmOptions = options;
    return { resolve: H.resolve };
  },
}));

beforeEach(() => {
  H.resolved = null;
  H.start.mockReset();
  H.start.mockImplementation(async (...args: unknown[]) => {
    const options = args[3] as { resolvePrepared?: () => Promise<unknown> } | undefined;
    H.resolved = await options?.resolvePrepared?.();
  });
  H.start.mockClear();
  H.prepare.mockClear();
  H.resolve.mockClear();
  H.prewarmSpec.mockClear();
});

afterEach(() => {
  cleanup();
});

const swap = {
  uAssetSymbol: 'UUSD',
  reserveSymbol: 'USDC',
  feeIn: 0.001,
  feeOut: 0.002,
  headroom: 1_000,
  reserveAvailable: 1_000,
} as never;

describe('faucet swap click → prewarmed spec', () => {
  it('hands the prewarmed product to start instead of building again', async () => {
    render(createElement(FaucetSwapDialog, { locale: 'en' as Locale, swap }));
    // The trigger and (mounted) dialog content share the label: the first is the trigger.
    fireEvent.click(screen.getAllByRole('button', { name: 'Get UUSD' })[0]!);
    fireEvent.change(await screen.findByLabelText(/^Amount/), { target: { value: '10' } });

    await waitFor(() => expect(H.prewarmOptions?.enabled).toBe(true));
    // Inside the dialog the direction chip and the CTA share the label: the CTA is last.
    await screen.findByRole('dialog');
    const ctas = screen.getAllByRole('button', { name: 'Get UUSD' });
    fireEvent.click(ctas[ctas.length - 1]!);

    await waitFor(() =>
      expect(H.start).toHaveBeenCalledWith(
        'mint',
        '10',
        expect.objectContaining({ paySymbol: 'USDC', outSymbol: 'UUSD' }),
        expect.objectContaining({
          previewQuote: false,
          resolvePrepared: expect.any(Function),
        }),
      ),
    );
    // The click resolved the prewarmed product (not a fresh build) and handed it to start.
    expect(H.resolve).toHaveBeenCalled();
    expect(H.resolved).toEqual({ spec: { quoteId: 'prepared' }, chainId: 11155111, pair: {} });
  });
});
