// @vitest-environment jsdom
// Repro for cross-components-verse-48: PoolRemoveLiquidityDialog's confirm review (and Min
// received row / receipt rows) are built from the render-time usePoolRemoveQuote value, while
// prepareRemove re-reads the router quote at click time for the signed amount0Min/amount1Min.
// A pool move between render and click therefore confirms stale receive amounts against fresh,
// possibly much lower floors.
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  chainConfigMock,
  clickPathChain,
  silentComponentsMock,
  txCenterMock,
  txSuccessGateMock,
  verseRegistryRoute,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { setActiveEip1193Provider } from '@/lib/web3/active-provider';
import { erc20ReadAbi, swapRouterAbi } from '@/lib/web3/abis';
import { formatAmount } from '@/components/global/signal-ui';
import { getCopy } from '@/components/global/copy';
import { PoolRemoveLiquidityDialog } from '@/components/verse/pool-remove-liquidity-dialog';

const H = vi.hoisted(() => ({
  specs: [] as Array<{ calls: Array<{ target: string; callData: string }> }>,
  review: null as null | {
    kind: string;
    output: Array<{ label: string; amount: string; symbol?: string }>;
  },
  verseId: '345',
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => ({
  useTxConfirm: () => ({
    request: async (spec: unknown) => {
      H.specs.push(spec as never);
    },
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
  // Capture the review prop the host passes to TxConfirmDialog.
  TxConfirmDialog: (props: { review: never }) => {
    H.review = props.review;
    return null;
  },
}));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: H.verseId }) }));
vi.mock('@/components/verse/trade-balances', () => ({
  useVerseBalances: () => {
    const exact = { base: 100n * 10n ** 18n, decimals: 18 };
    return {
      memecoin: 100,
      uAsset: 100,
      lp: { main: 100 },
      exact: { memecoin: exact, uAsset: exact, lp: { main: exact } },
    };
  },
}));
// The live quote the form renders with: the pool was at base=5, quote=10 when it landed.
vi.mock('@/components/verse/pool-remove-quote', () => ({
  usePoolRemoveQuote: () => ({ quote: { base: 5, quote: 10, ratio: 2 } }),
}));

beforeEach(() => {
  H.specs = [];
  H.review = null;
  H.verseId = '345';
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

const E = 10n ** 18n;
const mainPool = { pool: 'main', baseSymbol: 'SMPL', quoteSymbol: 'UUSD', lpPerQuote: 0.5 };

function liquidityChain() {
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute({ memecoin: `0x${'e1'.repeat(20)}` }),
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: swapRouterAbi, name: 'lpToken', result: `0x${'e3'.repeat(20)}` },
    // Click-time router quote: 1e18 LP now returns 1 base + 2 quote (pool moved down).
    { abi: swapRouterAbi, name: 'quoteExactAmountsForLiquidity', result: [1n * E, 2n * E] },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ]);
  setActiveEip1193Provider(chain.provider as never);
  return chain;
}

describe('cross-components-verse-48: confirm review must use the click-time quote that sets the floors', () => {
  it('confirm output reflects the click-time quote (1 base + 2 quote), not the stale render quote (5 + 10)', async () => {
    const chain = liquidityChain();
    const locale = 'en' as const;
    const copy = getCopy(locale).verseDesk;
    render(
      createElement(PoolRemoveLiquidityDialog, {
        locale,
        pool: mainPool as never,
        pol: null,
        price: 2,
        uAssetUsd: 1,
        viewChain: CLICK.CHAIN,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: copy.removeLiquidity }));
    fireEvent.change(
      await screen.findByLabelText(`${copy.removeLiquidityDialogTitle} SMPL/UUSD LP`),
      { target: { value: '1' } },
    );
    const dialog = await screen.findByRole('dialog');
    await chain.idle();
    chain.reset();

    // Sanity: the render-time display shows the stale quote before the click.
    expect(dialog.textContent).toContain(formatAmount(5, locale));
    expect(dialog.textContent).toContain(formatAmount(10, locale));

    fireEvent.click(within(dialog).getByRole('button', { name: copy.removeLiquidity }));
    await waitFor(() => expect(H.specs.length).toBe(1));

    expect(H.review).not.toBeNull();
    const amounts = H.review!.output.map((leg) => leg.amount);
    // The signed floors come from the fresh 1/2 quote (see prepareRemove), so the review
    // the user confirms must describe the same 1 base + 2 quote settlement.
    expect(amounts).toEqual([`≈ ${formatAmount(1, locale)}`, `≈ ${formatAmount(2, locale)}`]);
    // The form's own receive box follows the same settled quote.
    await waitFor(() => {
      expect(within(dialog).getByLabelText(`${copy.mintYouReceive} SMPL`).textContent).toBe(
        formatAmount(1, locale),
      );
    });
    expect(within(dialog).getByLabelText(`${copy.mintYouReceive} UUSD`).textContent).toBe(
      formatAmount(2, locale),
    );
  });
});
