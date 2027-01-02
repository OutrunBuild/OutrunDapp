// @vitest-environment jsdom
// ProtectionExitDialog failure states: an empty plan and an RPC preparation failure must
// not collapse into the same generic error, and the failed preparation states that nothing
// was submitted.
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
} from '../support/click-path';
import { protectionExitRoutes } from '../support/protection-exit';
import { sampleVerse } from '../support/verse';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { decodeFunctionData, type Hex } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, launcherAbi, splitterAbi, swapRouterAbi } from '../../lib/web3/abis';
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
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));

beforeEach(() => H.request.mockClear());
afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

function renderDialog() {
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
}

describe('ProtectionExitDialog failure states', () => {
  it('shows the empty-position copy when there is nothing left to exit', async () => {
    const chain = clickPathChain(
      CLICK.CHAIN,
      protectionExitRoutes({
        userGenesisData: {
          abi: launcherAbi,
          name: 'userGenesisData',
          result: [100n * 10n ** 18n, false, true],
        },
        balanceOf: { abi: erc20ReadAbi, name: 'balanceOf', result: 0n },
        quoteExactAmountsForLiquidity: {
          abi: swapRouterAbi,
          name: 'quoteExactAmountsForLiquidity',
          result: [0n, 0n],
        },
        previewPTToUAsset: { abi: splitterAbi, name: 'previewPTToUAsset', result: 0n },
      }),
    );
    setActiveEip1193Provider(chain.provider as never);
    const action = getCopy('en').portfolio.action;
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Open exit' }));
    fireEvent.click(await screen.findByRole('button', { name: action.exitCta }));
    await waitFor(() => expect(screen.getByText(action.exitNothingToExit)).toBeTruthy());
    expect(H.request).not.toHaveBeenCalled();
    await chain.idle();
  });

  it('skips a YT redemption leg whose preview floors both outputs to zero', async () => {
    const chain = clickPathChain(
      CLICK.CHAIN,
      protectionExitRoutes({
        previewRedeemYTUAsset: {
          abi: splitterAbi,
          name: 'previewRedeemYTUAsset',
          result: 0n,
        },
        splitInfos: {
          abi: splitterAbi,
          name: 'splitInfos',
          result: [
            CLICK.PT,
            CLICK.YT,
            CLICK.POL,
            CLICK.MEME,
            CLICK.UASSET,
            0n,
            0n,
            0n,
            0n,
            0n,
            true,
          ],
        },
      }),
    );
    setActiveEip1193Provider(chain.provider as never);
    const action = getCopy('en').portfolio.action;
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Open exit' }));
    fireEvent.click(await screen.findByRole('button', { name: action.exitCta }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const spec = H.request.mock.calls[0]?.[0] as {
      calls: Array<{ target: string; callData: Hex }>;
    };
    const splitterNames = spec.calls
      .filter((call) => call.target.toLowerCase() === CLICK.SPLITTER.toLowerCase())
      .map((call) => decodeFunctionData({ abi: splitterAbi, data: call.callData }).functionName);
    expect(splitterNames).not.toContain('redeemYT');
    expect(
      spec.calls.some((call) => call.target.toLowerCase() === CLICK.HELPER.toLowerCase()),
    ).toBe(true);
    await chain.idle();
  });

  it('distinguishes an RPC preparation failure and says nothing was submitted', async () => {
    const chain = clickPathChain(CLICK.CHAIN, []);
    setActiveEip1193Provider(chain.provider as never);
    const action = getCopy('en').portfolio.action;
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Open exit' }));
    fireEvent.click(await screen.findByRole('button', { name: action.exitCta }));
    await waitFor(() => expect(screen.getByText(action.exitPrepareFailed)).toBeTruthy(), {
      timeout: 5000,
    });
    expect(H.request).not.toHaveBeenCalled();
    await chain.idle();
  });
});
