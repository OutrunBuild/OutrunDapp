// @vitest-environment jsdom
// Repro for b13-9: PoolAddLiquidityDialog derives the deadline with
// `(Number(deadlineText) || 10) * 60` (empty/0 -> 10 minutes; non-whole '1.5' -> 90s) instead
// of the documented deadlineToNumber (empty/0 -> 1 minute) and never gates the CTA on the
// whole-minute validation that SwapSettings renders.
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
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { decodeFunctionData, type Hex } from 'viem';

import { setActiveEip1193Provider } from '@/lib/web3/active-provider';
import { erc20ReadAbi, swapRouterAbi } from '@/lib/web3/abis';
import { getCopy } from '@/components/global/copy';
import { PoolAddLiquidityDialog } from '@/components/verse/pool-add-liquidity-dialog';

const H = vi.hoisted(() => ({
  specs: [] as Array<{ deadline: number; calls: Array<{ target: string; callData: string }> }>,
  verseId: '342',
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
      pol: 100,
      pt: 100,
      exact: { memecoin: exact, uAsset: exact, pol: exact, pt: exact },
    };
  },
}));
vi.mock('@/components/verse/pool-live-ratio', () => ({
  usePoolLiveRatio: () => ({ ratio: null, pending: false }),
}));

beforeEach(() => {
  H.specs = [];
  H.verseId = '342';
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

const E = 10n ** 18n;
const mainPool = { pool: 'main', baseSymbol: 'SMPL', quoteSymbol: 'UUSD', lpPerQuote: 0.5 };

function liquidityChain() {
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute({ memecoin: `0x${'b1'.repeat(20)}` }),
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: swapRouterAbi, name: 'lpToken', result: CLICK.LP },
    { abi: swapRouterAbi, name: 'quoteExactAmountsForLiquidity', result: [2n * E, 4n * E] },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ]);
  setActiveEip1193Provider(chain.provider as never);
  return chain;
}

async function openAndSetDeadline(
  chain: ReturnType<typeof clickPathChain>,
  element: ReactElement,
  deadline: string,
) {
  const copy = getCopy('en').verseDesk;
  render(element);
  fireEvent.click(screen.getByRole('button', { name: copy.addLiquidityShort }));
  fireEvent.change(await screen.findByLabelText(`${copy.addLiquidityDialogTitle} SMPL`), {
    target: { value: '1' },
  });
  fireEvent.change(screen.getByLabelText(`${copy.addLiquidityDialogTitle} UUSD`), {
    target: { value: '2' },
  });
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: copy.addLiquiditySettingsTitle }));
  const deadlineInput = await screen.findByLabelText(
    `${copy.transactionDeadline} ${copy.deadlineUnit}`,
  );
  fireEvent.change(deadlineInput, { target: { value: deadline } });
  await chain.idle();
  chain.reset();
  return { copy, dialog };
}

describe('b13-9: Add Liquidity deadline follows deadlineToNumber and gates non-whole minutes', () => {
  it("empty/'0' deadline falls back to the documented 1 minute, not 10", async () => {
    const chain = liquidityChain();
    const { copy, dialog } = await openAndSetDeadline(
      chain,
      createElement(PoolAddLiquidityDialog, {
        locale: 'en',
        pool: mainPool as never,
        pol: null,
        price: 2,
        uAssetUsd: 1,
        viewChain: CLICK.CHAIN,
      }),
      '0',
    );
    const before = Math.floor(Date.now() / 1000);
    fireEvent.click(within(dialog).getByRole('button', { name: copy.addLiquidity }));
    await waitFor(() => expect(H.specs.length).toBe(1));
    const after = Math.floor(Date.now() / 1000);

    const spec = H.specs[0]!;
    expect(spec.deadline).toBeGreaterThanOrEqual(before + 60);
    expect(spec.deadline).toBeLessThanOrEqual(after + 62);

    // The router calldata deadline carries the same derivation (addLiquidity arg #7).
    const routerCall = spec.calls.find((call) => call.target.toLowerCase() === CLICK.ROUTER);
    expect(routerCall).toBeDefined();
    const decoded = decodeFunctionData({
      abi: swapRouterAbi,
      data: routerCall!.callData as Hex,
    }) as { functionName: string; args: readonly unknown[] };
    expect(decoded.functionName).toBe('addLiquidity');
    expect(Number(decoded.args[7])).toBe(spec.deadline);
  });

  it("non-whole deadline '1.5' blocks submission instead of signing 90s", async () => {
    const chain = liquidityChain();
    const { copy, dialog } = await openAndSetDeadline(
      chain,
      createElement(PoolAddLiquidityDialog, {
        locale: 'en',
        pool: mainPool as never,
        pol: null,
        price: 2,
        uAssetUsd: 1,
        viewChain: CLICK.CHAIN,
      }),
      '1.5',
    );
    const cta = within(dialog).getByRole('button', {
      name: copy.addLiquidity,
    }) as HTMLButtonElement;
    fireEvent.click(cta);
    await chain.idle();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(H.specs.length, `signed spec deadline=${H.specs[0]?.deadline ?? 'none'}`).toBe(0);
    expect(cta.disabled).toBe(true);
  });
});
