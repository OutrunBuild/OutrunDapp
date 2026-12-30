// @vitest-environment jsdom
// PolRedeemPtYtDialog: the YT memecoin USD echo row is a float product (amount × per-unit
// redemption × pool price × uAsset USD), so it must render through the shared amount
// formatter like the dialog's sibling USD rows instead of interpolating the raw float.
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { PolRedeemPtYtDialog } from '@/components/verse/pol-redeem-pt-yt-dialog';
import { getCopy } from '@/components/global/copy';
import { formatAmount } from '@/components/global/signal-ui';
import { sampleVerse } from '@/tests/support/verse';

const EOA = '0x00000000000000000000000000000000000000cc';

vi.mock('next/navigation', () => ({
  useParams: () => ({ verseId: '1' }),
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: EOA,
    chainId: 421614,
    chainSupported: true,
    connectAction: () => undefined,
    switchChainAction: async () => true,
  }),
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: 'idle',
    active: false,
    running: false,
    context: { txHash: null, chainId: null, errorKind: null, submitted: false },
    reset: () => undefined,
  }),
  useClearOnConfirmed: () => undefined,
}));

vi.mock('@/components/global/tx-confirm-dialog', () => ({
  useTxConfirm: () => ({
    request: async () => undefined,
    preparing: false,
    open: false,
    reset: () => undefined,
  }),
  TxConfirmDialog: () => null,
}));

vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({
    successOpen: false,
    setSuccessOpen: () => undefined,
    receipt: null,
  }),
}));

vi.mock('@/components/global/tx-progress-dialog', () => ({ TxProgressDialog: () => null }));
vi.mock('@/components/global/tx-success-dialog', () => ({ TxSuccessDialog: () => null }));
vi.mock('@/components/global/use-verse-session-prefetch', () => ({
  useVerseSessionPrefetchOn: () => undefined,
}));
vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));
vi.mock('@/components/verse/view-exec-chain', () => ({
  useVerseExecChain: () => ({ execChain: 421614 }),
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
}));
vi.mock('@/components/verse/trade-balances', () => ({
  useVerseBalances: () => null,
}));

afterEach(cleanup);

describe('PolRedeemPtYtDialog YT memecoin USD echo', () => {
  it('renders the formatted USD value, not the raw float product', () => {
    const locale = 'en' as const;
    const copy = getCopy(locale).verseDesk;
    const verse = sampleVerse({
      chainId: 421614,
      stage: 'unlocked',
      symbol: 'SMPL',
      raiseAsset: 'UUSD',
    });
    // 1 * 0.1 * 0.7 * 1 = 0.06999999999999999 in binary float
    const pol = {
      polAddress: '0x00000000000000000000000000000000000000d1',
      polSupply: 1000,
      uAssetPerPol: 1,
      nominalValuePerPol: 1,
      marketPricePerPol: 0.7,
      marketPricePerPt: 0.7,
      marketPricePerYt: null,
      flashUserFeeRate: 0.003,
      ytRedeemUAssetPerUnit: null,
      ytRedeemMemecoinPerUnit: 0.1,
    };

    render(
      createElement(PolRedeemPtYtDialog, {
        locale,
        verse,
        pol: pol as never,
        mode: 'yt',
        price: 0.7,
        uAssetUsd: 1,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: copy.redeemYt }));
    fireEvent.change(screen.getByLabelText(`${copy.redeemYt} YT-SMPL`), {
      target: { value: '1' },
    });

    const expected = `≈ $${formatAmount(0.1 * 0.7 * 1, locale)}`;
    const row = screen.getByText(/≈ \$/);
    expect(row.textContent).toBe(expected);
  });
});
