// @vitest-environment jsdom
// Repro for b15-1: PolMintDialog computes the deadline with `(Number(deadlineText) || 10) * 60`
// instead of the documented deadlineToNumber derivation (empty/0 -> 1 minute), and the CTA /
// startMintReview never gate on the whole-minute deadline error.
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
import { sampleVerse } from '../support/verse';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { decodeFunctionData, type Hex } from 'viem';

import { setActiveEip1193Provider } from '@/lib/web3/active-provider';
import { erc20ReadAbi, launcherAbi, swapRouterAbi } from '@/lib/web3/abis';
import { getCopy } from '@/components/global/copy';
import { PolMintDialog } from '@/components/verse/pol-mint-dialog';

const H = vi.hoisted(() => ({
  specs: [] as Array<{ deadline: number; calls: Array<{ target: string; callData: string }> }>,
  verseId: '341',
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
      exact: { memecoin: exact, uAsset: exact, pol: exact },
    };
  },
}));
vi.mock('@/components/verse/pool-mint-quote', () => ({
  usePoolMintQuote: () => ({ quote: null }),
}));

beforeEach(() => {
  H.specs = [];
  H.verseId = '341';
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

const E = 10n ** 18n;
const unlocked = sampleVerse({ chainId: CLICK.CHAIN, stage: 'unlocked', raiseAsset: 'UUSD' });

function liquidityChain() {
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute({ memecoin: `0x${'a1'.repeat(20)}` }),
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: swapRouterAbi, name: 'lpToken', result: CLICK.LP },
    { abi: swapRouterAbi, name: 'quoteExactAmountsForLiquidity', result: [2n * E, 4n * E] },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ]);
  setActiveEip1193Provider(chain.provider as never);
  return chain;
}

/** Open Mint, fill both sides with 1, set the deadline input, then click the CTA. */
async function openAndSetDeadline(
  chain: ReturnType<typeof clickPathChain>,
  element: ReactElement,
  deadline: string,
) {
  const copy = getCopy('en').verseDesk;
  render(element);
  fireEvent.click(screen.getByRole('button', { name: copy.mintPol }));
  fireEvent.change(await screen.findByLabelText(`${copy.mintSupply} ${unlocked.symbol}`), {
    target: { value: '1' },
  });
  fireEvent.change(screen.getByLabelText(`${copy.mintSupply} ${unlocked.raiseAsset}`), {
    target: { value: '1' },
  });
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: copy.mintSettingsTitle }));
  const deadlineInput = await screen.findByLabelText(
    `${copy.transactionDeadline} ${copy.deadlineUnit}`,
  );
  fireEvent.change(deadlineInput, { target: { value: deadline } });
  await chain.idle();
  chain.reset();
  return { copy, dialog };
}

function ctaOf(dialog: HTMLElement, name: string) {
  return within(dialog).getByRole('button', { name }) as HTMLButtonElement;
}

describe('b15-1: Mint deadline follows deadlineToNumber and gates non-whole minutes', () => {
  it("empty/'0' deadline falls back to the documented 1 minute, not 10", async () => {
    const chain = liquidityChain();
    const { copy, dialog } = await openAndSetDeadline(
      chain,
      createElement(PolMintDialog, { locale: 'en', verse: unlocked, price: 2, uAssetUsd: 1 }),
      '0',
    );
    const before = Math.floor(Date.now() / 1000);
    fireEvent.click(ctaOf(dialog, copy.mintPol));
    await waitFor(() => expect(H.specs.length).toBe(1));
    const after = Math.floor(Date.now() / 1000);

    const spec = H.specs[0]!;
    // deadlineToNumber('0') === 1 minute (slippage-input.ts; docs/design-system/contracts/verse.md:67)
    expect(spec.deadline).toBeGreaterThanOrEqual(before + 60);
    expect(spec.deadline).toBeLessThanOrEqual(after + 62);

    // The calldata deadline carries the same derivation.
    const last = spec.calls[spec.calls.length - 1]!;
    const decoded = decodeFunctionData({
      abi: launcherAbi,
      data: last.callData as Hex,
    }) as { functionName: string; args: readonly unknown[] };
    expect(decoded.functionName).toBe('mintPOLToken');
    expect(Number(decoded.args[6])).toBe(spec.deadline);
  });

  it("non-whole deadline '1.5' blocks submission instead of signing 90s", async () => {
    const chain = liquidityChain();
    const { copy, dialog } = await openAndSetDeadline(
      chain,
      createElement(PolMintDialog, { locale: 'en', verse: unlocked, price: 2, uAssetUsd: 1 }),
      '1.5',
    );
    // SwapSettings renders deadlineWholeMinutes for 1.5; the CTA must stay closed while invalid.
    const cta = ctaOf(dialog, copy.mintPol);
    fireEvent.click(cta);
    await chain.idle();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(H.specs.length, `signed spec deadline=${H.specs[0]?.deadline ?? 'none'}`).toBe(0);
    expect(cta.disabled).toBe(true);
  });
});
