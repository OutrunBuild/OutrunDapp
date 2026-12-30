// @vitest-environment jsdom
// Repro for b16-1: Remove Liquidity builds the on-chain deadline from deadlineText but stamps
// WriteSpec.deadline as now+3600, so the confirm window expiry/guard (which reads spec.deadline)
// disagrees with the signed calldata deadline.
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  chainConfigMock,
  clickPathChain,
  silentComponentsMock,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
  verseRegistryRoute,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { decodeFunctionData, type Hex } from 'viem';

import { setActiveEip1193Provider } from '@/lib/web3/active-provider';
import { erc20ReadAbi, swapRouterAbi } from '@/lib/web3/abis';
import { getCopy } from '@/components/global/copy';
import { PoolRemoveLiquidityDialog } from '@/components/verse/pool-remove-liquidity-dialog';

const H = vi.hoisted(() => ({
  specs: [] as Array<{ deadline: number; calls: Array<{ target: string; callData: string }> }>,
  verseId: '343',
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () =>
  txConfirmMock(async (spec) => {
    H.specs.push(spec as never);
  }),
);
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: H.verseId }) }));
vi.mock('@/components/verse/trade-balances', () => ({
  useVerseBalances: () => {
    const exact = { base: 100n * 10n ** 18n, decimals: 18 };
    return {
      memecoin: 100,
      uAsset: 100,
      lp: { main: 100 },
      exact: { memecoin: exact, uAsset: exact, lp: { main: exact } },
    };
  },
}));
vi.mock('@/components/verse/pool-remove-quote', () => ({
  usePoolRemoveQuote: () => ({ quote: null }),
}));

beforeEach(() => {
  H.specs = [];
  H.verseId = '343';
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

const E = 10n ** 18n;
const mainPool = { pool: 'main', baseSymbol: 'SMPL', quoteSymbol: 'UUSD', lpPerQuote: 0.5 };

function liquidityChain() {
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute({ memecoin: `0x${'c1'.repeat(20)}` }),
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: swapRouterAbi, name: 'lpToken', result: `0x${'c3'.repeat(20)}` },
    { abi: swapRouterAbi, name: 'quoteExactAmountsForLiquidity', result: [2n * E, 4n * E] },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ]);
  setActiveEip1193Provider(chain.provider as never);
  return chain;
}

describe('b16-1: Remove Liquidity spec.deadline must match the user-calldata deadline', () => {
  it("stamps spec.deadline from the user's 1-minute deadline, not a hardcoded +3600s", async () => {
    const chain = liquidityChain();
    const copy = getCopy('en').verseDesk;
    render(
      createElement(PoolRemoveLiquidityDialog, {
        locale: 'en',
        pool: mainPool as never,
        pol: null,
        price: 2,
        uAssetUsd: 1,
        viewChain: CLICK.CHAIN,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: copy.removeLiquidity }));
    fireEvent.change(
      await screen.findByLabelText(`${copy.removeLiquidityDialogTitle} SMPL/UUSD LP`),
      {
        target: { value: '1' },
      },
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: copy.removeLiquiditySettingsTitle }));
    fireEvent.change(
      await screen.findByLabelText(`${copy.transactionDeadline} ${copy.deadlineUnit}`),
      {
        target: { value: '1' },
      },
    );
    await chain.idle();
    chain.reset();

    const before = Math.floor(Date.now() / 1000);
    fireEvent.click(within(dialog).getByRole('button', { name: copy.removeLiquidity }));
    await waitFor(() => expect(H.specs.length).toBe(1));
    const after = Math.floor(Date.now() / 1000);

    const spec = H.specs[0]!;
    // Calldata deadline honors the 1-minute setting (deadlineToNumber('1') * 60 + now).
    const routerCall = spec.calls.find((call) => call.target.toLowerCase() === CLICK.ROUTER);
    expect(routerCall).toBeDefined();
    const decoded = decodeFunctionData({
      abi: swapRouterAbi,
      data: routerCall!.callData as Hex,
    }) as { functionName: string; args: readonly unknown[] };
    expect(decoded.functionName).toBe('removeLiquidity');
    const calldataDeadline = Number(decoded.args[6]);
    expect(calldataDeadline).toBeGreaterThanOrEqual(before + 60);
    expect(calldataDeadline).toBeLessThanOrEqual(after + 62);

    // WriteSpec.deadline drives TxConfirmDialog's expiry timer/guard and must equal the
    // calldata deadline (same derivation, one value).
    expect(spec.deadline).toBeGreaterThanOrEqual(before + 60);
    expect(spec.deadline).toBeLessThanOrEqual(after + 62);
    expect(spec.deadline).toBe(calldataDeadline);
  });

  it('uses the default 10-minute setting for both spec.deadline and the calldata deadline', async () => {
    const chain = liquidityChain();
    const copy = getCopy('en').verseDesk;
    render(
      createElement(PoolRemoveLiquidityDialog, {
        locale: 'en',
        pool: mainPool as never,
        pol: null,
        price: 2,
        uAssetUsd: 1,
        viewChain: CLICK.CHAIN,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: copy.removeLiquidity }));
    fireEvent.change(
      await screen.findByLabelText(`${copy.removeLiquidityDialogTitle} SMPL/UUSD LP`),
      { target: { value: '1' } },
    );
    const dialog = await screen.findByRole('dialog');
    await chain.idle();
    chain.reset();

    const before = Math.floor(Date.now() / 1000);
    fireEvent.click(within(dialog).getByRole('button', { name: copy.removeLiquidity }));
    await waitFor(() => expect(H.specs.length).toBe(1));
    const after = Math.floor(Date.now() / 1000);

    const spec = H.specs[0]!;
    const routerCall = spec.calls.find((call) => call.target.toLowerCase() === CLICK.ROUTER);
    const decoded = decodeFunctionData({
      abi: swapRouterAbi,
      data: routerCall!.callData as Hex,
    }) as { functionName: string; args: readonly unknown[] };
    const calldataDeadline = Number(decoded.args[6]);
    expect(calldataDeadline).toBeGreaterThanOrEqual(before + 600);
    expect(calldataDeadline).toBeLessThanOrEqual(after + 602);
    expect(spec.deadline).toBe(calldataDeadline);
  });
});
