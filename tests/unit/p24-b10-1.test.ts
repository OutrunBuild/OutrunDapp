// @vitest-environment jsdom
// b10-1: cdpRedeemShape classifies full repay from float-rounded estimateBaseUnitsCeil(Number(amount))
// while the pro-rata numerator parses the exact input string. Inputs accepted by the dialog gate
// (Number(amount) <= debt) can therefore produce syRedeemed > syStaked (contract revert
// ExceedsPositionBalance) or classify a partial as full.
import {
  CLICK,
  accountCenterMock,
  chainConfigMock,
  clickPathChain,
  silentComponentsMock,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, stakingPositionAbi } from '../../lib/web3/abis';
import { cdpRedeemShape, CdpRedeemDialog } from '../../components/portfolio/portfolio-dialogs';

const H = vi.hoisted(() => ({ request: vi.fn(async (_spec: unknown) => undefined) }));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CLICK.CHAIN, setPageChain: () => undefined }),
}));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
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

const E18 = 10n ** 18n;

beforeEach(() => H.request.mockClear());
afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

describe('b10-1 exact base-unit full-repay classification', () => {
  it('never returns syRedeemed > syStaked for an accepted wei-boundary input', () => {
    const copy = cdpRedeemShape({
      amount: '30000.000000000000000001',
      syStaked: 30_000n * E18,
      principalDebt: 30_000n * E18,
      accruedInterest: 0n,
      decimals: 18,
    });
    expect(copy.syRedeemed).toBeLessThanOrEqual(30_000n * E18);
  });

  it('a wei below the debt stays a partial pro-rata (never burns the whole position)', () => {
    const syStaked = 60_000n * E18;
    const totalDebt = 30_000n * E18 - 1n;
    const entered = 29_999_999_999_999_999_999_998n;
    const expected = (entered * syStaked + totalDebt - 1n) / totalDebt;
    const copy = cdpRedeemShape({
      amount: '29999.999999999999999998',
      syStaked,
      principalDebt: totalDebt,
      accruedInterest: 0n,
      decimals: 18,
    });
    expect(copy.syRedeemed).toBe(expected);
    expect(copy.syRedeemed).toBeLessThan(syStaked);
  });

  it('the dialog does not arm a redeem the contract rejects with ExceedsPositionBalance', async () => {
    const syStaked = 30_000n * E18;
    const totalDebt = 30_000n * E18;
    const chain = clickPathChain(CLICK.CHAIN, [
      {
        abi: stakingPositionAbi,
        name: 'positions',
        result: [CLICK.EOA, syStaked, totalDebt, 0n, 0n],
      },
      { abi: stakingPositionAbi, name: 'positionDebt', result: totalDebt },
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: stakingPositionAbi, name: 'SY', result: CLICK.UASSET },
      {
        abi: stakingPositionAbi,
        name: 'previewRedeem',
        result: [totalDebt, 0n, syStaked],
      },
      { abi: erc20ReadAbi, name: 'allowance', result: 0n },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    render(
      createElement(CdpRedeemDialog, {
        locale: 'en',
        triggerLabel: 'Open repay',
        uAssetSymbol: 'UUSD',
        collateralSymbol: 'sUUSD',
        collateralAmount: 30_000,
        debt: 30_000,
        uAssetBalance: 1_000_000,
        positionId: 7,
        spAddress: CLICK.SP,
        chainId: CLICK.CHAIN,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open repay' }));
    fireEvent.change(await screen.findByLabelText(/^Amount/), {
      target: { value: '30000.000000000000000001' },
    });
    const cta = screen.getByRole('button', { name: 'Redeem' }) as HTMLButtonElement;
    expect(cta.disabled).toBe(false);
    fireEvent.click(cta);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const spec = H.request.mock.calls[0]?.[0] as { quoteId: string };
    const syRedeemed = BigInt(spec.quoteId.split(':').pop() as string);
    expect(syRedeemed).toBeLessThanOrEqual(syStaked);
  });
});
