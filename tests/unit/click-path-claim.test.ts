// @vitest-environment jsdom
// Click-path budget for the claim center's merged fee card (docs/engineering/performance.md ·
// 点击链路 RPC 预算): after the tab's first interaction warms the session, one claim click is
// one chain probe plus one read round. The PT address (readStaticCall, warmed by the tab read)
// and the uAsset decimals (session resolve) are cache hits; the four lanes' pool keys +
// previews share a single Multicall3 aggregate3 request. The harness's fake chain serves
// aggregate3 by decoding the batch and routing each inner selector through the same table.
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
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

import type { Locale } from '@/lib/data/site-data';
import { erc20ReadAbi, launcherAbi, splitterAbi, swapRouterAbi } from '../../lib/web3/abis';
import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { ClaimCenterPanel, ClaimCenterProvider } from '../../components/verse/claim-center';

const PT = '0x' + 'ee'.repeat(20);

type FakeProvider = {
  request: (args: { method: string; params?: readonly unknown[] }) => Promise<unknown>;
};

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  provider: null as null | FakeProvider,
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
vi.mock('@/lib/data/verse-reads', () => ({ readVerseLockedAt: async () => null }));

// The wallet-independent browser reader: same fake provider, so the tab read and the click
// share one RPC ledger (and viem's multicall rides the harness's aggregate3 route).
vi.mock('@/lib/web3/browser-rpc', async () => {
  const { createPublicClient, custom } = await import('viem');
  const { arbitrumSepolia } = await import('viem/chains');
  return {
    browserReadChainIds: () => [CLICK.CHAIN],
    getBrowserReadClient: (chainId: number) => {
      const provider = H.provider;
      if (chainId !== CLICK.CHAIN || provider == null) return null;
      return createPublicClient({
        chain: arbitrumSepolia,
        transport: custom({
          request: (args) =>
            provider.request(args as { method: string; params?: readonly unknown[] }),
        }),
      });
    },
  };
});

beforeEach(() => {
  H.request.mockClear();
  H.request.mockImplementation(async () => {
    H.onRequest?.();
  });
  H.onRequest = null;
  H.provider = null;
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
  H.onRequest = null;
  H.provider = null;
});

function renderCenter() {
  const panelProps = {
    locale: 'en' as Locale,
    verseIdParam: '123',
    governanceChain: CLICK.CHAIN,
    viewChain: CLICK.CHAIN,
    deployedChainIds: null,
    harness: null,
    prices: null,
    pendingFees: null,
    memecoinSymbol: 'CACTUS',
    uAssetSymbol: 'UUSD',
  };
  render(
    createElement(ClaimCenterProvider, {
      verseIdParam: '123',
      governanceChain: CLICK.CHAIN,
      viewChain: CLICK.CHAIN,
      deployedChainIds: null,
      memecoinSymbol: 'CACTUS',
      uAssetSymbol: 'UUSD',
      children: createElement(ClaimCenterPanel, panelProps),
    }),
  );
}

describe('Claim center fee claim: click → confirm.request', () => {
  it('costs one probe and one aggregate3 round once the tab interaction has warmed the session', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute(),
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: splitterAbi, name: 'getPT', result: PT },
      { abi: launcherAbi, name: 'claimablePreorderMemecoin', result: 0n },
      { abi: launcherAbi, name: 'userPreorderData', result: [0n, 0n, false] },
      // Genesis weight keeps the read's pro-rata base valid; no aux-fee share pending. Every
      // lane previews one uAsset-side fee: the card is uAsset-denominated (so its echo
      // decimals come from the session resolve) and the click must produce one claimFeesCore
      // leg per lane.
      { abi: launcherAbi, name: 'userGenesisData', result: [1000n, false, false] },
      { abi: launcherAbi, name: 'totalNormalFunds', result: 10000n },
      { abi: launcherAbi, name: 'totalNormalClaimableYT', result: 0n },
      { abi: launcherAbi, name: 'normalYTClaimed', result: false },
      { abi: launcherAbi, name: 'normalFeeStates', result: [0n, 0n] },
      { abi: launcherAbi, name: 'userNormalFeeClaims', result: [0n, 0n] },
      { abi: swapRouterAbi, name: 'previewClaimableFees', result: [1n, 0n] },
      {
        abi: swapRouterAbi,
        name: 'getHookPoolKey',
        result: [CLICK.UASSET, CLICK.MEME, 3000n, 10n, CLICK.HOOK],
      },
    ]);
    H.provider = chain.provider;
    setActiveEip1193Provider(chain.provider as never);
    const snap = snapshotAtRequest(chain);
    H.onRequest = snap.onRequest;

    renderCenter();

    // The tab read lands the fee card (accountless read failure would hide everything).
    await waitFor(() =>
      expect(document.querySelector('.claim-card[data-kind="lp"]')).not.toBeNull(),
    );
    await chain.idle();

    // First interaction inside the tab is the use that warms the session static half
    // (the tab read already resolved the verse once; the warm resolves it for the session).
    const verseReads = chain.count('call:getMemeverseByVerseId');
    fireEvent.pointerEnter(document.querySelector('.claim-center') as Element);
    await chain.idle();
    expect(chain.count('call:getMemeverseByVerseId')).toBe(verseReads + 1);
    chain.reset();

    fireEvent.click(screen.getByRole('button', { name: 'Claim' }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe · aggregate3. The PT address (readStaticCall, warmed by the tab read) and the
    // uAsset decimals (session resolve) never reach the wire again; the four lanes' keys and
    // previews share the single batched round. The bundle carries one leg per lane, so a
    // dropped lane shortens it (this fixture's uAsset-denominated row keeps the echo decimals
    // free; a memecoin-leg row adds one cold getTokenDecimals round on the pre-existing echo
    // path).
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 2,
      calls: ['eth_chainId', 'call:aggregate3'],
    });
    const spec = H.request.mock.calls[0]![0] as {
      calls?: ReadonlyArray<{ target: string }>;
    };
    expect(spec.calls).toHaveLength(4);
    expect(spec.calls?.every((call) => call.target === CLICK.HOOK)).toBe(true);
  });
});
