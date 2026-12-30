// @vitest-environment jsdom
// Repro (add-10): ProtectionExitDialog split mode runs the on-chain unwrap with the
// user-selected transaction deadline (deadlineText, default 10 minutes), but stages the
// WriteSpec with a hardcoded now + 3600s. The confirm window expires on spec.deadline
// (tx-confirm-dialog.tsx:245-259), so with the default settings the review stays open 50
// minutes past the contract deadline and can submit an already-expired call.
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
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { decodeFunctionData, type Hex } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, launcherAbi, swapRouterAbi } from '../../lib/web3/abis';
import { getCopy } from '../../components/global/copy';
import { ProtectionExitDialog } from '../../components/portfolio/protection-exit-dialog';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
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
vi.mock('@/components/verse/pool-remove-quote', () => ({
  usePoolRemoveQuote: () => ({ quote: null }),
}));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));

const E = 10n ** 18n;

beforeEach(() => {
  H.request.mockClear();
  H.request.mockImplementation(async () => {
    H.onRequest?.();
  });
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
  H.onRequest = null;
});

function redeemDeadlineFromCalldata(callData: Hex): bigint {
  const overload = (launcherAbi as readonly unknown[]).filter(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { type?: unknown }).type === 'function' &&
      (entry as { name?: unknown }).name === 'redeemMemecoinLiquidity' &&
      ((entry as { inputs?: unknown }).inputs as readonly unknown[]).length === 6,
  );
  const decoded = decodeFunctionData({
    abi: overload as typeof launcherAbi,
    data: callData,
  });
  return (decoded.args as readonly unknown[] | undefined)?.[5] as bigint;
}

describe('add-10: split-mode exit confirm deadline matches the on-chain deadline', () => {
  it('stages WriteSpec.deadline from deadlineText (10 min default), not now + 3600', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute(),
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 10n ** 30n },
      { abi: swapRouterAbi, name: 'quoteExactAmountsForLiquidity', result: [2n * E, 4n * E] },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    const action = getCopy('en').portfolio.action;

    render(
      createElement(ProtectionExitDialog, {
        locale: 'en',
        triggerLabel: 'Open exit',
        context: {
          verse: sampleVerse({ id: 'verse-77', chainId: CLICK.CHAIN, stage: 'unlocked' }),
          pol: { uAssetPerPol: 1 } as never,
          price: null,
          uAssetUsd: null,
          chainId: CLICK.CHAIN,
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open exit' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: action.exitModeSplit.replace('{m}', 'SMPL').replace('{u}', 'UUSD'),
      }),
    );
    fireEvent.change(await screen.findByLabelText(`${action.exitTitle} POL-SMPL`), {
      target: { value: '1' },
    });
    const dialog = await screen.findByRole('dialog');
    await chain.idle();
    const before = Math.floor(Date.now() / 1000);
    fireEvent.click(within(dialog).getByRole('button', { name: action.exitCta }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const after = Math.floor(Date.now() / 1000);

    const spec = H.request.mock.calls[0]?.[0] as {
      deadline: number;
      calls: { target: string; callData: Hex }[];
    };
    const redeem = spec.calls.find(
      (call) => call.target.toLowerCase() === CLICK.LAUNCHER.toLowerCase(),
    );
    expect(redeem).toBeDefined();
    const chainDeadline = Number(redeemDeadlineFromCalldata(redeem!.callData));

    // The contract deadline follows the default 10-minute setting.
    expect(chainDeadline).toBeGreaterThanOrEqual(before + 600);
    expect(chainDeadline).toBeLessThanOrEqual(after + 600);

    // The staged spec must expire with the call it carries (tx-confirm-dialog closes the
    // window on spec.deadline), otherwise the window outlives the on-chain deadline.
    // Allow a one-second wall-clock tick between the two derivations; the bug is 3000s.
    expect(Math.abs(spec.deadline - chainDeadline)).toBeLessThanOrEqual(1);
    expect(spec.deadline).toBeLessThanOrEqual(after + 601);
  });
});
