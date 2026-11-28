// @vitest-environment jsdom
// Flash Swap dialog wiring: the in-field quote-asset selector (Swap-card pattern, not tabs),
// the quote-present detail rows, the exact-only balance gate, and the click-time identity check
// (a quote that no longer matches the live inputs must never reach confirm.request).
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Verse } from '@/lib/data/site-data';
import { sampleVerse } from '../support/verse';
import { PolFlashSwapDialog } from '../../components/verse/pol-flash-swap-dialog';

const env = vi.hoisted(() => ({
  balances: null as null | { yt: bigint; uAsset: bigint; pol: bigint },
  readMode: 'match' as 'match' | 'mismatch',
  pending: false,
  /** A failed quote read (a leg reverted — pool capacity) drives the liquidity CTA reason. */
  failed: false,
  requests: [] as unknown[],
  /** POL-cost of the 10-YT POL-mode quote (drives the rate; default 1 POL per 10 YT). */
  polCost: 10n ** 18n,
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ verseId: '1' }),
}));

// The dialog warms its session while open; with no render-time provider that warm stays quiet.
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => null }),
  useActiveEip1193Provider: () => null,
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: '0x00000000000000000000000000000000000000a4',
    connectAction: () => undefined,
  }),
}));

// Submission-time alignment is silent (the wallet follows the view chain); the click path
// proceeds once it resolves true.
vi.mock('../../components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('../../components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    active: false,
    display: 'idle',
    running: false,
    context: { txHash: null, chainId: null },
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
        pending: env.pending,
        failed: env.failed,
      };
      if (env.failed) {
        return { ...staticPart, quote: null, read: async () => null };
      }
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
              polCost: env.polCost,
              maxPolIn: (env.polCost * 101n) / 100n,
              feeBps: 30n,
              flashZeroForOne: false,
            }
          : {
              mode: input.mode,
              asset: 'uasset' as const,
              input: { ytAmount: yt, slippageBps: input.slippageBps },
              flashInput: yt,
              flashOutput: (yt * 9n) / 10n,
              polCost: env.polCost,
              maxPolIn: (env.polCost * 101n) / 100n,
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
  render(
    createElement(PolFlashSwapDialog, {
      locale: 'en',
      verse,
      uAssetUsd: 1,
      polPriceUAsset: 2,
      ytNominalUAsset: 0.05,
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: /flash swap/i }));
}

beforeEach(() => {
  env.balances = { yt: 10n * 10n ** 18n, uAsset: 10n * 10n ** 18n, pol: 10n * 10n ** 18n };
  env.readMode = 'match';
  env.pending = false;
  env.failed = false;
  env.requests.length = 0;
  env.polCost = 10n ** 18n;
});

afterEach(() => {
  cleanup();
});

describe('PolFlashSwapDialog', () => {
  it('opens with the uAsset pay side and switches it to POL via the field selector', async () => {
    openDialog();
    expect(await screen.findByText('Pay')).toBeTruthy();

    // Selector trigger rides the pay-side field row and shows the current quote asset
    fireEvent.click(screen.getByRole('button', { name: 'Select Token · UUSD' }));
    fireEvent.click(screen.getByRole('button', { name: /POL-CCRB/ }));
    expect(screen.getByRole('button', { name: 'Select Token · POL-CCRB' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Select Token · UUSD' })).toBeNull();
  });

  it('rests the quote slot at 0.00 and spins while the quote is in flight', async () => {
    env.pending = true;
    openDialog();
    // Buy mode: the asset row is Pay and rests at 0.00 (Swap-card convention) with the
    // pending spinner riding the output slot.
    const output = await screen.findByLabelText('Pay UUSD');
    expect(output.textContent).toBe('0.00');
    expect(output.querySelector('.swap-panel__pending-spinner')).toBeTruthy();
  });

  it('renders the live bound from the quote', async () => {
    openDialog();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });

    expect(await screen.findByText('2.01 UUSD')).toBeTruthy();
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

  it('rate row: fixed YT direction, no dollar echo in uAsset mode, no flip button', async () => {
    openDialog();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    // uAsset mode, buy: the pay leg is the slipped uAssetMax 2.01 → 0.201 per YT. No
    // dollar echo anywhere — uAsset IS the dollar-terms asset (2026-11-06 user ruling).
    expect(await screen.findByText('1 YT ≈ 0.201 UUSD')).toBeTruthy();
    expect(screen.queryByText('≈ $0.2')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Flip rate' })).toBeNull();
  });

  it('POL mode: the pay side carries a USD echo (POL × its uAsset market price)', async () => {
    openDialog();
    // Switch the quote side to POL (the pay side in buy mode).
    fireEvent.click(screen.getByRole('button', { name: 'Select Token · UUSD' }));
    fireEvent.click(screen.getByRole('button', { name: /POL-CCRB/ }));
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    // POL quote: polCost 1 POL for 10 YT; polPriceUAsset=2, uAssetUsd=1 → ≈ $2 under the
    // POL pay field. Short symbols leave room for the dollar paren on ONE line — no toggle.
    expect(await screen.findByText('1 YT ≈ 0.1 POL (≈ $0.2)')).toBeTruthy();
    expect(document.querySelector('.swap-panel__rate-toggle')).toBeNull();
    expect(screen.getByText('≈ $2')).toBeTruthy();
  });

  it('rate dollar paren keeps unit-price precision (fmtPrice, not the 2-dp money format)', async () => {
    // A sub-cent per-YT rate ($0.0148-style) must not round to $0.01 — the 2-dp money
    // format distorts such rates by tens of percent; fmtPrice keeps six significant digits.
    env.polCost = 74170000000000000n; // 0.007417 POL per YT at 10 YT
    openDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Select Token · UUSD' }));
    fireEvent.click(screen.getByRole('button', { name: /POL-CCRB/ }));
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    // polPriceUAsset=2 × uAssetUsd=1 → per-YT = 0.007417 × 2 = $0.014834.
    expect(await screen.findByText('1 YT ≈ 0.007417 POL (≈ $0.014834)')).toBeTruthy();
  });

  it('renders the YT nominal value as a trailing reference row', async () => {
    openDialog();
    // uAsset terms only (no dollar paren — same asset, same redundancy ban); the wells'
    // same derivation, so the number the user just saw on the well matches inside.
    expect(await screen.findByText('0.05 UUSD')).toBeTruthy();
    // The nominal row sits ADJACENT to the rate (both are per-1-YT valuations); the
    // bound row follows them (2026-11-07 user ruling).
    const rows = Array.from(document.querySelectorAll('.swap-panel__details dt'));
    const labels = rows.map((row) => row.textContent);
    expect(labels.indexOf('Nominal value')).toBe(labels.indexOf('Rate') + 1);
    expect(labels.indexOf('Nominal value')).toBeLessThan(labels.indexOf('Max paid'));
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

  it('rides the buy-mode balance block onto the CTA text, no field error row', async () => {
    // uAssetMax for the 10-YT quote is 2.01 UUSD; a 1 UUSD balance is short → overBalance.
    env.balances = { yt: 10n * 10n ** 18n, uAsset: 1n * 10n ** 18n, pol: 10n * 10n ** 18n };
    openDialog();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    // The reason is the CTA's own text (no trailing period — button copy carries no
    // sentence punctuation) and the CTA stays closed; no FieldError anywhere.
    const cta = await screen.findByRole('button', { name: 'Insufficient balance' });
    expect(cta.hasAttribute('disabled')).toBe(true);
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
    // Buy mode pays the asset side: the invalid flag belongs on the UUSD output, never the YT input.
    expect(screen.getByLabelText('Pay UUSD').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText(/flash swap yt-ccrb/i).getAttribute('aria-invalid')).toBeNull();
  });

  it('rides the sell-mode balance block onto the CTA text (sell pays YT)', async () => {
    // Sell pays YT: typing 10 YT against a 1 YT balance → overBalance.
    env.balances = { yt: 1n * 10n ** 18n, uAsset: 10n * 10n ** 18n, pol: 10n * 10n ** 18n };
    openDialog();
    // The mode toggle and the CTA share the label; the toggle item is not the CTA button.
    const sellToggle = screen
      .getAllByRole('button', { name: /sell yt/i })
      .find((node) => node.getAttribute('data-slot') !== 'button');
    fireEvent.click(sellToggle!);
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    const cta = await screen.findByRole('button', { name: 'Insufficient balance' });
    expect(cta.hasAttribute('disabled')).toBe(true);
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
    expect(screen.getByLabelText(/flash swap yt-ccrb/i).getAttribute('aria-invalid')).toBe('true');
  });

  it('rides a failed quote read onto the CTA as the liquidity reason', async () => {
    // A reverted quote leg (pool capacity) leaves no quote and no bound: the CTA states
    // the liquidity reason instead of sitting silently disabled.
    env.failed = true;
    openDialog();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10000000' },
    });
    const cta = await screen.findByRole('button', { name: 'Insufficient liquidity' });
    expect(cta.hasAttribute('disabled')).toBe(true);
  });
});
