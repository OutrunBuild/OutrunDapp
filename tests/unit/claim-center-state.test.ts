// @vitest-environment jsdom
// ClaimCenter state-machine regression lock (component level): a failed first read raises
// the failed latch and the failed copy replaces the rows; a window-focus re-read
// that succeeds must CLEAR the latch and render the rows (the failed copy promises refocus
// recovery — the clear-on-success write in the read effect's success branch); and a
// re-read that fails after success re-raises the latch. Without the clear-on-success
// write the latch is sticky until an account/chain switch and the failure copy shadows
// already-landed data. Mocked at the same seams as faucet-claims-degrade.test.ts.
// The tab-standing group locks the fifth tab as standing: it renders whatever the read's
// state is — an empty wallet, a failed gating read or an unproven empty round all keep the tab
// up, and no error copy may render on emptiness. Terminal-round discrimination is asserted
// through the context probe (READING vs ROUND_FAILED vs LANDED), so a regression back to
// "empty classed as failed" fails these tests instead of passing vacuously. The dialog test
// covers an open progress/receipt dialog across an empty re-read and after close: the tab
// stands throughout.
import { renderClaimCenter } from '../support/claim-center-render';
import { createElement, StrictMode, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import {
  ClaimCenterPanel,
  ClaimCenterProvider,
  ClaimTabBadge,
  useClaimCenter,
  useClaimTabAvailable,
} from '../../components/verse/claim-center';
import { VerseTabs } from '../../components/verse/verse-tabs';
import { notifyVerseWrite } from '../../components/global/verse-write-signal';

const CHAIN_ID = 11155111;
const LAUNCHER = '0x00000000000000000000000000000000000000a1';
const EOA = '0x00000000000000000000000000000000000000cc';
const U_ASSET = '0x00000000000000000000000000000000000000b2';
const MEMECOIN = '0x00000000000000000000000000000000000000c3';
const ROUTER = '0x00000000000000000000000000000000000000d4';
const SPLITTER = '0x00000000000000000000000000000000000000e5';
const POL = '0x00000000000000000000000000000000000000f6';
const HOOK = '0x00000000000000000000000000000000000000a7';
const ZERO_SLOT = '0x0000000000000000000000000000000000000000000000000000000000000000';
const SCOPED_PREVIEW = '1000000000000000000'; // 1 whole memecoin via BigInt(String(...))

const FAILED_COPY = 'Failed to read claimable items. Switch tabs or refocus to retry.';
const PREORDER_TITLE = 'Preorder unlock';
const CLAIM_TAB_NAME = 'Claim Center';

const state = vi.hoisted(() => ({
  account: null as string | null,
  failReads: false,
  addressReads: 0,
  /** Scoped msg.sender preview (claimablePreorderMemecoin) — '0' = empty wallet */
  scopedPreview: '1000000000000000000',
  /** multicall slot 2 (userPreorderData) failure injection — an unprovable-empty round */
  failPreorderSlot: false,
  /** LP-lane fixture: router + POLSplitter configured and the verse tuple carries POL —
   *  the read effect then appends the main + POL/uAsset lane slots after the base nine */
  withLpLanes: false,
  /** aux lane (POL/uAsset) preview-slot failure injection — an unprovable-empty round */
  failAuxLane: false,
  readerByChain: new Map<number, unknown>(),
  tx: {
    active: false,
    display: 'idle' as string,
    reviewing: false,
    running: false,
    context: { txHash: null, review: null, errorKind: undefined as string | undefined },
    reset: () => undefined,
    executeDirect: vi.fn(),
  },
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: state.account !== null,
    address: state.account,
    connectAction: () => undefined,
  }),
}));

// The claim center's chain scope is the page chain (the wallet follows silently).
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CHAIN_ID, setPageChain: vi.fn() }),
}));

vi.mock('@/components/global/wallet-provider-reader', () => ({
  useBrowserReader: (chainId: number | null) => {
    if (chainId == null) return null;
    // Stable per chainId — mirrors the production useMemo so the read effect's
    // providerReader dep does not churn across renders.
    if (!state.readerByChain.has(chainId)) {
      state.readerByChain.set(chainId, {
        client: {
          multicall: async () => [
            { status: 'success', result: 6n }, // uAsset decimals (base identity)
            { status: 'success', result: 18n }, // memecoin decimals (base identity)
            state.failPreorderSlot
              ? { status: 'failure', result: null } // userPreorderData (funds, claimed)
              : { status: 'success', result: [0n, 0n] },
            { status: 'success', result: [0n, 0n] }, // userGenesisData
            { status: 'success', result: 0n }, // totalNormalFunds
            { status: 'success', result: 0n }, // totalNormalClaimableYT
            { status: 'success', result: true }, // normalYTClaimed
            { status: 'success', result: [0n, 0n] }, // normalFeeStates
            { status: 'success', result: [0n, 0n] }, // userNormalFeeClaims
            // LP lanes (router configured): main pool then POL/uAsset — preview + key each,
            // then the POL decimals slot. The PT address read reuses reader.read, which
            // returns the scoped preview string (not address-shaped) → PT lanes skipped.
            ...(state.withLpLanes
              ? [
                  { status: 'success', result: [0n, 0n] }, // main previewClaimableFees
                  { status: 'success', result: [U_ASSET, MEMECOIN, 3000n, 10n, HOOK] }, // main getHookPoolKey
                  state.failAuxLane
                    ? { status: 'failure', result: null } // POL lane previewClaimableFees
                    : { status: 'success', result: [0n, 0n] },
                  { status: 'success', result: [POL, U_ASSET, 3000n, 10n, HOOK] }, // POL lane key
                  { status: 'success', result: 18n }, // POL decimals
                ]
              : []),
          ],
          getStorageAt: async () => ZERO_SLOT,
        },
        reader: { read: async () => state.scopedPreview },
        addresses: {
          MemeverseLauncher: LAUNCHER,
          ...(state.withLpLanes ? { MemeverseSwapRouter: ROUTER, POLSplitter: SPLITTER } : {}),
        },
      });
    }
    return state.readerByChain.get(chainId);
  },
}));

vi.mock('@/lib/web3/execution-reads', () => ({
  // The live read's PT lookup rides the shared deployment-constant cache in production;
  // these cases stub the cache out (every read goes straight to the fake reader).
  readStaticCall: (
    reader: { read: (call: unknown) => Promise<unknown> },
    _chainId: number,
    call: unknown,
  ) => reader.read(call),
  // The first read of every round: the failure injection point (a throw lands the whole
  // round in the failed state, exactly like a real RPC failure).
  readVerseAddresses: async () => {
    state.addressReads += 1;
    if (state.failReads) throw new Error('rpc down');
    return {
      uAsset: U_ASSET,
      memecoin: MEMECOIN,
      ...(state.withLpLanes ? { pol: POL } : {}),
    };
  },
  readPoolKey: async () => {
    throw new Error('not exercised');
  },
}));

vi.mock('@/lib/data/verse-reads', () => ({
  readVerseLockedAt: async () => null,
}));

vi.mock('@/lib/web3/chains', () => ({
  verseExecutionChains: () => [CHAIN_ID],
  verseSwitchChainId: () => CHAIN_ID,
  executionChainId: (governanceChain: number) => governanceChain,
  getClientChainConfig: (chainId: number) => ({
    status: 'ok',
    config: {
      viemChain: { id: chainId, name: 'Test Chain' },
      contracts: {
        status: 'deployed',
        abiVersion: 'test',
        addresses: { MemeverseLauncher: LAUNCHER },
      },
    },
  }),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => state.tx,
  useClearOnConfirmed: () => undefined,
}));

vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));

vi.mock('@/components/global/write-session', () => ({
  probeVerseChain: async () => CHAIN_ID,
}));

/** Provider + VerseTabs integration: the claim item's visibility is a VerseTabs concern
 *  (useClaimTabAvailable), so the visibility tests need the real tab bar — plus the real
 *  panel in the claim slot. */
function renderCenterWithTabs(initialTab?: 'claim') {
  render(
    createElement(ClaimCenterProvider, {
      verseIdParam: '123',
      governanceChain: CHAIN_ID,
      viewChain: CHAIN_ID,
      deployedChainIds: null,
      memecoinSymbol: 'MEME',
      uAssetSymbol: 'UUSD',
      children: createElement('div', {}, [
        createElement(VerseTabs, {
          locale: 'en' as Locale,
          initialTab,
          claimBadge: null,
          children: {
            liquidity: createElement('div', {}, 'LIQUIDITY_PANEL'),
            pol: createElement('div', {}, 'POL_PANEL'),
            vault: null,
            dao: null,
            claim: createElement('div', {}, [
              'CLAIM_PANEL',
              createElement(ClaimCenterPanel, {
                locale: 'en' as Locale,
                verseIdParam: '123',
                governanceChain: CHAIN_ID,
                viewChain: CHAIN_ID,
                deployedChainIds: null,
                harness: null,
                prices: null,
                pendingFees: null,
                memecoinSymbol: 'MEME',
                uAssetSymbol: 'UUSD',
              }),
            ]),
          },
        }),
        createElement(TabProbe),
      ]),
    }),
  );
}

/** Context probe mirroring VerseTabs' consumption: the tab is STANDING
 *  (the fee-distribution card is permanent), so the probe's value is the read
 *  round's terminal state (READING / ROUND_FAILED / LANDED); visibility does not track it. */
function TabProbe() {
  const ctx = useClaimCenter();
  const round =
    ctx == null ? 'NO_CTX' : ctx.liveKnown ? 'LANDED' : ctx.liveFailed ? 'ROUND_FAILED' : 'READING';
  return createElement(
    'div',
    {},
    `${useClaimTabAvailable() ? 'TAB_AVAILABLE' : 'TAB_HIDDEN'}:${round}`,
  );
}

const focusWindow = () => fireEvent(window, new Event('focus'));

// jsdom lacks the two platform pieces the ?tab= deep-link scroll effect needs
// (scrollIntoView + the ResizeObserver align loop) — the visibility tests mount VerseTabs
// with initialTab, so provide inert stubs.
Element.prototype.scrollIntoView = vi.fn();
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
window.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;

beforeEach(() => {
  state.account = EOA;
  state.failReads = false;
  state.addressReads = 0;
  state.scopedPreview = SCOPED_PREVIEW;
  state.failPreorderSlot = false;
  state.withLpLanes = false;
  state.failAuxLane = false;
  state.readerByChain.clear();
});

afterEach(() => {
  cleanup();
});

describe('ClaimCenter read scope', () => {
  const committed: boolean[] = [];
  function Probe() {
    const ctx = useClaimCenter();
    useLayoutEffect(() => {
      committed.push(ctx?.live != null);
    });
    return createElement(ClaimTabBadge, { locale: 'en' });
  }
  const tree = (verseIdParam = '123') =>
    createElement(ClaimCenterProvider, {
      verseIdParam,
      governanceChain: CHAIN_ID,
      viewChain: CHAIN_ID,
      deployedChainIds: null,
      memecoinSymbol: 'MEME',
      uAssetSymbol: 'UUSD',
      children: createElement(Probe),
    });
  const badge = () => document.querySelector('.claim-tab-badge');

  it('reads again after reconnecting the same account without a focus or write event', async () => {
    const view = render(tree());
    await waitFor(() => expect(badge()?.textContent).toBe('1'));
    state.account = null;
    view.rerender(tree());
    expect(badge()).toBeNull();
    state.account = EOA;
    view.rerender(tree());
    await waitFor(() => expect(badge()?.textContent).toBe('1'));
    expect(state.addressReads).toBe(2);
  });

  it('does not suppress the replacement read when StrictMode cancels the first effect', async () => {
    render(createElement(StrictMode, {}, tree()));
    await waitFor(() => expect(badge()?.textContent).toBe('1'));
  });

  it.each(['account', 'verse'])(
    'does not commit previous entitlements on %s switch',
    async (change) => {
      const view = render(tree());
      await waitFor(() => expect(badge()?.textContent).toBe('1'));
      committed.length = 0;
      if (change === 'account') state.account = '0x00000000000000000000000000000000000000dd';
      state.scopedPreview = '0';
      view.rerender(tree(change === 'verse' ? '456' : '123'));
      expect(committed[0]).toBe(false);
    },
  );

  it('does not show a stale count when re-reading fails after success', async () => {
    render(tree());
    await waitFor(() => expect(badge()?.textContent).toBe('1'));
    state.failReads = true;
    focusWindow();
    await waitFor(() => expect(badge()).toBeNull());
  });
});

describe('ClaimCenter failed-latch state machine', () => {
  it('a failed first read raises the latch: the failed copy replaces the rows', async () => {
    state.failReads = true;
    renderClaimCenter({ chainId: CHAIN_ID, memecoinSymbol: 'MEME' });

    // The read must actually reach the RPC seam (not an unconnected gate shortcut).
    await waitFor(() => expect(state.addressReads).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByText(FAILED_COPY)).toBeDefined());
    expect(screen.queryByText(PREORDER_TITLE)).toBeNull();
  });

  it('a focus re-read that succeeds clears the latch and renders the rows', async () => {
    state.failReads = true;
    renderClaimCenter({ chainId: CHAIN_ID, memecoinSymbol: 'MEME' });
    await waitFor(() => expect(screen.getByText(FAILED_COPY)).toBeDefined());

    state.failReads = false;
    focusWindow();
    await waitFor(() => expect(screen.getByText(PREORDER_TITLE)).toBeDefined());
    expect(screen.queryByText(FAILED_COPY)).toBeNull();
    // The focus event really re-ran the read round (nonce bump), not a stale render.
    expect(state.addressReads).toBeGreaterThanOrEqual(2);
  });

  it('a re-read that fails after success re-raises the latch', async () => {
    renderClaimCenter({ chainId: CHAIN_ID, memecoinSymbol: 'MEME' });
    await waitFor(() => expect(screen.getByText(PREORDER_TITLE)).toBeDefined());

    state.failReads = true;
    focusWindow();
    await waitFor(() => expect(screen.getByText(FAILED_COPY)).toBeDefined());
    // The failed branch takes priority over already landed rows.
    expect(screen.queryByText(PREORDER_TITLE)).toBeNull();
  });
});

describe('ClaimCenter post-write re-read', () => {
  it('a confirmed verse write re-reads the entitlements: a claimed-out card disappears', async () => {
    renderClaimCenter({ chainId: CHAIN_ID, memecoinSymbol: 'MEME' });
    await waitFor(() => expect(screen.getByText(PREORDER_TITLE)).toBeDefined());
    const before = state.addressReads;

    // Chain state after the claim: the wallet has nothing left to claim, and the write
    // signal (the tx center's chokepoint) bumps.
    state.scopedPreview = '0';
    notifyVerseWrite();

    // The read round really re-ran, and the empty result drops the card instead of pinning
    // the pre-claim numbers.
    await waitFor(() => expect(state.addressReads).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByText(PREORDER_TITLE)).toBeNull());
  });
});

describe('ClaimCenter tab standing (fee-distribution card is permanent)', () => {
  it('a zero-participation wallet keeps the claim tab standing — no error copy', async () => {
    // All gating reads succeed at zero — a real empty wallet: the fifth tab STAYS because the
    // fee-distribution card is a permanent face.
    state.scopedPreview = '0';
    renderCenterWithTabs('claim');

    await waitFor(() => expect(screen.getByText('TAB_AVAILABLE:LANDED')).toBeDefined());
    expect(screen.getByRole('button', { name: CLAIM_TAB_NAME })).toBeDefined();
    expect(screen.queryByText(FAILED_COPY)).toBeNull();
  });

  it('a landed entitlement round shows the claim tab', async () => {
    renderCenterWithTabs();

    await waitFor(() => expect(screen.getByText('TAB_AVAILABLE:LANDED')).toBeDefined());
    expect(screen.getByRole('button', { name: CLAIM_TAB_NAME })).toBeDefined();
  });

  it('a failed gating read keeps the tab standing (the focus listener re-reads)', async () => {
    // The preorder slot failed while everything else read zero — the round is unproven, but
    // the tab does not track round provenance: the distribution card needs no read.
    state.scopedPreview = '0';
    state.failPreorderSlot = true;
    renderCenterWithTabs();

    await waitFor(() => expect(screen.getByText('TAB_AVAILABLE:ROUND_FAILED')).toBeDefined());
    expect(screen.getByRole('button', { name: CLAIM_TAB_NAME })).toBeDefined();
  });

  it('auxiliary LP lanes reading zero stay a proven-empty round: the tab stays up', async () => {
    state.scopedPreview = '0';
    state.withLpLanes = true;
    renderCenterWithTabs();

    await waitFor(() => expect(screen.getByText('TAB_AVAILABLE:LANDED')).toBeDefined());
    expect(screen.getByRole('button', { name: CLAIM_TAB_NAME })).toBeDefined();
  });

  it('a failed auxiliary LP lane leaves emptiness unproven: the tab still stands', async () => {
    state.scopedPreview = '0';
    state.withLpLanes = true;
    state.failAuxLane = true;
    renderCenterWithTabs();

    await waitFor(() => expect(screen.getByText('TAB_AVAILABLE:ROUND_FAILED')).toBeDefined());
    expect(screen.getByRole('button', { name: CLAIM_TAB_NAME })).toBeDefined();
  });

  it('a ?tab=claim deep link activates immediately (the tab stands from the first paint)', async () => {
    renderCenterWithTabs('claim');

    expect(screen.getByText('TAB_AVAILABLE:READING')).toBeDefined();
    expect(screen.getByRole('button', { name: CLAIM_TAB_NAME })).toBeDefined();
    await waitFor(() => expect(screen.getByText('CLAIM_PANEL')).toBeDefined());
    expect(screen.getByText('TAB_AVAILABLE:LANDED')).toBeDefined();
  });

  it('a user tab click during the read disarms the pending deep-link activation', async () => {
    renderCenterWithTabs('claim');

    // User navigates to Tokenization while the wallet read is in flight.
    await waitFor(() => expect(screen.getByText('TAB_AVAILABLE:READING')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'Tokenization' }));
    expect(screen.getByText('POL_PANEL')).toBeDefined();

    // Cards land → the claim tab is available but must NOT yank the user back.
    await waitFor(() => expect(screen.getByText('TAB_AVAILABLE:LANDED')).toBeDefined());
    expect(screen.getByText('POL_PANEL')).toBeDefined();
    expect(screen.queryByText('CLAIM_PANEL')).toBeNull();
  });

  it('an open tx dialog keeps the tab standing through an empty re-read and after close', async () => {
    renderCenterWithTabs('claim');
    await waitFor(() => expect(screen.getByText('CLAIM_PANEL')).toBeDefined());
    await waitFor(() => expect(screen.getByText(PREORDER_TITLE)).toBeDefined());

    state.tx.active = true;
    focusWindow();
    await waitFor(() => expect(state.addressReads).toBeGreaterThanOrEqual(2));

    // The last claimable card goes while the dialog is open: the standing tab stays, and the
    // fresh read must commit (address read + preorder card drops) instead of this wait passing
    // on the previously landed snapshot.
    const beforeEmpty = state.addressReads;
    state.scopedPreview = '0';
    focusWindow();
    await waitFor(() => expect(state.addressReads).toBeGreaterThan(beforeEmpty));
    await waitFor(() => expect(screen.queryByText(PREORDER_TITLE)).toBeNull());
    expect(screen.getByText('TAB_AVAILABLE:LANDED')).toBeDefined();

    // Dialog closes → the focus re-read still runs and the tab STAYS.
    const beforeClose = state.addressReads;
    state.tx.active = false;
    focusWindow();
    await waitFor(() => expect(state.addressReads).toBeGreaterThan(beforeClose));
    expect(screen.getByText('TAB_AVAILABLE:LANDED')).toBeDefined();
    expect(screen.getByRole('button', { name: CLAIM_TAB_NAME })).toBeDefined();
  });
});
