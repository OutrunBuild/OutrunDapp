// @vitest-environment jsdom
// Click-path budget for the POL mint and the two pool liquidity dialogs
// (docs/engineering/performance.md · 点击链路 RPC 预算): the submit-time alignment hands its
// chain to the session build, so one click reads eth_chainId once — the build these dialogs
// share with their background prewarm must take that hand-off on the click path.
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
import { sampleVerse } from '../support/verse';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, swapRouterAbi } from '../../lib/web3/abis';
import { getCopy } from '../../components/global/copy';
import { PolMintDialog } from '../../components/verse/pol-mint-dialog';
import { PoolAddLiquidityDialog } from '../../components/verse/pool-add-liquidity-dialog';
import { PoolRemoveLiquidityDialog } from '../../components/verse/pool-remove-liquidity-dialog';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  // Per-case verse id: the session and constant caches are module state keyed on it, so two
  // cases on the same verse would warm each other's caches.
  verseId: '331',
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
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
      lp: { main: 100 },
      exact: {
        pol: exact,
        pt: exact,
        yt: exact,
        memecoin: exact,
        uAsset: exact,
        lp: { main: exact },
      },
    };
  },
}));
// The live quotes the dialogs read while open are display-only; the page-load price stands in.
vi.mock('@/components/verse/pool-mint-quote', () => ({
  usePoolMintQuote: () => ({ quote: null }),
}));
vi.mock('@/components/verse/pool-remove-quote', () => ({
  usePoolRemoveQuote: () => ({ quote: null }),
}));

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
});

const E = 10n ** 18n;
const unlocked = sampleVerse({ chainId: CLICK.CHAIN, stage: 'unlocked', raiseAsset: 'UUSD' });
const pol = { myPol: 100, myMemecoin: 100, myUAsset: 100, myLp: { main: 100 } };
const mainPool = { pool: 'main', baseSymbol: 'SMPL', quoteSymbol: 'UUSD' };

/** Every read the three cold builds issue, served from one table (keyed on selector), with
 *  the snapshot ledger wired into the confirm mock. The decimals cache is module state keyed
 *  on chain + token, so each case moves its tokens to addresses no earlier case read. */
function liquidityChain(
  verseId: string,
  tokens: { memecoin?: `0x${string}`; lp?: `0x${string}` } = {},
) {
  H.verseId = verseId;
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute({ memecoin: tokens.memecoin }),
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: swapRouterAbi, name: 'lpToken', result: tokens.lp ?? CLICK.LP },
    { abi: swapRouterAbi, name: 'quoteExactAmountsForLiquidity', result: [2n * E, 4n * E] },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ]);
  setActiveEip1193Provider(chain.provider as never);
  const snap = snapshotAtRequest(chain);
  H.onRequest = snap.onRequest;
  return { chain, snap };
}

/** Open the dialog, fill its amount fields, then click the CTA on a clean ledger: the click
 *  path under test. The click lands before the prewarm debounce arms, so the build is cold. */
async function openFillClick(
  chain: ReturnType<typeof clickPathChain>,
  element: ReactElement,
  trigger: string,
  inputs: string[],
  cta: string,
): Promise<void> {
  render(element);
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  for (const input of inputs) {
    fireEvent.change(await screen.findByLabelText(input), { target: { value: '1' } });
  }
  const dialog = await screen.findByRole('dialog');
  // Let the open-time reads drain, then start the click on a clean ledger.
  await chain.idle();
  chain.reset();
  fireEvent.click(within(dialog).getByRole('button', { name: cta }));
}

describe('Mint POL: click → confirm.request', () => {
  it('cold costs one probe and two read rounds (decimals, then quote ‖ allowances)', async () => {
    const { chain, snap } = liquidityChain('331');
    const copy = getCopy('en').verseDesk;

    await openFillClick(
      chain,
      createElement(PolMintDialog, {
        locale: 'en',
        verse: unlocked,
        pol: pol as never,
        price: 2,
        uAssetUsd: 1,
      }),
      copy.mintPol,
      [`${copy.mintSupply} ${unlocked.symbol}`, `${copy.mintSupply} ${unlocked.raiseAsset}`],
      copy.mintPol,
    );
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe · decimals (memecoin ‖ POL — the uAsset decimals came with the open-time session,
    // so the click's session build is a cache hit behind the hand-off) · quote ‖ allowance ×2:
    // the click's cold-miss build is the prewarm's, run after the alignment — it takes the
    // hand-off like any click build.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 3,
      calls: [
        'eth_chainId',
        'call:decimals',
        'call:decimals',
        'call:quoteExactAmountsForLiquidity',
        'call:allowance',
        'call:allowance',
      ],
    });
  });
});

describe('Add liquidity: click → confirm.request', () => {
  it('cold costs one probe and two read rounds (decimals, then quote ‖ allowances)', async () => {
    const { chain, snap } = liquidityChain('332', { memecoin: `0x${'e1'.repeat(20)}` });
    const copy = getCopy('en').verseDesk;

    await openFillClick(
      chain,
      createElement(PoolAddLiquidityDialog, {
        locale: 'en',
        pool: mainPool as never,
        pol: pol as never,
        price: 2,
        uAssetUsd: 1,
        viewChain: CLICK.CHAIN,
      }),
      copy.addLiquidityShort,
      [`${copy.addLiquidityDialogTitle} SMPL`, `${copy.addLiquidityDialogTitle} UUSD`],
      copy.addLiquidity,
    );
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe · decimals (the memecoin — the uAsset decimals came with the open-time session) ·
    // quote ‖ allowance ×2; the main pool's two tokens are the session's own addresses.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 3,
      calls: [
        'eth_chainId',
        'call:decimals',
        'call:quoteExactAmountsForLiquidity',
        'call:allowance',
        'call:allowance',
      ],
    });
  });
});

describe('Remove liquidity: click → confirm.request', () => {
  it('cold costs one probe and three read rounds (the LP token, decimals, then quote ‖ allowance)', async () => {
    const { chain, snap } = liquidityChain('333', {
      memecoin: `0x${'e2'.repeat(20)}`,
      lp: `0x${'e3'.repeat(20)}`,
    });
    const copy = getCopy('en').verseDesk;

    await openFillClick(
      chain,
      createElement(PoolRemoveLiquidityDialog, {
        locale: 'en',
        pool: mainPool as never,
        pol: pol as never,
        price: 2,
        uAssetUsd: 1,
        viewChain: CLICK.CHAIN,
      }),
      copy.removeLiquidity,
      [`${copy.removeLiquidityDialogTitle} SMPL/UUSD LP`],
      copy.removeLiquidity,
    );
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe · the pair's LP token (a deployment constant, cold once per chain) · decimals
    // (LP ‖ memecoin) · quote ‖ allowance.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 4,
      calls: [
        'eth_chainId',
        'call:lpToken',
        'call:decimals',
        'call:decimals',
        'call:quoteExactAmountsForLiquidity',
        'call:allowance',
      ],
    });
  });
});
