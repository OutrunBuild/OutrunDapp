// @vitest-environment jsdom
// Click-path budget for the POL flash swap (docs/engineering/performance.md · 点击链路 RPC 预算).
// Opening the dialog warms the write's session; the click re-reads the route quote it signs — by
// design the review, the calls and the receipt all come from that read — beside the alignment's
// probe.
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  browserReadClient,
  chainConfigMock,
  clickPathChain,
  silentComponentsMock,
  snapshotAtRequest,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
  verseRegistryRoute,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PublicClient } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, splitterAbi, swapRouterAbi } from '../../lib/web3/abis';
import { PolFlashSwapDialog } from '../../components/verse/pol-flash-swap-dialog';
import { sampleVerse } from '../support/verse';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  verseId: '371',
  // The browser read client over the case's own fake chain, handed out by the module mock.
  browserClient: null as PublicClient | null,
}));

// Real timers carry the dialog's debounced quote, so a case settles for a second or two — more
// than vitest's default leaves on a slow runner. The ceiling stays under the quote layer's 10s
// refresh interval: fired inside a case, it would land a display read in the click window.
vi.setConfig({ testTimeout: 9_000 });

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('@/lib/web3/chains', () =>
  chainConfigMock({ ...VERSE_ADDRESSES, MemeverseYTFlashSwapRouter: `0x${'ae'.repeat(20)}` }),
);
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => H.browserClient,
  browserReadChainIds: () => [CLICK.CHAIN],
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: H.verseId }) }));
vi.mock('../../components/verse/trade-balances', () => ({
  // Landed exact balances on every leg: the amount gates need real figures.
  useVerseBalances: () => {
    const exact = { base: 100n * 10n ** 18n, decimals: 18 };
    return {
      pol: 100,
      pt: 100,
      yt: 100,
      memecoin: 100,
      uAsset: 100,
      exact: { pol: exact, pt: exact, yt: exact, memecoin: exact, uAsset: exact },
    };
  },
}));

const E18 = 10n ** 18n;
const verse = sampleVerse({ chainId: CLICK.CHAIN, stage: 'unlocked', raiseAsset: 'UUSD' });

/** The reads the open-time quote and the click issue, served from one selector table: the verse
 *  tuple, the splitter's PT/YT/POL, token decimals, the pool keys and the router quote. Every
 *  `quoteSwap` answers the same shape — 1 unit in yields 0.5 out — which keeps each of the
 *  chained legs non-zero. */
function flashChain() {
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute(),
    {
      abi: splitterAbi,
      name: 'getPTAndYTAndPOL',
      result: [`0x${'ee'.repeat(20)}`, `0x${'ef'.repeat(20)}`, CLICK.POL],
    },
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    {
      abi: swapRouterAbi,
      name: 'getHookPoolKey',
      result: [CLICK.UASSET, CLICK.POL, 3000, 60, CLICK.HOOK],
    },
    { abi: swapRouterAbi, name: 'quoteSwap', result: [30n, E18, E18 / 2n, 0n, 0n, true, 0n, 0n] },
  ]);
  H.browserClient = browserReadClient(chain);
  const snap = snapshotAtRequest(chain);
  H.onRequest = snap.onRequest;
  return { chain, snap };
}

/** The action CTA shares its label with the Buy mode tab; the tab is a toggle-group item. */
function ctaButton(): HTMLButtonElement {
  const found = screen
    .getAllByRole('button', { name: 'Buy YT' })
    .find((node) => node.getAttribute('data-slot') === 'button');
  if (found == null) throw new Error('CTA not found');
  return found as HTMLButtonElement;
}

/** Open the dialog, type 1 YT and wait for the open-time quote to arm the CTA. */
async function openArmed(): Promise<HTMLButtonElement> {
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
  fireEvent.change(await screen.findByLabelText(new RegExp(`flash swap yt-${verse.symbol}`, 'i')), {
    target: { value: '1' },
  });
  return waitFor(
    () => {
      const cta = ctaButton();
      if (cta.hasAttribute('disabled')) throw new Error('CTA not armed');
      return cta;
    },
    { timeout: 4_000 },
  );
}

beforeEach(() => {
  H.request.mockClear();
  H.request.mockImplementation(async () => {
    H.onRequest?.();
  });
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
  H.onRequest = null;
  H.browserClient = null;
});

describe('PolFlashSwapDialog: click → confirm.request', () => {
  it('costs one probe and three quote rounds, the pool keys riding beside the probe', async () => {
    const { chain, snap } = flashChain();
    setActiveEip1193Provider(chain.provider as never);
    const cta = await openArmed();
    await chain.idle();

    chain.reset();
    fireEvent.click(cta);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe ‖ pool keys · flash leg · wrapper at the base size · wrapper at the slipped size:
    // each quote feeds the next, so each is its own round; the session the batch needs was
    // warmed when the dialog opened and resolves behind the alignment's hand-off.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 4,
      calls: [
        'eth_chainId',
        'call:getHookPoolKey',
        'call:getHookPoolKey',
        'call:quoteSwap',
        'call:quoteSwap',
        'call:quoteSwap',
      ],
    });
  });
});
