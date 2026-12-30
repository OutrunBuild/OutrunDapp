// @vitest-environment jsdom
// Repro for b03-1: SwapPanel derives the deadline with `Number(deadlineText) || 10`
// (empty/0 -> 10 minutes) instead of the documented deadlineToNumber fallback (1 minute),
// and never gates the CTA / submit on the whole-minute validation.
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Locale } from '@/lib/data/site-data';

const E18 = 10n ** 18n;
const ADDR = '0x00000000000000000000000000000000000000aa' as const;

const H = vi.hoisted(() => ({
  spec: null as null | { deadline?: number },
  planDeadline: null as null | bigint,
  tx: {
    active: false,
    display: 'idle' as string,
    reviewing: false,
    running: false,
    context: { txHash: null, chainId: null, errorKind: null, submitted: false },
    reset: () => undefined,
  },
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: '0x00000000000000000000000000000000000000cc',
    chainId: 97,
    chainSupported: true,
    connectAction: () => undefined,
    switchChainAction: async () => true,
  }),
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => H.tx,
  useClearOnConfirmed: () => undefined,
}));

vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));

vi.mock('@/components/global/tx-confirm-dialog', () => ({
  useTxConfirm: () => ({
    request: async (spec: { deadline?: number }) => {
      H.spec = spec;
    },
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
  TxConfirmDialog: () => null,
}));

vi.mock('@/components/global/tx-progress-dialog', () => ({ TxProgressDialog: () => null }));
vi.mock('@/components/global/tx-success-dialog', () => ({ TxSuccessDialog: () => null }));

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('@/components/verse/view-exec-chain', () => ({
  useVerseExecChain: (chainId: number) => ({ execChain: chainId }),
}));

vi.mock('@/components/global/write-prewarm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/global/write-prewarm')>();
  return {
    ...actual,
    useWritePrewarm: () => ({ resolve: async () => null }),
  };
});

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => ({ request: async () => undefined }),
  useActiveEip1193Provider: () => null,
}));

vi.mock('@/lib/web3/execution-reads', () => ({
  readAllowances: async () => [0n],
  peekStaticCall: () => undefined,
  rememberStaticCall: () => {},
}));

vi.mock('@/lib/web3/session-actions', () => ({
  buildSessionWrite: () => ({ calls: [], calldata: '0x' }),
}));

vi.mock('@privy-io/react-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@privy-io/react-auth')>();
  return { ...actual, useWallets: () => ({ wallets: [] }) };
});

vi.mock('next/navigation', () => ({
  useParams: () => ({ verseId: '1' }),
}));

vi.mock('@/components/verse/trade-balances', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/verse/trade-balances')>();
  return {
    ...actual,
    useVerseBalances: () => ({
      memecoin: 0,
      uAsset: 100,
      pol: 0,
      pt: 0,
      yt: 0,
      lp: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
      lpSupply: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
      vault: null,
      exact: {
        memecoin: null,
        uAsset: { base: 100n * E18, decimals: 18 },
        pol: null,
        pt: null,
        yt: null,
        lp: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
        vault: null,
      },
    }),
  };
});

vi.mock('@/components/verse/swap-live-quote', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/verse/swap-live-quote')>();
  const quoteOf = (amount: string) => ({
    feeBps: 0n,
    spotOutPerIn: 0.01,
    decimalsIn: 18,
    decimalsOut: 18,
    cardDecimalsIn: 18,
    cardDecimalsOut: 18,
    amount,
    key: 'test',
    at: Date.now(),
    out: 10n ** 16n,
  });
  return {
    ...actual,
    useSwapLiveQuote: (input: { amount: string }) => {
      const quoted = input.amount !== '' && Number(input.amount) > 0;
      return {
        ready: quoted,
        loading: false,
        failed: false,
        value: quoted ? quoteOf(input.amount) : null,
      };
    },
    resolveSwapQuoteContext: async (input: { amount: string; verseId: string }) => ({
      chainId: 97,
      verseId: input.verseId,
      reader: {},
      router: ADDR,
      hook: ADDR,
      kernel: ADDR,
      manifestVersion: 'v1',
      tokenIn: ADDR,
      tokenOut: ADDR,
      key: { currency0: ADDR, currency1: ADDR, fee: 3000, tickSpacing: 60, hooks: ADDR },
      zeroForOne: true,
      decimalsIn: 18,
      decimalsOut: 18,
      cardDecimalsIn: 18,
      cardDecimalsOut: 18,
      amountIn: 10n ** 18n,
      amount: input.amount,
    }),
    quoteForContext: async () => quoteOf('1'),
  };
});

vi.mock('@/components/verse/swap-plan', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/verse/swap-plan')>();
  return {
    ...actual,
    buildSwapPlan: (input: { deadline: bigint }) => {
      H.planDeadline = input.deadline;
      return {
        target: ADDR,
        functionName: 'swap',
        action: { callData: '0x', target: ADDR },
        preActions: [],
        approvals: [],
      };
    },
  };
});

vi.mock('@/components/global/swap-settings', () => ({
  SwapSettings: (props: { deadline?: { value: string; onValue: (next: string) => void } }) =>
    React.createElement(
      'div',
      null,
      props.deadline
        ? React.createElement('input', {
            'aria-label': 'deadline',
            value: props.deadline.value,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
              props.deadline?.onValue(event.target.value),
          })
        : null,
    ),
}));

import { SwapPanel } from '../../components/verse/swap-panel';

function renderPanel() {
  render(
    React.createElement(SwapPanel, {
      locale: 'en' as Locale,
      memecoinSymbol: 'MEME',
      memecoinName: 'Meme',
      uAssetSymbol: 'UUSD',
      price: 0.01,
      uAssetUsd: 1,
      memecoinBalance: null,
      uAssetBalance: null,
      reserves: [],
      reserveBalance: null,
      pol: null,
      viewChain: 97,
    }),
  );
  const input = screen.getByLabelText('Pay UUSD') as HTMLInputElement;
  const cta = () => document.querySelector<HTMLButtonElement>('.swap-panel__cta');
  const deadlineInput = () => screen.getByLabelText('deadline') as HTMLInputElement;
  return { input, cta, deadlineInput };
}

beforeEach(() => {
  H.spec = null;
  H.planDeadline = null;
  H.tx.display = 'idle';
});

afterEach(cleanup);

describe('SwapPanel transaction deadline', () => {
  it('empty deadline falls back to the documented 1 minute, not 10 minutes', async () => {
    const { input, cta, deadlineInput } = renderPanel();
    fireEvent.change(input, { target: { value: '1' } });
    await waitFor(() => {
      expect(cta()?.textContent).toBe('Swap');
      expect(cta()?.disabled).toBe(false);
    });

    fireEvent.change(deadlineInput(), { target: { value: '' } });
    const before = Math.floor(Date.now() / 1000);
    fireEvent.click(cta()!);
    await waitFor(() => expect(H.spec).not.toBeNull(), { timeout: 3_000 });
    const after = Math.floor(Date.now() / 1000);

    // spec says 空/0 回退 1 分钟 and derivation goes through deadlineToNumber.
    expect(H.spec?.deadline).toBeGreaterThanOrEqual(before + 55);
    expect(H.spec?.deadline).toBeLessThanOrEqual(after + 65);
  });

  it("'0' deadline also falls back to the documented 1 minute", async () => {
    const { input, cta, deadlineInput } = renderPanel();
    fireEvent.change(input, { target: { value: '1' } });
    await waitFor(() => {
      expect(cta()?.textContent).toBe('Swap');
      expect(cta()?.disabled).toBe(false);
    });

    fireEvent.change(deadlineInput(), { target: { value: '0' } });
    expect(cta()?.disabled).toBe(false);
    const before = Math.floor(Date.now() / 1000);
    fireEvent.click(cta()!);
    await waitFor(() => expect(H.spec).not.toBeNull(), { timeout: 3_000 });
    const after = Math.floor(Date.now() / 1000);
    expect(H.spec?.deadline).toBeGreaterThanOrEqual(before + 55);
    expect(H.spec?.deadline).toBeLessThanOrEqual(after + 65);
  });

  it('does not arm execution for a pasted fractional deadline (1.01)', async () => {
    const { input, cta, deadlineInput } = renderPanel();
    fireEvent.change(input, { target: { value: '1' } });
    await waitFor(() => expect(cta()?.textContent).toBe('Swap'));
    fireEvent.change(deadlineInput(), { target: { value: '1.01' } });
    expect(cta()?.disabled).toBe(true);
  });

  it('does not arm execution while the deadline is not a whole number of minutes', async () => {
    const { input, cta, deadlineInput } = renderPanel();
    fireEvent.change(input, { target: { value: '1' } });
    await waitFor(() => expect(cta()?.textContent).toBe('Swap'));

    fireEvent.change(deadlineInput(), { target: { value: '1.5' } });
    // The settings layer already shows deadlineWholeMinutes for this value; the CTA must
    // share that validity gate rather than submit a fractional-minute deadline.
    expect(cta()?.disabled).toBe(true);
  });
});
