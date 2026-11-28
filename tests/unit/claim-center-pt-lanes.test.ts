// @vitest-environment jsdom
// Claim-center fee lanes: the merged fee card's click-time pool set is a property of the
// verse's four pools, never of the row's display symbols. A PT/uAsset (or PT/POL) pool can
// accrue one-sided uAsset/POL fees — previewClaimableFees is per-currency and need not be
// symmetric — so a row whose only leg is the memecoin still represents pending fees in the
// PT lanes. The tab's live read already folds every lane into the card amount, so the click
// must claim every lane it counted; deriving the lane set from `PT-` display legs silently
// dropped the PT pools' fees (claim-center startClaim).
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  chainConfigMock,
  silentComponentsMock,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import { decodeFunctionData, type Hex } from 'viem';
import { hookAbi } from '@/lib/web3/abis';
import { ClaimCenterPanel, ClaimCenterProvider } from '../../components/verse/claim-center';

const PT = '0x' + 'ee'.repeat(20);
const ZERO_SLOT = '0x' + '0'.repeat(64);

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  clickMulticall: vi.fn(),
  // Reader seams: the PT deployment constant is read once per chain behind readStaticCall —
  // the tab's live read must warm that entry so the click never opens another round trip.
  providerRead: vi.fn(async (_params: { functionName: string }) => 0n),
  sessionRead: vi.fn(async (_params: { functionName: string }) => 0n),
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => '0x1' }),
  useActiveEip1193Provider: () => null,
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CLICK.CHAIN, setPageChain: () => undefined }),
}));
vi.mock('@/lib/data/verse-reads', () => ({
  readVerseLockedAt: async () => null,
}));

// The tab's live read (provider reader): a wallet with genesis weight, one pending
// memecoin-side main-pool fee and one pending uAsset-side PT/uAsset fee. The PT-lane uAsset
// fee lands in the card's uAsset leg; the PT side is zero, so the row still carries no
// `PT-` symbol — exactly the shape that used to skip the PT lanes at click time.
vi.mock('@/components/global/wallet-provider-reader', () => {
  const reader = {
    read: async (params: { functionName: string }) => {
      await H.providerRead(params);
      return params.functionName === 'getPT' ? PT : 0n;
    },
  };
  const providerReader = {
    client: {
      multicall: async () => [
        { status: 'success', result: 6n }, // uAsset decimals
        { status: 'success', result: 18n }, // memecoin decimals
        { status: 'success', result: [0n, 0n] }, // userPreorderData
        { status: 'success', result: [1000n, false] }, // userGenesisData
        { status: 'success', result: 10000n }, // totalNormalFunds
        { status: 'success', result: 0n }, // totalNormalClaimableYT
        { status: 'success', result: false }, // normalYTClaimed
        { status: 'success', result: [0n, 0n] }, // normalFeeStates
        { status: 'success', result: [0n, 0n] }, // userNormalFeeClaims
        { status: 'success', result: [10n ** 18n, 0n] }, // main previewClaimableFees
        { status: 'success', result: [CLICK.MEME, CLICK.UASSET, 3000n, 10n, CLICK.HOOK] },
        { status: 'success', result: [0n, 0n] }, // POL/uAsset preview
        { status: 'success', result: [CLICK.POL, CLICK.UASSET, 3000n, 10n, CLICK.HOOK] },
        { status: 'success', result: [0n, 5000n] }, // PT/uAsset preview: uAsset side pending
        { status: 'success', result: [PT, CLICK.UASSET, 3000n, 10n, CLICK.HOOK] },
        { status: 'success', result: [0n, 0n] }, // PT/POL preview
        { status: 'success', result: [PT, CLICK.POL, 3000n, 10n, CLICK.HOOK] },
        { status: 'success', result: 18n }, // POL decimals
        { status: 'success', result: 18n }, // PT decimals
      ],
      getStorageAt: async () => ZERO_SLOT,
    },
    reader,
    addresses: {
      MemeverseLauncher: CLICK.LAUNCHER,
      MemeverseSwapRouter: CLICK.ROUTER,
      POLSplitter: CLICK.SPLITTER,
    },
  };
  return {
    useBrowserReader: (chainId: number | null) => (chainId == null ? null : providerReader),
    useWalletProviderReader: () => null,
    browserReaderFor: () => providerReader,
  };
});

vi.mock('@/components/global/execution-reads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/global/execution-reads')>();
  return {
    ...actual,
    readVerseAddresses: async () => ({
      uAsset: CLICK.UASSET,
      memecoin: CLICK.MEME,
      pol: CLICK.POL,
      yieldVault: CLICK.VAULT,
      governor: CLICK.GOV,
    }),
  };
});

// The click's session: same verse tokens, a reader that resolves the PT deployment constant,
// and a multicall spy the assertion reads. The click-time previews say the PT/uAsset pool has
// uAsset-side fees pending — the lane the buggy gate never asked about.
vi.mock('@/components/global/write-session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/global/write-session')>();
  return {
    ...actual,
    getTokenDecimals: async () => 18,
    getVerseSession: async () => ({
      chainId: CLICK.CHAIN,
      client: { multicall: H.clickMulticall },
      reader: {
        read: async (params: { functionName: string }) => {
          await H.sessionRead(params);
          return params.functionName === 'getPT' ? PT : 0n;
        },
      },
      contracts: {
        MemeverseLauncher: CLICK.LAUNCHER,
        MemeverseUniswapHook: CLICK.HOOK,
        MemeverseSwapRouter: CLICK.ROUTER,
        POLSplitter: CLICK.SPLITTER,
      },
      verse: {
        uAsset: CLICK.UASSET,
        memecoin: CLICK.MEME,
        pol: CLICK.POL,
        yieldVault: CLICK.VAULT,
        governor: CLICK.GOV,
      },
      kernel: CLICK.KERNEL,
      hook: CLICK.HOOK,
      launcher: CLICK.LAUNCHER,
      eoa: CLICK.EOA,
      chain: { id: CLICK.CHAIN },
      manifestVersion: 'test',
    }),
  };
});

beforeEach(() => {
  H.request.mockClear();
  H.providerRead.mockClear();
  H.sessionRead.mockClear();
  H.clickMulticall.mockReset();
  H.clickMulticall.mockImplementation(
    async ({
      contracts,
    }: {
      contracts: ReadonlyArray<{ functionName: string; args: readonly unknown[] }>;
    }) =>
      contracts.map((contract) => {
        if (contract.functionName === 'getHookPoolKey') {
          return {
            status: 'success',
            result: [contract.args[0], contract.args[1], 3000n, 10n, CLICK.HOOK],
          };
        }
        const [a, b] = contract.args;
        const pending =
          a === CLICK.MEME && b === CLICK.UASSET
            ? [10n ** 18n, 0n]
            : a === PT && b === CLICK.UASSET
              ? [0n, 5000n]
              : [0n, 0n];
        return { status: 'success', result: pending };
      }),
  );
});

afterEach(() => {
  cleanup();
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

describe('Claim center fee claim: PT lanes', () => {
  it('claims the PT/uAsset and PT/POL lanes even when the row has no PT- leg', async () => {
    renderCenter();

    // The live read lands the fee card with a memecoin leg and the PT/uAsset uAsset leg —
    // and no PT- symbol anywhere (the PT side of that pool is zero).
    const card = await waitFor(() => {
      const node = document.querySelector('.claim-card[data-kind="lp"]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(card.querySelectorAll('.claim-card__leg')).toHaveLength(2);
    expect(card.textContent).toContain('CACTUS');
    expect(card.textContent).toContain('UUSD');
    expect(card.textContent).not.toContain('PT-CACTUS');

    fireEvent.click(screen.getByRole('button', { name: 'Claim' }));
    await waitFor(() => expect(H.clickMulticall).toHaveBeenCalled());
    await waitFor(() => expect(H.request).toHaveBeenCalled());

    const contracts = H.clickMulticall.mock.calls[0]![0].contracts as Array<{
      functionName: string;
      args: readonly unknown[];
    }>;
    const feeLanes = contracts
      .filter((contract) => contract.functionName === 'previewClaimableFees')
      .map((contract) => [...contract.args]);
    // All four pools, in lane order. The PT lanes are the regression: the old gate keyed them
    // on a `PT-` display leg, so this row's PT/uAsset uAsset fees were shown on the card but
    // never previewed or claimed.
    expect(feeLanes).toEqual([
      [CLICK.MEME, CLICK.UASSET, CLICK.EOA],
      [CLICK.POL, CLICK.UASSET, CLICK.EOA],
      [PT, CLICK.UASSET, CLICK.EOA],
      [PT, CLICK.POL, CLICK.EOA],
    ]);
    // And the fee actually submitted includes the PT/uAsset pool: the card's uAsset leg is
    // not just previewed, it becomes a claimFeesCore leg in the same bundle.
    const spec = H.request.mock.calls[0]![0] as {
      calls?: ReadonlyArray<{ target: Hex; callData: Hex }>;
    };
    const claimedKeys = (spec.calls ?? []).map((call) => {
      const decoded = decodeFunctionData({ abi: hookAbi, data: call.callData }).args;
      const key = (decoded?.[0] as { key?: { currency0: Hex; currency1: Hex } } | undefined)?.key;
      if (key == null) throw new Error('expected claimFeesCore params');
      return [key.currency0, key.currency1];
    });
    expect(claimedKeys.map(([a, b]) => [a.toLowerCase(), b.toLowerCase()])).toEqual([
      [CLICK.MEME.toLowerCase(), CLICK.UASSET.toLowerCase()],
      [PT.toLowerCase(), CLICK.UASSET.toLowerCase()],
    ]);
    // The PT address is a deployment constant behind readStaticCall: the live read warmed the
    // entry, so the click resolves it from cache and the lane multicall stays the next round.
    const getPTReads = (spy: typeof H.providerRead) =>
      spy.mock.calls.filter(([params]) => params.functionName === 'getPT').length;
    expect(getPTReads(H.providerRead)).toBe(1);
    expect(getPTReads(H.sessionRead)).toBe(0);
  });
});
