// @vitest-environment jsdom
// Click-path budget for the participation card's inline claim dialog on the LP-fee path
// (docs/engineering/performance.md · 点击链路 RPC 预算): once the session is resolved, one open
// is one chain probe plus one read round. The PT address is a deployment constant (readStaticCall:
// read once per chain, then reused — claim-center 同机制), so only the lanes' pool keys + pending
// previews reach the wire, sharing a single Multicall3 aggregate3 request.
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
import { cleanup, render, waitFor } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import { erc20ReadAbi, splitterAbi, swapRouterAbi } from '../../lib/web3/abis';
import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { ParticipationClaimDialog } from '../../components/portfolio/participation-claim-dialog';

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

// The wallet-independent browser reader: same fake provider, so every read shares one ledger
// (and viem's multicall rides the harness's aggregate3 route).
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

const INTENT = {
  chainId: CLICK.CHAIN,
  verseId: '341',
  kind: 'lp-fees' as const,
  label: 'LP fees',
  legs: [{ symbol: 'UUSD', amount: '1.0' }],
};

/** One open of the dialog: the tile's Claim button hands the intent over and mounts it open. */
function openDialog() {
  render(
    createElement(ParticipationClaimDialog, {
      locale: 'en' as Locale,
      open: true,
      intent: INTENT,
      onSuccess: () => undefined,
      onDismiss: () => undefined,
    }),
  );
}

describe('Participation claim dialog (LP fees): open → confirm.request', () => {
  it('costs one probe and one aggregate3 round once the session is resolved; the PT address is read once', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute(),
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: splitterAbi, name: 'getPT', result: PT },
      // Every lane previews one uAsset-side fee: four lanes, so the bundle carries four legs.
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

    // First open: the cold session resolve reads the PT address and arms the four lanes.
    openDialog();
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    await chain.idle();
    expect(chain.count('call:getPT')).toBe(1);
    const spec = H.request.mock.calls[0]![0] as {
      calls?: ReadonlyArray<{ target: string }>;
    };
    expect(spec.calls).toHaveLength(4);
    expect(spec.calls?.every((call) => call.target === CLICK.HOOK)).toBe(true);

    // Second open, same verse: the session and the PT address are both resolved.
    chain.reset();
    cleanup();
    openDialog();
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(2));
    await chain.idle();

    // probe · aggregate3. The PT read is a deployment constant and stays off the wire; the
    // four lanes' keys and previews share the single batched round.
    expect(snap.seen[1]).toEqual({
      probes: 1,
      rounds: 2,
      calls: ['eth_chainId', 'call:aggregate3'],
    });
    expect(chain.count('call:getPT')).toBe(0);
  });
});
