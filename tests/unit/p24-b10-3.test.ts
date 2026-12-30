// @vitest-environment jsdom
// b10-3: CdpRedeemDialog's confirm review hardcodes the English row label 'Position' while all
// neighbouring labels come from getCopy(locale); the zh confirm dialog renders mixed English.
import {
  CLICK,
  accountCenterMock,
  chainConfigMock,
  silentComponentsMock,
  txCenterMock,
  txSuccessGateMock,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { CdpRedeemDialog } from '../../components/portfolio/portfolio-dialogs';

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CLICK.CHAIN, setPageChain: () => undefined }),
}));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => ({
  // Render the review rows the dialog hands to the real confirm surface.
  TxConfirmDialog: ({ review }: { review: { rows?: Array<{ label: string; value: string }> } }) =>
    createElement(
      'div',
      { 'data-testid': 'confirm-review' },
      (review.rows ?? []).map((row, i) =>
        createElement('span', { key: i }, `${row.label}:${row.value}`),
      ),
    ),
  useTxConfirm: () => ({
    request: async () => undefined,
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
}));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('next/navigation', () => ({ useParams: () => ({}) }));
vi.mock('@/lib/web3/chains', () =>
  chainConfigMock({
    MemeverseUniswapHook: CLICK.HOOK,
    'UAsset.UUSD': CLICK.UASSET,
  }),
);

afterEach(() => cleanup());

describe('b10-3 localized Position row', () => {
  it('en confirm review renders the localized Position label', () => {
    const view = render(
      createElement(CdpRedeemDialog, {
        locale: 'en',
        triggerLabel: 'Open repay',
        uAssetSymbol: 'UUSD',
        collateralSymbol: 'sUUSD',
        collateralAmount: 100,
        debt: 100,
        uAssetBalance: 1000,
        positionId: 7,
        spAddress: CLICK.SP,
        chainId: CLICK.CHAIN,
      }),
    );
    const text = view.getByTestId('confirm-review').textContent ?? '';
    expect(text).toContain('#7');
    expect(text).toContain('Position');
  });

  it('zh confirm review does not leak the hardcoded English label', () => {
    const view = render(
      createElement(CdpRedeemDialog, {
        locale: 'zh',
        triggerLabel: '赎回',
        uAssetSymbol: 'UUSD',
        collateralSymbol: 'sUUSD',
        collateralAmount: 100,
        debt: 100,
        uAssetBalance: 1000,
        positionId: 7,
        spAddress: CLICK.SP,
        chainId: CLICK.CHAIN,
      }),
    );
    const text = view.getByTestId('confirm-review').textContent ?? '';
    expect(text).toContain('#7');
    expect(text).not.toContain('Position');
    expect(text).toContain('仓位');
  });
});
