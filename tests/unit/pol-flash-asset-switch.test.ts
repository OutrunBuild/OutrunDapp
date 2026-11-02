// @vitest-environment jsdom
// Flash Swap dialog wiring: asset toggle, the quote-present detail rows, the exact-only balance
// gate, and the click-time identity check (a quote that no longer matches the live inputs must
// never reach confirm.request).
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Verse } from '@/lib/data/site-data';
import { sampleVerse } from '../support/verse';
import { PolFlashSwapDialog } from '../../components/verse/pol-flash-swap-dialog';

const env = vi.hoisted(() => ({
  balances: null as null | { yt: bigint; uAsset: bigint; pol: bigint },
  readMode: 'match' as 'match' | 'mismatch',
  requests: [] as unknown[],
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ verseId: '1' }),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => null }),
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: '0x00000000000000000000000000000000000000a4',
    chainId: 84532,
    chainSupported: true,
    connectAction: () => undefined,
  }),
}));

vi.mock('../../components/global/switch-chain-cta', () => ({
  useVerseExecChain: () => ({
    execChain: 84532,
    wrongChain: false,
    switchChain: () => undefined,
  }),
}));

vi.mock('../../components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    active: false,
    display: 'idle',
    running: false,
    reset: () => undefined,
  }),
  useClearOnConfirmed: () => undefined,
}));

vi.mock('../../components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({
    successOpen: false,
    setSuccessOpen: () => undefined,
    receipt: null,
  }),
}));

vi.mock('../../components/global/write-session', () => ({
  getVerseSession: async () => ({
    reader: {},
    contracts: {
      MemeverseSwapRouter: '0x00000000000000000000000000000000000000a2',
      MemeverseYTFlashSwapRouter: '0x00000000000000000000000000000000000000a3',
    },
    verse: {
      uAsset: '0x00000000000000000000000000000000000000b4',
      pol: '0x00000000000000000000000000000000000000b3',
      yt: '0x00000000000000000000000000000000000000b2',
    },
    hook: '0x00000000000000000000000000000000000000a1',
    kernel: '0x00000000000000000000000000000000000000a5',
    manifestVersion: 'test',
    chainId: 84532,
  }),
  getTokenDecimals: async () => 18,
}));

vi.mock('../../components/verse/trade-balances', () => ({
  useVerseBalances: () =>
    env.balances == null
      ? null
      : {
          yt: Number(env.balances.yt) / 1e18,
          uAsset: Number(env.balances.uAsset) / 1e18,
          pol: Number(env.balances.pol) / 1e18,
          exact: {
            yt: { base: env.balances.yt, decimals: 18 },
            uAsset: { base: env.balances.uAsset, decimals: 18 },
            pol: { base: env.balances.pol, decimals: 18 },
          },
        },
}));

vi.mock('../../components/global/tx-confirm-dialog', () => ({
  useTxConfirm: () => ({
    open: false,
    preparing: false,
    running: false,
    request: async (spec: unknown) => {
      env.requests.push(spec);
    },
    reset: () => undefined,
  }),
  TxConfirmDialog: () => null,
}));

vi.mock('../../components/verse/pol-flash-quote', async () => {
  const { toBaseUnits } = await import('../../lib/web3/base-units');
  const tokens = {
    pt: '0x00000000000000000000000000000000000000b1',
    yt: '0x00000000000000000000000000000000000000b2',
    pol: '0x00000000000000000000000000000000000000b3',
    uAsset: '0x00000000000000000000000000000000000000b4',
  };
  const wrapperKey = {
    currency0: tokens.uAsset,
    currency1: tokens.pol,
    fee: 8388608,
    tickSpacing: 200,
    hooks: '0x00000000000000000000000000000000000000a1',
  };
  return {
    useFlashQuote: (input: {
      mode: 'buy' | 'sell';
      asset: 'pol' | 'uasset';
      ytAmount: string;
      slippageBps: number;
    }) => {
      const yt = toBaseUnits(input.ytAmount, 18);
      const staticPart = {
        decimals: { yt: 18, pol: 18, uAsset: 18 },
        tokens,
        wrapperKey: input.asset === 'uasset' ? wrapperKey : null,
        pending: false,
        failed: false,
      };
      if (yt <= 0n) {
        return { ...staticPart, quote: null, read: async () => null };
      }
      const quote =
        input.asset === 'pol'
          ? {
              mode: input.mode,
              asset: 'pol' as const,
              input: { ytAmount: yt, slippageBps: input.slippageBps },
              flashInput: yt,
              flashOutput: (yt * 9n) / 10n,
              polCost: 10n ** 18n,
              maxPolIn: 101n * 10n ** 16n,
              feeBps: 30n,
              flashZeroForOne: false,
            }
          : {
              mode: input.mode,
              asset: 'uasset' as const,
              input: { ytAmount: yt, slippageBps: input.slippageBps },
              flashInput: yt,
              flashOutput: (yt * 9n) / 10n,
              polCost: 10n ** 18n,
              maxPolIn: 101n * 10n ** 16n,
              uAssetIn: 2n * 10n ** 18n,
              uAssetMax: 201n * 10n ** 16n,
              feeBps: 30n,
              flashZeroForOne: false,
              wrapperZeroForOne: true,
            };
      return {
        ...staticPart,
        quote,
        read: async () =>
          env.readMode === 'mismatch'
            ? { ...quote, input: { ...quote.input, ytAmount: yt + 1n } }
            : quote,
      };
    },
  };
});

const verse: Verse = sampleVerse({ symbol: 'CCRB', raiseAsset: 'UUSD' });

/** The action CTA shares its label with the Buy mode tab; the tab is a toggle-group item. */
function ctaButton(): HTMLButtonElement {
  const found = screen
    .getAllByRole('button', { name: 'Buy YT' })
    .find((node) => node.getAttribute('data-slot') === 'button');
  if (!found) throw new Error('CTA not found');
  return found as HTMLButtonElement;
}

function openDialog() {
  render(createElement(PolFlashSwapDialog, { locale: 'en', verse, uAssetUsd: 1 }));
  fireEvent.click(screen.getByRole('button', { name: /flash swap/i }));
}

beforeEach(() => {
  env.balances = { yt: 10n * 10n ** 18n, uAsset: 10n * 10n ** 18n, pol: 10n * 10n ** 18n };
  env.readMode = 'match';
  env.requests.length = 0;
});

afterEach(() => {
  cleanup();
});

describe('PolFlashSwapDialog', () => {
  it('opens with the uAsset pay side and switches it to POL', async () => {
    openDialog();
    expect(await screen.findByText(/you pay/i)).toBeTruthy();

    const uAssetToggle = screen.getByRole('button', { name: 'UUSD' });
    const polToggle = screen.getByRole('button', { name: 'POL-CCRB' });
    expect(uAssetToggle.hasAttribute('data-pressed')).toBe(true);
    expect(polToggle.hasAttribute('data-pressed')).toBe(false);

    fireEvent.click(polToggle);
    expect(polToggle.hasAttribute('data-pressed')).toBe(true);
    expect(uAssetToggle.hasAttribute('data-pressed')).toBe(false);
  });

  it('renders the live route, bound, fee and POL residue from the quote', async () => {
    openDialog();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });

    expect(await screen.findByText('2.01 UUSD')).toBeTruthy();
    expect(screen.getByText('UUSD → POL-CCRB → YT-CCRB')).toBeTruthy();
    expect(screen.getByText('0.01 POL-CCRB')).toBeTruthy();
    expect(screen.getByText('0.3%')).toBeTruthy();
    expect(ctaButton().hasAttribute('disabled')).toBe(false);
  });

  it('keeps the CTA closed when the exact balance is unknown (no float fallback)', async () => {
    env.balances = null;
    openDialog();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    expect(await screen.findByText('2.01 UUSD')).toBeTruthy();
    expect(ctaButton().hasAttribute('disabled')).toBe(true);
  });

  it('submits the fresh quote when it still matches the live inputs', async () => {
    openDialog();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    fireEvent.click(ctaButton());
    await vi.waitFor(() => expect(env.requests).toHaveLength(1));
  });

  it('aborts when the click-time quote no longer matches the live inputs', async () => {
    env.readMode = 'mismatch';
    openDialog();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    fireEvent.click(ctaButton());
    await vi.waitFor(() => expect(ctaButton().hasAttribute('disabled')).toBe(false));
    expect(env.requests).toHaveLength(0);
  });
});
