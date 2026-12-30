// @vitest-environment jsdom
// b19-17: ProtectionExitDialog derives the split deadline as (Number(deadlineText) || 10) * 60
// instead of deadlineToNumber (whole minutes, empty/0 -> 1 minute) and never gates the CTA on
// isWholeMinutes; '1.234' makes BigInt() throw (generic failure) and empty means 10 min not 1.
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
  type FakeRoute,
} from '../support/click-path';
import { sampleVerse } from '../support/verse';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { decodeFunctionData, type Abi } from 'viem';
import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, launcherAbi, swapRouterAbi } from '../../lib/web3/abis';
import { getCopy } from '../../components/global/copy';
import { ProtectionExitDialog } from '../../components/portfolio/protection-exit-dialog';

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
vi.mock('@/components/verse/pool-remove-quote', () => ({
  usePoolRemoveQuote: () => ({ quote: null }),
}));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));

beforeEach(() => H.request.mockClear());
afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

function splitRoutes(): FakeRoute[] {
  return [
    verseRegistryRoute(),
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
    {
      abi: swapRouterAbi,
      name: 'quoteExactAmountsForLiquidity',
      result: [2n * 10n ** 18n, 4n * 10n ** 18n],
    },
  ];
}

async function openSplit() {
  const action = getCopy('en').portfolio.action;
  const desk = getCopy('en').verseDesk;
  const chain = clickPathChain(CLICK.CHAIN, splitRoutes());
  setActiveEip1193Provider(chain.provider as never);
  render(
    createElement(ProtectionExitDialog, {
      locale: 'en',
      triggerLabel: 'Open exit',
      context: {
        verse: sampleVerse({
          id: 'verse-77',
          chainId: CLICK.CHAIN,
          stage: 'unlocked',
          raiseAsset: 'UUSD',
        }),
        pol: { uAssetPerPol: 1 } as never,
        price: 1,
        uAssetUsd: 1,
        chainId: CLICK.CHAIN,
      },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open exit' }));
  fireEvent.change(await screen.findByLabelText(`${action.exitTitle} POL-SMPL`), {
    target: { value: '1' },
  });
  fireEvent.click(
    screen.getByRole('button', {
      name: action.exitModeSplit.replace('{m}', 'SMPL').replace('{u}', 'UUSD'),
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: action.exitSettingsTitle }));
  const deadlineInput = (await screen.findByLabelText(
    `${desk.transactionDeadline} ${desk.deadlineUnit}`,
  )) as HTMLInputElement;
  return { chain, action, deadlineInput };
}

describe('b19-17 split deadline derivation / validation', () => {
  const redeemUnwrapAbi = launcherAbi.filter(
    (item) =>
      item.type === 'function' &&
      item.name === 'redeemMemecoinLiquidity' &&
      item.inputs.length === 6,
  ) as Abi;
  const decodeDeadline = (callData: `0x${string}`): bigint => {
    const decoded = decodeFunctionData({ abi: redeemUnwrapAbi, data: callData });
    const deadline = decoded.args?.[5];
    if (typeof deadline !== 'bigint') throw new Error('redeemMemecoinLiquidity deadline missing');
    return deadline;
  };

  it('an empty deadline falls back to the documented 1 minute (deadlineToNumber), not 10', async () => {
    const { chain, action, deadlineInput } = await openSplit();
    fireEvent.change(deadlineInput, { target: { value: '' } });
    const before = Math.floor(Date.now() / 1000);
    const cta = screen.getByRole('button', { name: action.exitCta }) as HTMLButtonElement;
    expect(cta.disabled).toBe(false);
    fireEvent.click(cta);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const after = Math.floor(Date.now() / 1000);
    const spec = H.request.mock.calls[0]?.[0] as {
      calls: Array<{ target: string; callData: `0x${string}` }>;
    };
    const actionCall = spec.calls.find(
      (call) => call.target.toLowerCase() === VERSE_ADDRESSES.MemeverseLauncher.toLowerCase(),
    );
    expect(actionCall).toBeTruthy();
    const deadline = decodeDeadline((actionCall as { callData: `0x${string}` }).callData);
    expect(deadline).toBeGreaterThanOrEqual(BigInt(before + 60));
    expect(deadline).toBeLessThanOrEqual(BigInt(after + 60));
    await chain.idle();
  });

  it("'0' deadline also falls back to the documented 1 minute", async () => {
    const { chain, action, deadlineInput } = await openSplit();
    fireEvent.change(deadlineInput, { target: { value: '0' } });
    const before = Math.floor(Date.now() / 1000);
    const cta = screen.getByRole('button', { name: action.exitCta }) as HTMLButtonElement;
    expect(cta.disabled).toBe(false);
    fireEvent.click(cta);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const after = Math.floor(Date.now() / 1000);
    const spec = H.request.mock.calls[0]?.[0] as {
      deadline: number;
      calls: Array<{ target: string; callData: `0x${string}` }>;
    };
    const actionCall = spec.calls.find(
      (call) => call.target.toLowerCase() === VERSE_ADDRESSES.MemeverseLauncher.toLowerCase(),
    );
    expect(actionCall).toBeTruthy();
    const deadline = decodeDeadline((actionCall as { callData: `0x${string}` }).callData);
    expect(deadline).toBeGreaterThanOrEqual(BigInt(before + 60));
    expect(deadline).toBeLessThanOrEqual(BigInt(after + 60));
    expect(spec.deadline).toBe(Number(deadline));
    await chain.idle();
  });

  it('a fractional-minute deadline is invalid and never reaches the BigInt conversion', async () => {
    const { action, deadlineInput } = await openSplit();
    fireEvent.change(deadlineInput, { target: { value: '1.234' } });
    // SwapSettings shows the whole-minutes FieldError for this input; the CTA must not arm.
    expect(screen.getByText(getCopy('en').verseDesk.deadlineWholeMinutes)).toBeTruthy();
    const cta = screen.getByRole('button', { name: action.exitCta }) as HTMLButtonElement;
    expect(cta.disabled).toBe(true);
  });
});
