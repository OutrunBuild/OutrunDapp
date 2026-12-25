// @vitest-environment jsdom
// Click-path budget for the swap card (docs/engineering/performance.md · 点击链路 RPC 预算).
// The card quotes over the browser RPC while it is open — the verse tuple, the pool key, the
// token decimals and the quote land before the CTA arms — so the ledger below holds only what
// the click itself waits for.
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
  walletOnOtherChain,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PublicClient } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, hookAbi, swapRouterAbi } from '../../lib/web3/abis';
import type { Locale } from '@/lib/data/site-data';
import { SwapPanel } from '../../components/verse/swap-panel';
import type { VerseBalances } from '../../components/verse/trade-balances';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  /** Runs when the click's alignment moves the wallet: the off-chain case flips its provider. */
  onSwitchChain: null as null | (() => void),
  // Per-case verse id: the session and quote caches are module state keyed on it, so two cases
  // on the same verse would warm each other's caches.
  verseId: '341',
  // The browser read client over the case's own fake chain, handed out by the module mock.
  browserClient: null as PublicClient | null,
}));

// Real timers carry the card's debounced quote and the background build, so a case settles for a
// second or two — more than vitest's default leaves on a slow runner. The ceiling stays under the
// quote layer's 10s refresh interval: fired inside a case, it would land a display read in the
// click window.
vi.setConfig({ testTimeout: 9_000 });

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    ...accountCenterMock().useAccountCenter(),
    switchChainAction: async () => {
      H.onSwitchChain?.();
      return true;
    },
  }),
}));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => H.browserClient,
  browserReadChainIds: () => [CLICK.CHAIN],
}));
// The SwapPanel tree reaches Privy's useWallets through modules it keeps; the provider-less
// shape (no wallets) keeps that hook quiet.
vi.mock('@privy-io/react-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@privy-io/react-auth')>();
  return { ...actual, useWallets: () => ({ wallets: [] }) };
});
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: H.verseId }) }));
vi.mock('../../components/verse/trade-balances', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/verse/trade-balances')>();
  return {
    ...actual,
    // The balance probe's landed shape for the uAsset sell leg: an exact read of 100 UUSD, so
    // the amount gate arms on '1'.
    useVerseBalances: () => LANDED,
  };
});

const E18 = 10n ** 18n;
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

/** The reads the open-time quote and the click issue, served from one selector table: the verse
 *  tuple, the pool key, token decimals, the hook's LP supply (zero — no spot leg), the router
 *  quote (1 UUSD in buys 0.01 MEME) and the sell leg's allowance. */
function swapChain(verseId: string) {
  H.verseId = verseId;
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute(),
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    {
      abi: swapRouterAbi,
      name: 'getHookPoolKey',
      result: [CLICK.UASSET, CLICK.MEME, 3000, 60, CLICK.HOOK],
    },
    { abi: hookAbi, name: 'cachedLpTotalSupply', result: 0n },
    { abi: swapRouterAbi, name: 'quoteSwap', result: [30n, E18, E18 / 100n, 0n, 0n, true, 0n, 0n] },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ]);
  H.browserClient = browserReadClient(chain);
  const snap = snapshotAtRequest(chain);
  H.onRequest = snap.onRequest;
  return { chain, snap };
}

/** Mount the card, type 1 UUSD and wait for the open-time quote to arm the CTA. */
async function armCta(): Promise<HTMLButtonElement> {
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
      viewChain: CLICK.CHAIN,
    }),
  );
  fireEvent.change(screen.getByLabelText('Pay UUSD'), { target: { value: '1' } });
  return waitFor(
    () => {
      const cta = document.querySelector<HTMLButtonElement>('.swap-panel__cta');
      if (cta?.textContent !== 'Swap') throw new Error('swap CTA not armed');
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
  H.onSwitchChain = null;
  H.browserClient = null;
});

describe('Swap: click → confirm.request', () => {
  it('a prewarmed draft costs one probe and no read round', async () => {
    const { chain, snap } = swapChain('341');
    setActiveEip1193Provider(chain.provider as never);
    const cta = await armCta();

    // The background build of this draft reads the allowance; once it has landed the click
    // reuses the product. The ledger must then stay still for a debounce window: the card's
    // quote and the build's own timer can fire late under load.
    await waitFor(() => expect(chain.count('call:allowance')).toBeGreaterThan(0), {
      timeout: 4_000,
    });
    await chain.quiet(600);
    chain.reset();
    fireEvent.click(cta);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    // probe only: the product was built and checked against this draft while the card was open,
    // so the click resolves it behind the alignment's hand-off and reads nothing.
    expect(snap.seen[0]).toEqual({ probes: 1, rounds: 1, calls: ['eth_chainId'] });
  });

  it('a cold build after the alignment costs one probe and the allowance round', async () => {
    const { chain, snap } = swapChain('342');
    // The wallet sits on another chain until the click's alignment moves it.
    const wallet = walletOnOtherChain(chain, 84532);
    H.onSwitchChain = wallet.align;
    setActiveEip1193Provider(wallet.provider as never);
    const cta = await armCta();

    await chain.quiet(600);
    chain.reset();
    fireEvent.click(cta);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    // probe · allowance: the allowance is the only read the send needs. The verse tuple its
    // context resolves is a deployment fact the open-time quote already read, and the browser
    // verse session keeps it, so a cold build does not read it again.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 2,
      calls: ['eth_chainId', 'call:allowance'],
    });
  });
});
