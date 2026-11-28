// @vitest-environment jsdom
// Click-path budget for the verse write dialogs (docs/engineering/performance.md · 点击链路 RPC 预算):
// the session static half is warmed while the dialog is open, the submit-time alignment hands
// its chain to the session build, and a read that only feeds the receipt never holds the click.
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
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, splitterAbi, swapRouterAbi } from '../../lib/web3/abis';
import { getCopy } from '../../components/global/copy';
import { PolRedeemLpDialog } from '../../components/verse/pol-redeem-lp-dialog';
import { PolRedeemPtYtDialog } from '../../components/verse/pol-redeem-pt-yt-dialog';
import { PolSplitMergeDialog } from '../../components/verse/pol-split-merge-dialog';
import { VaultActions } from '../../components/verse/vault-actions';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  // Per-case verse id: the session and constant caches are module state keyed on it, so two
  // cases on the same verse would warm each other's caches.
  verseId: '123',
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
      exact: { pol: exact, pt: exact, yt: exact, memecoin: exact },
    };
  },
}));

beforeEach(() => {
  H.request.mockClear();
  H.verseId = '123';
  H.request.mockImplementation(async () => {
    H.onRequest?.();
  });
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
  H.onRequest = null;
});

describe('Redeem POL for LP: click → confirm.request', () => {
  it('costs one probe and one read round — the receipt-only LP lookup stays off the click', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute(),
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: swapRouterAbi, name: 'lpToken', result: CLICK.LP },
      { abi: erc20ReadAbi, name: 'allowance', result: 0n },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    const snap = snapshotAtRequest(chain);
    H.onRequest = snap.onRequest;
    const copy = getCopy('en').verseDesk;

    render(
      createElement(PolRedeemLpDialog, {
        locale: 'en',
        verse: sampleVerse({ chainId: CLICK.CHAIN, stage: 'unlocked', raiseAsset: 'UUSD' }),
        pol: { myPol: 100 } as never,
      }),
    );
    // Opening the dialog is the "use" that warms the session: by the click it is cache.
    fireEvent.click(screen.getByRole('button', { name: copy.redeemPol }));
    fireEvent.change(await screen.findByLabelText(`${copy.redeemPol} POL-SMPL`), {
      target: { value: '1' },
    });
    await chain.idle();
    chain.reset();

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: copy.redeemPol }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe · decimals ‖ allowance. The LP token + its decimals feed the receipt only and
    // are still in flight (or not yet started) when the spec is staged.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 2,
      calls: ['eth_chainId', 'call:decimals', 'call:allowance'],
    });
  });
});

const unlocked = sampleVerse({ chainId: CLICK.CHAIN, stage: 'unlocked', raiseAsset: 'UUSD' });

/** Open a write dialog, type an amount, click its CTA: the click path under test. The dialog's
 *  open-time warm-up is counted separately, so the counters reset right before the click. */
async function openFillClick(
  chain: ReturnType<typeof clickPathChain>,
  element: React.ReactElement,
  trigger: string,
  input: string,
  cta: string,
): Promise<void> {
  render(element);
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  fireEvent.change(await screen.findByLabelText(input), { target: { value: '1' } });
  await screen.findByRole('dialog');
  // Let the open-time warm-up drain, then start the click on a clean ledger.
  await chain.idle();
  chain.reset();
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: cta }));
}

describe('Redeem PT: click → confirm.request', () => {
  it('cold costs one probe and two read rounds (the PT address, then decimals ‖ allowance); warm one', async () => {
    H.verseId = '124';
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute(),
      // A token no earlier case read decimals for: the cold round count must be real.
      { abi: splitterAbi, name: 'getPT', result: CLICK.SP },
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 0n },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    const snap = snapshotAtRequest(chain);
    H.onRequest = snap.onRequest;
    const copy = getCopy('en').verseDesk;

    await openFillClick(
      chain,
      createElement(PolRedeemPtYtDialog, {
        locale: 'en',
        verse: unlocked,
        pol: { myPt: 100, uAssetPerPol: 1 } as never,
        mode: 'pt',
        price: null,
        uAssetUsd: null,
      }),
      copy.redeemPt,
      `${copy.redeemPt} PT-SMPL`,
      copy.redeemPt,
    );
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    // probe · getPT · decimals ‖ allowance: the decimals and the allowance need the token
    // address, so a cold cache pays one round for it — and only one.
    expect(snap.seen[0]).toMatchObject({ probes: 1, rounds: 3 });

    // Second click: the PT address and the decimals are cached — one probe, one read round.
    chain.reset();
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: copy.redeemPt }),
    );
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(2));
    expect(snap.seen[1]).toMatchObject({ probes: 1, rounds: 2 });
    expect(snap.seen[1]!.calls).toEqual(['eth_chainId', 'call:allowance']);
  });
});

describe('Merge PT + YT → POL: click → confirm.request', () => {
  it('cold costs one probe and two read rounds; the addresses then serve from the cache', async () => {
    H.verseId = '125';
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute(),
      // Tokens no earlier case read decimals for: the cold round count must be real.
      { abi: splitterAbi, name: 'getPT', result: CLICK.VAULT },
      { abi: splitterAbi, name: 'getYT', result: CLICK.GOV },
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 0n },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    const snap = snapshotAtRequest(chain);
    H.onRequest = snap.onRequest;
    const copy = getCopy('en').verseDesk;

    await openFillClick(
      chain,
      createElement(PolSplitMergeDialog, {
        locale: 'en',
        verse: unlocked,
        pol: { myPt: 100, myYt: 100 } as never,
        mode: 'merge',
      }),
      copy.mergePol,
      `${copy.mergeDialogTitle} PT-SMPL`,
      copy.mergePol,
    );
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    // probe · getPT ‖ getYT · decimals ‖ allowances
    expect(snap.seen[0]).toMatchObject({ probes: 1, rounds: 3 });

    // Second click: PT/YT addresses and decimals are cached — one probe, one read round.
    chain.reset();
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: copy.mergePol }),
    );
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(2));
    expect(snap.seen[1]).toMatchObject({ probes: 1, rounds: 2 });
    expect(snap.seen[1]!.calls).not.toContain('call:getPT');
  });
});

describe('Vault stake (same chain): click → confirm.request', () => {
  it('costs one probe and one read round: decimals ‖ allowance', async () => {
    H.verseId = '126';
    const chain = clickPathChain(CLICK.CHAIN, [
      // A memecoin no earlier case read decimals for: the cold round count must be real.
      verseRegistryRoute({ memecoin: CLICK.HOOK }),
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 0n },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    const snap = snapshotAtRequest(chain);
    H.onRequest = snap.onRequest;

    const { container } = render(
      createElement(VaultActions, {
        locale: 'en',
        symbol: 'SMPL',
        shareSymbol: 'sSMPL',
        assetsPerShare: 1,
        claimableTotal: null,
        myShares: null,
        myMemecoin: null,
        pendingRedeems: null,
        delegatee: null,
        governanceChain: CLICK.CHAIN,
        governanceChainName: 'Arbitrum Sepolia',
        viewChain: CLICK.CHAIN,
        uAssetSymbol: 'UUSD',
      } as never),
    );
    // A tab-mounted panel warms at its first interaction, not at mount.
    fireEvent.pointerEnter(container.querySelector('.vault-actions') as Element);
    fireEvent.change(screen.getByLabelText('Amount (SMPL)'), { target: { value: '1' } });
    await chain.idle();
    chain.reset();

    fireEvent.click(screen.getByRole('button', { name: 'Stake SMPL' }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe · decimals ‖ allowance: the fee quote is cross-chain only.
    expect(snap.seen[0]).toMatchObject({ probes: 1, rounds: 2 });
  });
});
