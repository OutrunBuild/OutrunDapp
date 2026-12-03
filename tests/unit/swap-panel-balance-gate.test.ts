// @vitest-environment jsdom
// SwapPanel sell-leg balance gate wiring: the CTA must fail closed while the wallet balance
// probe has not landed (in flight or retries exhausted) — the shared evaluateAmountBalance
// predicate's balanceUnknown leg — and arm only against a landed balance.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import { SwapPanel } from '../../components/verse/swap-panel';
import type { VerseBalances } from '../../components/verse/trade-balances';

const EOA = '0x000000000000000000000000000000000000000cc';
const E18 = 10n ** 18n;

const state = vi.hoisted(() => ({
  // null = probe not landed (in flight or retries exhausted) — every sell-leg slot reads '--'
  balances: null as unknown,
  // The quote hook echoes the typed amount so liveUsable holds and the CTA chain runs past
  // its quotePending branch. 'pending'/'failed' drive the no-quote states (value null).
  amount: '',
  quote: 'ok' as 'ok' | 'pending' | 'failed',
  /** Last `active` flag the panel passed to the quote hook (false = no request issued) */
  quoteActive: true as boolean,
  /** Chain the balance probe was asked to read (the desk's view chain) */
  probeChainId: 0 as number,
  tx: {
    active: false,
    display: 'idle' as string,
    reviewing: false,
    running: false,
    context: { txHash: null, review: null },
    reset: () => undefined,
  },
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: EOA,
    chainId: 97,
    chainSupported: true,
    connectAction: () => undefined,
    switchChainAction: async () => false,
  }),
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => state.tx,
  useClearOnConfirmed: () => undefined,
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => ({ request: async () => undefined }),
  useActiveEip1193Provider: () => null,
}));

// The SwapPanel tree reaches Privy's useWallets through the unmocked modules it keeps
// (gas quote etc.); without a provider the real hook warns on every call. Return the
// provider-less shape it degrades to (empty wallet list) so no other privy export
// changes behavior.
vi.mock('@privy-io/react-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@privy-io/react-auth')>();
  return { ...actual, useWallets: () => ({ wallets: [] }) };
});

vi.mock('next/navigation', () => ({
  useParams: () => ({ verseId: '1' }),
}));

vi.mock('../../components/verse/trade-balances', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/verse/trade-balances')>();
  return {
    ...actual,
    useTradeBalances: (input: { chainId: number }) => {
      // The probe chain is part of the contract under test: it must be the desk's view chain.
      state.probeChainId = input.chainId;
      return state.balances as VerseBalances | null;
    },
  };
});

vi.mock('../../components/verse/swap-live-quote', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/verse/swap-live-quote')>();
  return {
    ...actual,
    useSwapLiveQuote: (input: { active: boolean }) => {
      state.quoteActive = input.active;
      const quoted = state.amount !== '' && state.quote === 'ok';
      return {
        ready: quoted,
        loading: state.quote === 'pending',
        failed: state.quote === 'failed',
        value: !quoted
          ? null
          : {
              // 1 UUSD in buys 0.01 MEME at the same spot the impact row measures against,
              // so impact reads 0 and the CTA chain reaches its armed terminal branch.
              feeBps: 0n,
              spotOutPerIn: 0.01,
              decimalsIn: 18,
              decimalsOut: 18,
              cardDecimalsIn: 18,
              cardDecimalsOut: 18,
              amount: state.amount,
              key: 'test',
              at: Date.now(),
              out: 10n ** 16n,
            },
      };
    },
  };
});

// The probe's landed shape for the uAsset sell leg (default direction): exact read 100 UUSD.
const LANDED: VerseBalances = {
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
};

function renderPanel() {
  render(
    createElement(SwapPanel, {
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
  const input = screen.getByLabelText('Pay UUSD');
  const cta = () => document.querySelector<HTMLButtonElement>('.swap-panel__cta');
  return { input, cta };
}

beforeEach(() => {
  state.balances = null;
  state.amount = '';
  state.quote = 'ok';
  state.quoteActive = true;
  state.probeChainId = 0;
});

afterEach(() => {
  cleanup();
});

describe('SwapPanel sell-leg balance gate', () => {
  it('fails the CTA closed while the sell-leg balance is unknown (probe not landed)', async () => {
    state.amount = '1';
    const { input, cta } = renderPanel();

    fireEvent.change(input, { target: { value: '1' } });
    await waitFor(() => {
      expect(cta()?.disabled).toBe(true);
      expect(cta()?.textContent).toBe('Balance unavailable');
    });
  });

  it('arms the CTA once the exact probe lands with a sufficient balance', async () => {
    state.balances = LANDED;
    state.amount = '1';
    const { input, cta } = renderPanel();

    // The balance probe must read the desk's chain (viewChain=97), never the header pick.
    expect(state.probeChainId).toBe(97);
    fireEvent.change(input, { target: { value: '1' } });
    await waitFor(() => {
      expect(cta()?.disabled).toBe(false);
      expect(cta()?.textContent).toBe('Swap');
    });
  });

  it('keeps the over-balance branch on the landed exact read', async () => {
    state.balances = LANDED;
    state.amount = '200';
    const { input, cta } = renderPanel();

    fireEvent.change(input, { target: { value: '200' } });
    await waitFor(() => {
      expect(cta()?.disabled).toBe(true);
      expect(cta()?.textContent).toBe('Insufficient UUSD balance');
    });
  });

  it('names the int128 ceiling above the router swap limit instead of quoting', async () => {
    state.balances = LANDED;
    // 2e20 UUSD = 2e38 base units > int128 max (1.701e38): the router reverts
    // AmountNotRepresentable before this quote could ever succeed.
    state.amount = '200000000000000000000';
    const { input, cta } = renderPanel();

    fireEvent.change(input, { target: { value: state.amount } });
    await waitFor(() => {
      expect(cta()?.disabled).toBe(true);
      expect(cta()?.textContent).toBe('Amount too large');
    });
  });

  it('shows no amount and the fetching state while the quote is in flight', async () => {
    state.balances = LANDED;
    state.amount = '1';
    state.quote = 'pending';
    const { input, cta } = renderPanel();

    fireEvent.change(input, { target: { value: '1' } });
    await waitFor(() => {
      const out = document.querySelector<HTMLElement>('.swap-panel__output');
      expect(out?.textContent?.trim()).toBe('--');
      expect(out?.getAttribute('aria-busy')).toBe('true');
      expect(cta()?.textContent).toBe('Fetching quote');
    });
  });

  it('names the failure and shows no amount when the quote errored', async () => {
    state.balances = LANDED;
    state.amount = '1';
    state.quote = 'failed';
    const { input, cta } = renderPanel();

    fireEvent.change(input, { target: { value: '1' } });
    await waitFor(() => {
      const out = document.querySelector<HTMLElement>('.swap-panel__output');
      expect(out?.textContent?.trim()).toBe('--');
      expect(out?.getAttribute('aria-busy')).toBeNull();
      expect(cta()?.textContent).toBe('Unable to quote this trade');
    });
  });

  it('does not spend a quote request above the router ceiling', async () => {
    state.balances = LANDED;
    state.amount = '200000000000000000000';
    const { input } = renderPanel();

    fireEvent.change(input, { target: { value: state.amount } });
    await waitFor(() => {
      expect(state.quoteActive).toBe(false);
    });
  });

  it('keeps an amount at the swap limit out of the too-large branch', async () => {
    state.balances = LANDED;
    // 170141183460469231731 tokens = 170141183460469231731000000000000000000 base units,
    // just under the 2^127-1 ceiling the router still quotes
    state.amount = '170141183460469231731';
    const { input, cta } = renderPanel();

    fireEvent.change(input, { target: { value: state.amount } });
    await waitFor(() => {
      // Far above the 100 UUSD balance, so the balance gate speaks next — never the ceiling.
      expect(cta()?.textContent).toBe('Insufficient UUSD balance');
    });
  });
});
