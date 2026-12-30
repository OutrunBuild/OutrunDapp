// @vitest-environment jsdom
// Split-mode ProtectionExitDialog settles on the router quote read at click time. The live
// quote hook can drift (or be stale) while the click's session/quote reads run; the confirm
// rows and the staged review must show the same quote the calldata floors were built from,
// never the pre-click live/reference values.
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
import { sampleVerse } from '../support/verse';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, swapRouterAbi } from '../../lib/web3/abis';
import { getCopy } from '../../components/global/copy';
import { ProtectionExitDialog } from '../../components/portfolio/protection-exit-dialog';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  liveQuote: { base: 10, quote: 20 } as { base: number; quote: number } | null,
  review: null as unknown,
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CLICK.CHAIN, setPageChain: () => undefined }),
}));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => ({
  TxConfirmDialog: (props: { review?: unknown }) => {
    H.review = props.review;
    return null;
  },
  useTxConfirm: () => ({
    request: H.request,
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
}));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('next/navigation', () => ({ useParams: () => ({}) }));
vi.mock('@/components/verse/pool-remove-quote', () => ({
  usePoolRemoveQuote: () => ({ quote: H.liveQuote }),
}));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));

const E = 10n ** 18n;

beforeEach(() => {
  H.request.mockClear();
  H.liveQuote = { base: 10, quote: 20 };
  H.review = null;
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

describe('ProtectionExitDialog split review settles on the click quote', () => {
  it('replaces the live quote with the click-time router quote in the receive box and review', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute(),
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 10n ** 30n },
      { abi: swapRouterAbi, name: 'quoteExactAmountsForLiquidity', result: [2n * E, 4n * E] },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    const action = getCopy('en').portfolio.action;

    render(
      createElement(ProtectionExitDialog, {
        locale: 'en',
        triggerLabel: 'Open exit',
        context: {
          verse: sampleVerse({ id: 'verse-77', chainId: CLICK.CHAIN, stage: 'unlocked' }),
          pol: { uAssetPerPol: 1 } as never,
          price: null,
          uAssetUsd: null,
          chainId: CLICK.CHAIN,
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open exit' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: action.exitModeSplit.replace('{m}', 'SMPL').replace('{u}', 'UUSD'),
      }),
    );
    fireEvent.change(await screen.findByLabelText(`${action.exitTitle} POL-SMPL`), {
      target: { value: '1' },
    });

    // Before the click the live quote drives the receive box.
    expect(screen.getByLabelText(`${action.exitReceive} SMPL`).textContent).toContain('10');
    expect(screen.getByLabelText(`${action.exitReceive} UUSD`).textContent).toContain('20');

    fireEvent.click(screen.getByRole('button', { name: action.exitCta }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    await chain.idle();

    // The click quote (2 memecoin / 4 UUSD) now wins over the stale live quote.
    await waitFor(() => {
      expect(screen.getByLabelText(`${action.exitReceive} SMPL`).textContent).toContain('2');
      expect(screen.getByLabelText(`${action.exitReceive} UUSD`).textContent).toContain('4');
    });
    const review = H.review as {
      output?: Array<{ amount: string; symbol?: string }>;
      min?: { value: string };
    };
    expect(review.output?.map((leg) => leg.amount)).toEqual(['2', '4']);
    expect(review.min?.value).toBe('1.99 SMPL + 3.98 UUSD');
  });
});
