// @vitest-environment jsdom
// b15-2: spec.review.minOutput is human-readable review metadata across the write flows
// (pol-mint: `${formatUnits(outDesired, polDecimals)} ${polSymbol}`; swap-panel, psm-swap,
// redeem-*-dialogs all format units + symbol). In the flash dialog it embeds raw base-unit
// bigints for buy YT and sell POL, and the uAsset-sell branch reports minPolOut (the wrapper's
// required POL input) instead of uAssetMin (what the user receives)
// (components/verse/pol-flash-swap-dialog.tsx:505-508).
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Verse } from '@/lib/data/site-data';
import { sampleVerse } from '../support/verse';
import { PolFlashSwapDialog } from '../../components/verse/pol-flash-swap-dialog';

const env = vi.hoisted(() => ({
  balances: null as null | { yt: bigint; uAsset: bigint; pol: bigint },
  requests: [] as Array<{ review?: { minOutput?: string }; minOutput?: string }>,
}));

vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: '1' }) }));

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
      env.requests.push(spec as (typeof env.requests)[number]);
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
  // Distinguishable bounds: for the uAsset sell case minPolOut (wrapper POL required) is
  // 0.5 POL while uAssetMin (what the user receives) is 3.96 UUSD.
  const UASSET_MIN = 396n * 10n ** 16n;
  const WRAPPER_POL_IN = 5n * 10n ** 17n;
  const POL_MIN = 99n * 10n ** 16n;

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
      if (yt <= 0n) return { ...staticPart, quote: null, read: async () => null };
      const base = {
        mode: input.mode,
        asset: input.asset,
        input: { ytAmount: yt, slippageBps: input.slippageBps },
        polCost: 10n ** 18n,
        feeBps: 30n,
        flashZeroForOne: false,
      };
      const quote =
        input.asset === 'pol'
          ? input.mode === 'buy'
            ? { ...base, asset: 'pol' as const, maxPolIn: 101n * 10n ** 16n }
            : {
                ...base,
                asset: 'pol' as const,
                polOut: POL_MIN,
                minPolOut: POL_MIN,
              }
          : input.mode === 'buy'
            ? {
                ...base,
                asset: 'uasset' as const,
                maxPolIn: 101n * 10n ** 16n,
                uAssetMax: 201n * 10n ** 16n,
                wrapperZeroForOne: true,
              }
            : {
                ...base,
                asset: 'uasset' as const,
                polOut: 2n * 10n ** 18n,
                minPolOut: WRAPPER_POL_IN,
                uAssetMin: UASSET_MIN,
                wrapperZeroForOne: true,
              };
      return { ...staticPart, quote, read: async () => quote };
    },
  };
});

const verse: Verse = sampleVerse({ symbol: 'CCRB', raiseAsset: 'UUSD' });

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

function selectSell() {
  const sellToggle = screen
    .getAllByRole('button', { name: /sell yt/i })
    .find((node) => node.getAttribute('data-slot') !== 'button');
  fireEvent.click(sellToggle!);
}

beforeEach(() => {
  env.balances = { yt: 100n * 10n ** 18n, uAsset: 100n * 10n ** 18n, pol: 100n * 10n ** 18n };
  env.requests.length = 0;
});

afterEach(cleanup);

async function submitAndGetSpec() {
  // The CTA carries data-slot="button" and the mode label (Buy YT / Sell YT); the mode
  // toggle item shares the label without data-slot="button".
  const target = await vi.waitFor(() => {
    const found = screen
      .getAllByRole('button')
      .find(
        (node) =>
          node.getAttribute('data-slot') === 'button' &&
          /^(Buy|Sell) YT$/.test((node.textContent ?? '').trim()) &&
          !node.hasAttribute('disabled'),
      );
    if (!found) throw new Error('CTA not found');
    return found as HTMLButtonElement;
  });
  fireEvent.click(target);
  await vi.waitFor(() => expect(env.requests).toHaveLength(1));
  return env.requests[0]!;
}

describe('b15-2: spec.review.minOutput formatting and token', () => {
  it('buy YT: formats the exact YT output with its decimals instead of raw base units', async () => {
    openDialog();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    const spec = await submitAndGetSpec();
    expect(spec.review?.minOutput).toBe('10 YT-CCRB');
  });

  it('sell POL: formats minPolOut instead of raw base units', async () => {
    openDialog();
    selectSell();
    fireEvent.click(await screen.findByRole('button', { name: 'Select Token · UUSD' }));
    fireEvent.click(screen.getByRole('button', { name: /POL-CCRB/ }));
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    const spec = await submitAndGetSpec();
    expect(spec.review?.minOutput).toBe('0.99 POL-CCRB');
  });

  it('sell uAsset: reports the uAsset floor the user receives, not the wrapper POL input', async () => {
    openDialog();
    selectSell();
    fireEvent.change(await screen.findByLabelText(/flash swap yt-ccrb/i), {
      target: { value: '10' },
    });
    const spec = await submitAndGetSpec();
    expect(spec.review?.minOutput).toBe('3.96 UUSD');
  });
});
