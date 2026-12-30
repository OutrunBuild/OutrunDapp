// @vitest-environment jsdom
// Repro for b15-10: PolMintDialog.prepareMint never rejects a zero quote target. A dust
// pair (1 base-unit dust on one side) computes outDesired = 0n and stages a 0-amount mintPOLToken
// that the launcher rejects with ZeroInput (MemeverseLauncherUpgradeable.sol:695).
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

import { setActiveEip1193Provider } from '@/lib/web3/active-provider';
import { erc20ReadAbi, launcherAbi, swapRouterAbi } from '@/lib/web3/abis';
import { getCopy } from '@/components/global/copy';
import { PolMintDialog } from '@/components/verse/pol-mint-dialog';
import { mintPolTargetUsable } from '@/lib/web3/mint-pol';

const H = vi.hoisted(() => ({
  specs: [] as Array<{
    minOutput: string;
    calls: Array<{ target: string; callData: string }>;
  }>,
  verseId: '344',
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
  H.verseId = '344';
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

const E = 10n ** 18n;
const unlocked = sampleVerse({ chainId: CLICK.CHAIN, stage: 'unlocked', raiseAsset: 'UUSD' });

describe('b15-10: prepareMint must fail closed on a zero quote target', () => {
  it('does not stage a zero-amount mint when the discs only fund 0 LP', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute({ memecoin: `0x${'d1'.repeat(20)}` }),
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: swapRouterAbi, name: 'lpToken', result: CLICK.LP },
      // 1 reference LP costs 2 memecoin? amountA = uAsset (2e18), amountB = memecoin (4e18)
      { abi: swapRouterAbi, name: 'quoteExactAmountsForLiquidity', result: [2n * E, 4n * E] },
      { abi: erc20ReadAbi, name: 'allowance', result: 0n },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    const copy = getCopy('en').verseDesk;
    const common = getCopy('en').common;

    render(createElement(PolMintDialog, { locale: 'en', verse: unlocked, price: 2, uAssetUsd: 1 }));
    fireEvent.click(screen.getByRole('button', { name: copy.mintPol }));
    // Type 3 base units of memecoin: the linked uAsset side derives to 6 base units (price 2).
    // lpFromU = floor(6*1e18/2e18) = 3; lpFromMeme = floor(3*1e18/4e18) = 0 -> target 0.
    fireEvent.change(await screen.findByLabelText(`${copy.mintSupply} ${unlocked.symbol}`), {
      target: { value: '0.000000000000000003' },
    });
    const dialog = await screen.findByRole('dialog');
    await chain.idle();
    chain.reset();
    fireEvent.click(within(dialog).getByRole('button', { name: copy.mintPol }));
    await chain.idle();
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Show the staged zero mint if the dialog did not fail closed.
    const staged = H.specs[0];
    let detail = 'none';
    if (staged) {
      const launcherCall = staged.calls.find(
        (call) => call.target.toLowerCase() === CLICK.LAUNCHER.toLowerCase(),
      );
      if (launcherCall) {
        const decoded = decodeFunctionData({
          abi: launcherAbi,
          data: launcherCall.callData as Hex,
        }) as { functionName: string; args: readonly unknown[] };
        detail = `${decoded.functionName}(uAssetDesired=${decoded.args[1]}, memeDesired=${decoded.args[2]}, outDesired=${decoded.args[5]}), minOutput=${staged.minOutput}`;
      }
    }
    // Fail closed: the launcher reverts ZeroInput on zero desired inputs; no spec may be staged.
    expect(H.specs.length, `staged zero mint: ${detail}`).toBe(0);
    await waitFor(() => expect(screen.getByText(common.degrade.errorBody)).toBeTruthy());
  });
});

describe('mintPolTargetUsable', () => {
  it('accepts a positive quote/target pair and rejects a zero quote side or dust target', () => {
    expect(mintPolTargetUsable({ quotedUAsset: 2n, quotedMemecoin: 4n, outDesired: 1n })).toBe(
      true,
    );
    expect(mintPolTargetUsable({ quotedUAsset: 0n, quotedMemecoin: 4n, outDesired: 1n })).toBe(
      false,
    );
    expect(mintPolTargetUsable({ quotedUAsset: 2n, quotedMemecoin: 0n, outDesired: 1n })).toBe(
      false,
    );
    expect(mintPolTargetUsable({ quotedUAsset: 2n, quotedMemecoin: 4n, outDesired: 0n })).toBe(
      false,
    );
  });
});
