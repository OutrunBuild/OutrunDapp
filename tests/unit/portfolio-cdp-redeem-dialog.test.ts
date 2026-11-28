// @vitest-environment jsdom
// CDP redeem Max fill: a redeem is a repay, so the fill can never exceed the outstanding
// debt. Max must prefill min(balance, debt) — the raw wallet balance trips the dialog's
// own ≤debt gate and leaves the CTA dead on the very click meant to arm it.
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import { getCopy } from '../../components/global/copy';
import { CdpRedeemDialog } from '../../components/portfolio/portfolio-dialogs';

const redeemState = vi.hoisted(() => ({
  account: {
    source: 'real' as string,
    connected: true,
    address: '0xabc' as string | null,
  },
  tx: {
    context: { txHash: null, review: null },
    display: 'idle' as string,
    reviewing: false,
    active: false,
    running: false,
    executeDirect: vi.fn(),
    executeSession: vi.fn(),
    reset: vi.fn(),
  },
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    ...redeemState.account,
    connectAction: () => undefined,
    switchChainAction: async () => false,
  }),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: 11155111, setPageChain: vi.fn() }),
}));
vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => redeemState.tx,
  useClearOnConfirmed: () => undefined,
}));
vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));

const COPY = getCopy('en').portfolio.positions;

afterEach(() => {
  cleanup();
});

function openRedeem(props: { uAssetBalance: number | null; debt: number }): Promise<void> {
  render(
    createElement(CdpRedeemDialog, {
      locale: 'en' as Locale,
      triggerLabel: 'Redeem position',
      uAssetSymbol: 'UUSD',
      collateralSymbol: 'sUSDS',
      collateralAmount: 1000,
      debt: props.debt,
      uAssetBalance: props.uAssetBalance,
    }),
  );
  return (async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Redeem position' }));
    await screen.findByText(`${COPY.cdpRedeem} · UUSD`);
  })();
}

function amountInput(): HTMLInputElement {
  return screen.getByLabelText(`${COPY.amount} (UUSD)`) as HTMLInputElement;
}

describe('CdpRedeemDialog Max fill', () => {
  it('clamps Max to the outstanding debt when the wallet balance exceeds it', async () => {
    await openRedeem({ uAssetBalance: 1_689_081.06, debt: 1000 });
    fireEvent.click(screen.getByRole('button', { name: COPY.max }));
    expect(amountInput().value).toBe('1000');
  });

  it('fills the wallet balance when it sits below the debt', async () => {
    await openRedeem({ uAssetBalance: 512.5, debt: 1000 });
    fireEvent.click(screen.getByRole('button', { name: COPY.max }));
    expect(amountInput().value).toBe('512.5');
  });
});
