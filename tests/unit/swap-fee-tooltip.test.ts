// @vitest-environment jsdom
// Swap fee tooltip & effective net fee rate (docs/page-briefs/verse-trade.md):
//  - req.swap.fee-tooltip: persistent ⊙ InfoTip next to Fee rate (dynamic for primary pool,
//    static for auxiliary POL/PT pools), appending the on-chain opening-decay explanation while
//    `poolLaunchTimestamp + defaultLaunchFeeConfig` is active and clearing automatically at expiry.
//  - req.swap.effective-fee-rate: single Fee rate row reflects the effective net fee paid after
//    any referral discount, with no separate Referral discount row rendered.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import type { Hex } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LaunchFeeWindow, Locale } from '@/lib/data/site-data';
import { getCopy } from '../../components/global/copy';
import {
  formatSwapFeeTip,
  isLaunchFeeDecayActive,
  msUntilLaunchFeeDecayEnds,
} from '../../components/verse/swap-fee-tip';
import {
  fetchSwapQuote,
  type SwapQuoteContext,
  type SwapQuoteValue,
} from '../../components/verse/swap-live-quote';
import { SwapPanel } from '../../components/verse/swap-panel';
import sepoliaDeploy from '../../deployments/testnet/11155111.json';
import type { ContractReader } from '../../lib/web3/execution-reads';

const EOA = '0x00000000000000000000000000000000000000cc' as Hex;
const UASSET = '0x00000000000000000000000000000000000000aa' as Hex;
const MEME = '0x00000000000000000000000000000000000000bb' as Hex;
const ROUTER = '0x00000000000000000000000000000000000000ee' as Hex;
const HOOK = '0x00000000000000000000000000000000000000ff' as Hex;
const KERNEL = '0x0000000000000000000000000000000000000011' as Hex;
const E18 = 10n ** 18n;

const state = vi.hoisted(() => ({
  liveQuote: null as SwapQuoteValue | null,
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: EOA,
    chainId: 11155111,
    chainSupported: true,
    connectAction: () => undefined,
    switchChainAction: async () => false,
  }),
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    active: false,
    display: 'idle',
    reviewing: false,
    running: false,
    context: { txHash: null, review: null },
    reset: () => undefined,
  }),
  useClearOnConfirmed: () => undefined,
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => ({ request: async () => undefined }),
  useActiveEip1193Provider: () => null,
}));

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
    useVerseBalances: () => ({
      memecoin: 1000,
      uAsset: 1000,
      pol: 100,
      pt: 100,
      yt: 0,
      lp: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
      lpSupply: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
      vault: null,
      exact: {
        memecoin: { base: 1000n * E18, decimals: 18 },
        uAsset: { base: 1000n * E18, decimals: 18 },
        pol: { base: 100n * E18, decimals: 18 },
        pt: { base: 100n * E18, decimals: 18 },
        yt: null,
        lp: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
        vault: null,
      },
    }),
  };
});

vi.mock('../../components/verse/swap-live-quote', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/verse/swap-live-quote')>();
  return {
    ...actual,
    useSwapLiveQuote: (input: { amount: string }) => ({
      failed: false,
      value:
        state.liveQuote != null && input.amount === state.liveQuote.amount ? state.liveQuote : null,
    }),
  };
});

afterEach(() => {
  cleanup();
  state.liveQuote = null;
  vi.useRealTimers();
});

function renderSwapPanel(
  opts: {
    locale?: Locale;
    launchFeeWindow?: LaunchFeeWindow | null;
  } = {},
) {
  return render(
    createElement(SwapPanel, {
      locale: opts.locale ?? 'en',
      memecoinSymbol: 'MEME',
      memecoinName: 'Meme Token',
      uAssetSymbol: 'UUSD',
      price: 0.01,
      uAssetUsd: 1,
      memecoinBalance: null,
      uAssetBalance: null,
      reserves: [],
      reserveBalance: null,
      pol: null,
      viewChain: 11155111,
      launchFeeWindow: opts.launchFeeWindow ?? null,
    }),
  );
}

describe('req.swap.fee-tooltip', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T00:05:00Z'));
  });

  const nowSec = Math.floor(Date.parse('2027-01-01T00:05:00Z') / 1000);
  const activeWindow: LaunchFeeWindow = {
    launchTimestamp: nowSec - 300, // 5 min after launch
    decayDurationSeconds: 900, // 15 min window
    startFeeBps: 5000, // 50%
    minFeeBps: 100, // 1%
  };

  it('evaluates opening-decay boundaries cleanly', () => {
    expect(isLaunchFeeDecayActive(activeWindow, nowSec)).toBe(true);
    expect(msUntilLaunchFeeDecayEnds(activeWindow, nowSec * 1000)).toBe(600_000);
    // Exact expiry boundary is inactive (matches DynamicFeeMath.sol `elapsed >= decayDurationSeconds`).
    expect(isLaunchFeeDecayActive(activeWindow, activeWindow.launchTimestamp + 900)).toBe(false);
    expect(
      msUntilLaunchFeeDecayEnds(activeWindow, (activeWindow.launchTimestamp + 900) * 1000),
    ).toBeNull();
    // Disabled / malformed schedules stay inactive.
    expect(isLaunchFeeDecayActive(null, nowSec)).toBe(false);
    expect(isLaunchFeeDecayActive({ ...activeWindow, launchTimestamp: 0 }, nowSec)).toBe(false);
    expect(isLaunchFeeDecayActive({ ...activeWindow, decayDurationSeconds: 0 }, nowSec)).toBe(
      false,
    );
    expect(
      isLaunchFeeDecayActive({ ...activeWindow, startFeeBps: 100, minFeeBps: 100 }, nowSec),
    ).toBe(false);
    // NaN / out-of-range bps must fail closed rather than slipping past `<=` and rendering "NaN%".
    expect(isLaunchFeeDecayActive({ ...activeWindow, startFeeBps: Number.NaN }, nowSec)).toBe(
      false,
    );
    expect(isLaunchFeeDecayActive({ ...activeWindow, minFeeBps: Number.NaN }, nowSec)).toBe(false);
    expect(isLaunchFeeDecayActive({ ...activeWindow, startFeeBps: 12_000 }, nowSec)).toBe(false);
  });

  it('caps setTimeout steps when decayDurationSeconds exceeds 32-bit timer max (24.85d)', () => {
    const enCopy = getCopy('en').verseDesk;
    const longWindow: LaunchFeeWindow = {
      launchTimestamp: nowSec - 60,
      decayDurationSeconds: 30 * 24 * 3600, // 30 days (> 2^31 - 1 ms)
      startFeeBps: 5000,
      minFeeBps: 100,
    };
    renderSwapPanel({ locale: 'en', launchFeeWindow: longWindow });

    // Advance 1 second: an unguarded setTimeout overflows 32-bit int and fires after 1ms,
    // prematurely dropping the opening-decay notice.
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    const expected = formatSwapFeeTip({
      locale: 'en',
      memeTokenId: 'meme',
      launchFeeWindow: longWindow,
      openingDecayActive: true,
      copy: enCopy,
    });
    expect(screen.getByRole('button', { name: expected })).toBeTruthy();
  });

  it('formats dynamic vs static pool copy and interpolates on-chain opening decay config', () => {
    const enCopy = getCopy('en').verseDesk;
    const zhCopy = getCopy('zh').verseDesk;

    expect(
      formatSwapFeeTip({
        locale: 'en',
        memeTokenId: 'meme',
        launchFeeWindow: null,
        openingDecayActive: false,
        copy: enCopy,
      }),
    ).toBe(enCopy.swapFeeTipDynamic);

    expect(
      formatSwapFeeTip({
        locale: 'en',
        memeTokenId: 'pol',
        launchFeeWindow: null,
        openingDecayActive: false,
        copy: enCopy,
      }),
    ).toBe(enCopy.swapFeeTipStatic);

    // Owner-tuned non-default schedule renders its exact on-chain values, never hardcoded 50%/1%/15m.
    const customWindow: LaunchFeeWindow = {
      launchTimestamp: nowSec - 60,
      decayDurationSeconds: 600,
      startFeeBps: 4000,
      minFeeBps: 50,
    };
    const enOpening = formatSwapFeeTip({
      locale: 'en',
      memeTokenId: 'meme',
      launchFeeWindow: customWindow,
      openingDecayActive: true,
      copy: enCopy,
    });
    expect(enOpening).toContain(enCopy.swapFeeTipDynamic);
    expect(enOpening).toContain('40%');
    expect(enOpening).toContain('0.5%');
    expect(enOpening).toContain('10 min');

    const zhOpening = formatSwapFeeTip({
      locale: 'zh',
      memeTokenId: 'pt',
      launchFeeWindow: customWindow,
      openingDecayActive: true,
      copy: zhCopy,
    });
    expect(zhOpening).toContain(zhCopy.swapFeeTipStatic);
    expect(zhOpening).toContain('40%');
    expect(zhOpening).toContain('0.5%');
    expect(zhOpening).toContain('10 分钟');
  });

  it('renders a persistent ⊙ tooltip on Fee rate and clears the opening-decay note at expiry', () => {
    const enCopy = getCopy('en').verseDesk;
    renderSwapPanel({ locale: 'en', launchFeeWindow: activeWindow });

    const expectedOpening = formatSwapFeeTip({
      locale: 'en',
      memeTokenId: 'meme',
      launchFeeWindow: activeWindow,
      openingDecayActive: true,
      copy: enCopy,
    });
    expect(screen.getByRole('button', { name: expectedOpening })).toBeTruthy();

    // Advance past the remaining 10 minutes: the decay note clears automatically.
    act(() => {
      vi.advanceTimersByTime(600_000);
    });
    expect(screen.getByRole('button', { name: enCopy.swapFeeTipDynamic })).toBeTruthy();
  });

  it('renders the normal dynamic-fee tooltip even when no opening window is active', () => {
    const zhCopy = getCopy('zh').verseDesk;
    renderSwapPanel({ locale: 'zh', launchFeeWindow: null });
    expect(screen.getByRole('button', { name: zhCopy.swapFeeTipDynamic })).toBeTruthy();
  });
});

describe('req.swap.effective-fee-rate', () => {
  type QuoteSwapTuple = [bigint, bigint, bigint, bigint, bigint, boolean, bigint, bigint];

  function makeCtx(
    quote: QuoteSwapTuple,
    overrides: Partial<SwapQuoteContext> = {},
  ): SwapQuoteContext {
    const reader: ContractReader = {
      read: async ({ functionName }) => {
        if (functionName === 'quoteSwap') return quote;
        if (functionName === 'cachedLpTotalSupply') return 10n ** 21n;
        if (functionName === 'quoteAmountsForLiquidity') return [10n ** 21n, 10n ** 21n];
        throw new Error(`unexpected read ${functionName}`);
      },
    };
    return {
      chainId: 11155111,
      verseId: '7',
      reader,
      router: ROUTER,
      hook: HOOK,
      kernel: KERNEL,
      manifestVersion: sepoliaDeploy.abiVersion,
      tokenIn: UASSET,
      tokenOut: MEME,
      key: { currency0: UASSET, currency1: MEME, fee: 3000, tickSpacing: 60, hooks: HOOK },
      zeroForOne: true,
      decimalsIn: 18,
      decimalsOut: 18,
      cardDecimalsIn: 18,
      cardDecimalsOut: 18,
      amountIn: 1_000n * E18,
      amount: '1000',
      ...overrides,
    };
  }

  it('folds referral discount into effective feeBps when protocol fee settles on input', async () => {
    // 100 bps (1.00%) gross on 1000 UUSD: LP = 6.5, gross protocol = 3.5, discount = 0.5 → net = 9.5 (95 bps).
    const quote = await fetchSwapQuote(
      makeCtx([
        100n,
        1_000n * E18,
        50_000n * E18,
        3n * E18, // net protocol fee (3.5 - 0.5)
        (65n * E18) / 10n, // LP fee (6.5)
        true,
        1n * E18,
        E18 / 2n, // 0.5 discount
      ]),
      EOA,
    );
    expect(quote.feeBps).toBe(95n);
  });

  it('folds referral discount into effective feeBps when protocol fee settles on output', async () => {
    // Selling 1000 MEME for ~100 UUSD: 100 bps gross, LP = 6.5 MEME, net protocol = 0.30 UUSD, discount = 0.05 UUSD → 95 bps.
    const quote = await fetchSwapQuote(
      makeCtx(
        [
          100n,
          1_000n * E18,
          (997n * E18) / 10n,
          (3n * E18) / 10n,
          (65n * E18) / 10n,
          false,
          (1n * E18) / 10n,
          (5n * E18) / 100n,
        ],
        { tokenIn: MEME, tokenOut: UASSET, zeroForOne: false },
      ),
      EOA,
    );
    expect(quote.feeBps).toBe(95n);
  });

  it('preserves exact effective feeBps across the full [100..9000] fee range and both protocol-fee sides', async () => {
    // Property over OrdinarySwapMath exact-in settlement: for any gross feeBps in [100..9000]
    // (including 50% opening decay) and any referral discount share up to 15% of total fee,
    // net effective fee must equal `feeBps - discountBps` within ±1 bps on BOTH fee-on-input and
    // fee-on-output paths (converting via poolAmountIn/swapOut distorts 50% opening fee by >200 bps).
    const feeLevels = [100n, 300n, 1500n, 5000n, 7500n, 9000n];
    const discountShareBps = [0n, 250n, 500n, 1000n, 1500n];
    const amountIn = 1_000_000n * E18;
    const spotNum = 7n;
    const spotDen = 3n;

    for (const feeBps of feeLevels) {
      const protocolFeeBps = (feeBps * 3500n) / 10_000n;
      const lpFeeBps = feeBps - protocolFeeBps;
      for (const share of discountShareBps) {
        const expectedDiscountBps = (feeBps * share) / 10_000n;
        const expectedEffective = feeBps - expectedDiscountBps;

        // 1) protocolFeeOnInput = true
        const grossInputFee = (amountIn * feeBps) / 10_000n;
        const grossProtocolIn = (grossInputFee * protocolFeeBps) / feeBps;
        const lpFeeIn = grossInputFee - grossProtocolIn;
        const discountIn = (grossInputFee * share) / 10_000n;
        const netProtocolIn = grossProtocolIn - discountIn;
        const coreIn1 = amountIn - lpFeeIn - netProtocolIn;
        const out1 = (coreIn1 * spotNum) / spotDen;
        const qIn = await fetchSwapQuote(
          makeCtx([feeBps, amountIn, out1, netProtocolIn, lpFeeIn, true, 0n, discountIn], {
            amountIn,
            amount: '1000000',
          }),
          EOA,
        );
        expect(Number(qIn.feeBps)).toBeGreaterThanOrEqual(Number(expectedEffective) - 1);
        expect(Number(qIn.feeBps)).toBeLessThanOrEqual(Number(expectedEffective) + 1);

        // 2) protocolFeeOnInput = false (matches OrdinarySwapMath.deriveFinalSettlement)
        const lpFeeOutPath = (amountIn * lpFeeBps) / 10_000n;
        const coreIn2 = amountIn - lpFeeOutPath;
        const coreGrossOut = (coreIn2 * spotNum) / spotDen;
        const undiscountedNetOut = (coreGrossOut * (10_000n - feeBps)) / (10_000n - lpFeeBps);
        const grossProtocolOut = coreGrossOut - undiscountedNetOut;
        const discountOut = (grossProtocolOut * expectedDiscountBps) / protocolFeeBps;
        const netProtocolOut = grossProtocolOut - discountOut;
        const finalOut = coreGrossOut - netProtocolOut;
        const qOut = await fetchSwapQuote(
          makeCtx(
            [feeBps, amountIn, finalOut, netProtocolOut, lpFeeOutPath, false, 0n, discountOut],
            {
              tokenIn: MEME,
              tokenOut: UASSET,
              zeroForOne: false,
              amountIn,
              amount: '1000000',
            },
          ),
          EOA,
        );
        expect(Number(qOut.feeBps)).toBeGreaterThanOrEqual(Number(expectedEffective) - 1);
        expect(Number(qOut.feeBps)).toBeLessThanOrEqual(Number(expectedEffective) + 1);
      }
    }
  });

  it('preserves raw feeBps when referral discount is zero', async () => {
    const quote = await fetchSwapQuote(
      makeCtx([100n, 1_000n * E18, 50_000n * E18, 0n, 0n, true, 0n, 0n]),
      EOA,
    );
    expect(quote.feeBps).toBe(100n);
  });

  it('shows only the single effective Fee rate row and omits any separate referral discount row', () => {
    state.liveQuote = {
      out: 50_000n * E18,
      feeBps: 95n,
      spotOutPerIn: 50,
      decimalsIn: 18,
      decimalsOut: 18,
      cardDecimalsIn: 18,
      cardDecimalsOut: 18,
      amount: '1000',
      key: 'test',
      at: Date.now(),
    };

    renderSwapPanel({ locale: 'en' });
    fireEvent.change(screen.getByLabelText('Pay UUSD'), { target: { value: '1000' } });

    expect(screen.getByText('0.95%')).toBeTruthy();
    expect(screen.queryByText(/Referral discount/i)).toBeNull();
    expect(screen.queryByText(/推荐折扣/)).toBeNull();
  });
});
