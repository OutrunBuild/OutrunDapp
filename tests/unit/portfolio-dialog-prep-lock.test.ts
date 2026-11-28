// @vitest-environment jsdom
// The portfolio dialogs' confirmation renders the LIVE form while the spec was snapshotted at the
// click. Editing the amount during preparation (alignment + the amount-shaped reads) would make
// the confirmation window describe a different amount than the signed batch: "review shows 10,
// executes 8". Bridge/Mint lock the field for that reason; CDP redeem and USR savings must too.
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { encodeFunctionResult, getAbiItem, toFunctionSelector } from 'viem';
import type { Abi, AbiFunction } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, stakingPositionAbi } from '../../lib/web3/abis';
import { getCopy } from '../../components/global/copy';
import {
  CdpRedeemDialog,
  cdpRedeemShape,
  UsrSavingsDialog,
} from '../../components/portfolio/portfolio-dialogs';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
}));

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
    'UAsset.UETH': CLICK.MEME,
    'OutrunUSRVault.UUSD': CLICK.VAULT,
  }),
);

beforeEach(() => {
  H.request.mockClear();
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let settle = (): void => undefined;
  const promise = new Promise<void>((done) => {
    settle = done;
  });
  return { promise, resolve: () => settle() };
}

/** A provider that answers every route at once except `hold`, whose answer the test releases:
 *  the dialog is caught mid-preparation, exactly the window a second edit can land in. */
function heldChain(chainId: number, routes: FakeRoute[], hold: string) {
  const table = new Map<string, FakeRoute>();
  for (const route of routes) {
    const item = getAbiItem({ abi: route.abi, name: route.name }) as AbiFunction;
    table.set(toFunctionSelector(item), route);
  }
  const gate = deferred();
  const reached = deferred();
  const provider = {
    request: async ({ method, params }: { method: string; params?: readonly unknown[] }) => {
      if (method === 'eth_chainId') return `0x${chainId.toString(16)}`;
      const data = (params?.[0] as { data?: string } | undefined)?.data ?? '';
      const route = method === 'eth_call' ? table.get(data.slice(0, 10)) : undefined;
      if (!route) throw new Error(`prep-lock chain: unexpected ${method}`);
      if (route.name === hold) {
        reached.resolve();
        await gate.promise;
      }
      return encodeFunctionResult({
        abi: route.abi as Abi,
        functionName: route.name,
        result: route.result,
      });
    },
  };
  return { provider, release: gate.resolve, reached: reached.promise };
}

async function fillAndClick(
  element: React.ReactElement,
  trigger: string,
  cta: string,
  amount: string,
): Promise<HTMLInputElement> {
  render(element);
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  const field = (await screen.findByLabelText(/^Amount/)) as HTMLInputElement;
  fireEvent.change(field, { target: { value: amount } });
  fireEvent.click(screen.getByRole('button', { name: cta }));
  return field;
}

describe('CDP redeem: the form locks while the spec is being prepared', () => {
  const routes: FakeRoute[] = [
    {
      abi: stakingPositionAbi,
      name: 'positions',
      result: [CLICK.EOA, 10n ** 18n, 500n * 10n ** 6n, 1n * 10n ** 6n, 0n],
    },
    { abi: erc20ReadAbi, name: 'decimals', result: 6 },
    { abi: stakingPositionAbi, name: 'SY', result: CLICK.UASSET },
    {
      abi: stakingPositionAbi,
      name: 'previewRedeem',
      result: [99n * 10n ** 6n, 1n * 10n ** 6n, 100n * 10n ** 6n],
    },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ];

  it('an edit mid-preparation neither moves the field nor the staged spec', async () => {
    const chain = heldChain(CLICK.CHAIN, routes, 'positions');
    setActiveEip1193Provider(chain.provider as never);
    const copy = getCopy('en').portfolio.positions;

    const field = await fillAndClick(
      createElement(CdpRedeemDialog, {
        locale: 'en',
        triggerLabel: 'Open repay',
        uAssetSymbol: 'UETH',
        collateralSymbol: 'sUSDC',
        collateralAmount: 1_000,
        debt: 100,
        uAssetBalance: 1_000,
        positionId: 7,
        spAddress: CLICK.SP,
        chainId: CLICK.CHAIN,
      }),
      'Open repay',
      copy.cdpRedeem,
      '1',
    );
    await chain.reached;

    fireEvent.change(field, { target: { value: '8' } });
    expect(field.value).toBe('1');

    chain.release();
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const spec = H.request.mock.calls[0]?.[0] as {
      quoteId: string;
      review: { inputs: string };
    };
    // The spec is the click-time amount: 1 uAsset of a 501 uAsset standing pro-rates to this SY.
    expect(spec.quoteId).toBe(
      `cdp-redeem:7:${
        cdpRedeemShape({
          amount: '1',
          syStaked: 10n ** 18n,
          principalDebt: 500n * 10n ** 6n,
          accruedInterest: 1n * 10n ** 6n,
          decimals: 6,
        }).syRedeemed
      }`,
    );
    expect(spec.review.inputs).toBe('100 UETH');
  });
});

describe('USR deposit: the form locks while the spec is being prepared', () => {
  const routes: FakeRoute[] = [
    { abi: erc20ReadAbi, name: 'decimals', result: 6 },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ];

  it('an edit mid-preparation neither moves the field nor the staged spec', async () => {
    const chain = heldChain(CLICK.CHAIN, routes, 'allowance');
    setActiveEip1193Provider(chain.provider as never);
    const copy = getCopy('en').portfolio.savings;

    const field = await fillAndClick(
      createElement(UsrSavingsDialog, {
        locale: 'en',
        triggerLabel: 'Open savings',
        mode: 'deposit',
        vault: {
          shareSymbol: 'sUUSD',
          uAssetSymbol: 'UUSD',
          rate: 0.05,
          rateActive: true,
          myShares: 500,
          myAssets: 500,
        },
        uAssetBalance: 1_000,
        chainId: CLICK.CHAIN,
      }),
      'Open savings',
      copy.depositCta,
      '1',
    );
    await chain.reached;

    fireEvent.change(field, { target: { value: '8' } });
    expect(field.value).toBe('1');

    chain.release();
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const spec = H.request.mock.calls[0]?.[0] as {
      quoteId: string;
      review: { inputs: string };
    };
    expect(spec.quoteId).toBe('usr:UUSD:deposit:1000000');
    expect(spec.review.inputs).toBe('1 UUSD');
  });
});
