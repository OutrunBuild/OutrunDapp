// @vitest-environment jsdom
// Mint dialog's chain chips: the portfolio is all-chain, so the dialog owns its chain
// pick. Switching chains must re-read that chain's PSM pair/balances and clear the carried
// amount (the previous chain's amount is meaningless against the new legs).
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import type { PsmPair } from '@/lib/data/site-data';

const psmMock = vi.hoisted(() => ({
  lastChainId: null as number | null | undefined,
  start: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock('../../components/global/use-psm-swap', () => ({
  usePsmSwap: (_locale: string, _symbol: string, chainId?: number | null) => {
    psmMock.lastChainId = chainId;
    return {
      center: { address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' },
      connected: true,
      toggle: () => undefined,
      tx: {
        display: 'idle',
        context: { txHash: null, chainId: null, errorKind: null, submitted: false },
      },
      executionReady: true,
      resolving: false,
      resolveFailed: false,
      confirm: { open: false, preparing: false, reset: () => undefined },
      pair: null,
      start: psmMock.start,
    };
  },
}));
vi.mock('../../components/global/use-tx-center', () => ({
  useClearOnConfirmed: () => undefined,
}));
vi.mock('../../components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: vi.fn(), receipt: null }),
}));
vi.mock('../../components/global/tx-confirm-dialog', () => ({
  TxConfirmDialog: () => null,
}));
vi.mock('../../components/global/tx-progress-dialog', () => ({
  TxProgressDialog: () => null,
}));
vi.mock('../../components/global/tx-success-dialog', () => ({
  TxSuccessDialog: () => null,
}));

import { MintDialog } from '../../components/portfolio/portfolio-dialogs';

const ARB = 421614;
const BASE = 84532;

const pair = (chainId: number, headroom: number): PsmPair => ({
  chainId,
  reserveSymbol: 'USDC',
  feeIn: 0.01,
  feeOut: 0.02,
  headroom,
  reserveAvailable: 1_000,
});

afterEach(() => {
  cleanup();
});

describe('MintDialog chain chips', () => {
  it('switches the PSM pair/balances to the picked chain and clears the amount', () => {
    render(
      createElement(MintDialog, {
        locale: 'en',
        triggerLabel: 'Open mint',
        uAssetSymbol: 'UUSD',
        reserveSymbol: 'USDC',
        chains: [
          { chainId: ARB, name: 'Arbitrum Sepolia' },
          { chainId: BASE, name: 'Base Sepolia' },
        ],
        psmByChain: { [ARB]: pair(ARB, 100), [BASE]: pair(BASE, 5) },
        uAssetBalanceByChain: { [ARB]: 10, [BASE]: 20 },
        reserveBalancesByChain: {
          [ARB]: { USDC: 1_000 },
          [BASE]: { USDC: 2_000 },
        },
        defaultChainId: ARB,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open mint' }));

    const group = screen.getByRole('group', { name: 'Chain' });
    expect(group).toBeTruthy();
    expect(psmMock.lastChainId).toBe(ARB);
    expect(screen.getByText(/100 UUSD/)).toBeTruthy();

    const amount = screen.getByLabelText('Amount (USDC)') as HTMLInputElement;
    fireEvent.change(amount, { target: { value: '1' } });
    expect(amount.value).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: 'Base Sepolia' }));

    expect(psmMock.lastChainId).toBe(BASE);
    expect(screen.getByText(/5 UUSD/)).toBeTruthy();
    expect((screen.getByLabelText('Amount (USDC)') as HTMLInputElement).value).toBe('');
  });

  // The PSM's two directions are mint and redeem (IPSM.mint / IPSM.redeem): the window's title and
  // button say which one is showing, with the asset it delivers.
  const wording = (
    locale: 'en' | 'zh',
    mint: string,
    mintTab: string,
    redeemTab: string,
    redeem: string,
  ) => {
    render(
      createElement(MintDialog, {
        locale,
        triggerLabel: 'Open',
        uAssetSymbol: 'UUSD',
        reserveSymbol: 'USDC',
        chains: [{ chainId: ARB, name: 'Arbitrum Sepolia' }],
        psmByChain: { [ARB]: pair(ARB, 100) },
        uAssetBalanceByChain: { [ARB]: 10 },
        reserveBalancesByChain: { [ARB]: { USDC: 1_000 } },
        defaultChainId: ARB,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    const window = () => screen.getByRole('dialog');
    expect(within(window()).getByText(`${mint} · UUSD`)).toBeTruthy();
    expect(within(window()).getByRole('button', { name: mint })).toBeTruthy();
    // The direction chips say which one is on — the title follows it, so assistive tech must
    // be able to hear it too.
    expect(within(window()).getByRole('button', { name: mintTab, pressed: true })).toBeTruthy();
    expect(within(window()).getByRole('button', { name: redeemTab, pressed: false })).toBeTruthy();
    fireEvent.click(within(window()).getByRole('button', { name: redeemTab }));
    expect(within(window()).getByText(`${redeem} · USDC`)).toBeTruthy();
    expect(within(window()).getByRole('button', { name: redeem })).toBeTruthy();
    expect(within(window()).getByRole('button', { name: redeemTab, pressed: true })).toBeTruthy();
    cleanup();
  };
  it('calls the directions Mint and Redeem, never Convert', () => {
    wording('en', 'Mint', 'Mint UUSD', 'Redeem USDC', 'Redeem');
  });
  it('calls the directions 铸造 and 赎回, never 转换 or 换回', () => {
    // 赎回 is the app-wide zh term for the contract verb `redeem` (POL/PT/YT/vault/CDP all use
    // it); 换回 was a one-off that read colloquial.
    wording('zh', '铸造', '铸造 UUSD', '赎回 USDC', '赎回');
  });
  it('keeps the click path read-free of the quote it already shows', async () => {
    // The dialog computes the receive figure itself; a second quote pair on the click would
    // cost two chain round trips (about three seconds on a slow link) before the review card.
    psmMock.start.mockClear();
    render(
      createElement(MintDialog, {
        locale: 'en',
        triggerLabel: 'Open',
        uAssetSymbol: 'UUSD',
        reserveSymbol: 'USDC',
        chains: [{ chainId: ARB, name: 'Arbitrum Sepolia' }],
        psmByChain: { [ARB]: pair(ARB, 100) },
        uAssetBalanceByChain: { [ARB]: 10 },
        reserveBalancesByChain: { [ARB]: { USDC: 1_000 } },
        defaultChainId: ARB,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    fireEvent.change(screen.getByLabelText('Amount (USDC)'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mint' }));
    // The click resolves the prewarmed draft first (null here: the mock has no prepare).
    await waitFor(() => expect(psmMock.start).toHaveBeenCalledTimes(1));
    expect(psmMock.start.mock.calls[0]![0]).toBe('mint');
    expect(psmMock.start.mock.calls[0]![3]).toEqual(
      expect.objectContaining({
        onResolvedPair: expect.any(Function),
        resolvePrepared: expect.any(Function),
      }),
    );
  });
});
