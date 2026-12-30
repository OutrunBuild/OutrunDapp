// @vitest-environment jsdom
// add-09: CdpRedeemDialog derives the pro-rata denominator from positions()'s stored
// principalDebt + settled accruedInterest, while the contract's previewRedeem/redeem split
// against _extrapolatedInterest (pending interest included). With pending interest the built
// syRedeemed is too large and previewRedeem pulls more uAsset than the user entered.
import {
  CLICK,
  accountCenterMock,
  chainConfigMock,
  silentComponentsMock,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
  type FakeRoute,
} from '../support/click-path';
import { createElement } from 'react';
import { getAbiItem, decodeFunctionData, encodeFunctionResult, toFunctionSelector } from 'viem';
import type { Abi, AbiFunction, Hex } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, stakingPositionAbi } from '../../lib/web3/abis';
import { toBaseUnits } from '../../lib/web3/base-units';
import { CdpRedeemDialog } from '../../components/portfolio/portfolio-dialogs';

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
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** Provider over a selector table whose previewRedeem is computed from the real leg split. */
function chainWithLegSplit(routes: FakeRoute[], preview: (syRedeemed: bigint) => bigint[]) {
  const table = new Map<string, FakeRoute>();
  for (const route of routes) {
    const item = getAbiItem({ abi: route.abi, name: route.name }) as AbiFunction;
    table.set(toFunctionSelector(item), route);
  }
  const provider = {
    request: async ({ method, params }: { method: string; params?: readonly unknown[] }) => {
      if (method === 'eth_chainId') return `0x${CLICK.CHAIN.toString(16)}`;
      const data = (params?.[0] as { data?: `0x${string}` } | undefined)?.data ?? '0x';
      const route = method === 'eth_call' ? table.get(data.slice(0, 10)) : undefined;
      if (!route) throw new Error(`unexpected ${method} ${data.slice(0, 10)}`);
      if (route.name === 'previewRedeem') {
        const decoded = decodeFunctionData({ abi: stakingPositionAbi, data });
        const syRedeemed = (decoded.args as readonly [bigint, bigint, Hex])[1];
        return encodeFunctionResult({
          abi: route.abi as Abi,
          functionName: 'previewRedeem',
          result: preview(syRedeemed),
        });
      }
      return encodeFunctionResult({
        abi: route.abi as Abi,
        functionName: route.name,
        result: route.result,
      });
    },
  };
  return { provider };
}

beforeEach(() => H.request.mockClear());
afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

describe('add-09 CDP pro-rata denominator includes pending interest', () => {
  it('a 500 uAsset repay against a 1150 debt (150 pending) never pulls more than 500', async () => {
    const syStaked = 1000n * E18;
    const principalDebt = 1000n * E18;
    const pendingInterest = 150n * E18; // accruedInterest settled = 0, live positionDebt = 1150
    const entered = 500n * E18;
    const chain = chainWithLegSplit(
      [
        {
          abi: stakingPositionAbi,
          name: 'positions',
          result: [CLICK.EOA, syStaked, principalDebt, 0n, 10n ** 27n],
        },
        { abi: stakingPositionAbi, name: 'positionDebt', result: principalDebt + pendingInterest },
        { abi: stakingPositionAbi, name: 'pendingInterest', result: pendingInterest },
        { abi: erc20ReadAbi, name: 'decimals', result: 18 },
        { abi: stakingPositionAbi, name: 'SY', result: CLICK.UASSET },
        { abi: stakingPositionAbi, name: 'previewRedeem', result: [0n, 0n, 0n] },
        { abi: erc20ReadAbi, name: 'allowance', result: 0n },
      ],
      // Contract previewRedeem: _computeRedeemLegs(principal, _extrapolatedInterest, syRedeemed, syStaked).
      (syRedeemed) => [
        ceilDiv(principalDebt * syRedeemed, syStaked),
        ceilDiv(pendingInterest * syRedeemed, syStaked),
        syRedeemed,
      ],
    );
    setActiveEip1193Provider(chain.provider as never);
    render(
      createElement(CdpRedeemDialog, {
        locale: 'en',
        triggerLabel: 'Open repay',
        uAssetSymbol: 'UUSD',
        collateralSymbol: 'sUUSD',
        collateralAmount: 1000,
        debt: 1150, // the row's live positionDebt read
        uAssetBalance: 10_000,
        positionId: 7,
        spAddress: CLICK.SP,
        chainId: CLICK.CHAIN,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open repay' }));
    fireEvent.change(await screen.findByLabelText(/^Amount/), { target: { value: '500' } });
    const cta = screen.getByRole('button', { name: 'Redeem' }) as HTMLButtonElement;
    expect(cta.disabled).toBe(false);
    fireEvent.click(cta);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const spec = H.request.mock.calls[0]?.[0] as {
      review: { inputs: string };
      quoteId: string;
    };
    const pulled = toBaseUnits(spec.review.inputs.split(' ')[0], 18);
    expect(pulled).toBeLessThanOrEqual(entered + 2n);
    expect(pulled).toBeGreaterThanOrEqual(entered);
  });
});
