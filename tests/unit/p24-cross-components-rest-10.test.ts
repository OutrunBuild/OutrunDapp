// @vitest-environment jsdom
// cross-components-rest-10: ProtectionExitDialog's split-mode guard returns silently on an
// out-of-range slippage but the CTA disabled predicate never includes slippageIssue, so the
// Exit button stays enabled and a click is a silent no-op (no error, no confirm).
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  chainConfigMock,
  silentComponentsMock,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
  verseRegistryRoute,
  clickPathChain,
} from '../support/click-path';
import { sampleVerse } from '../support/verse';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi } from '../../lib/web3/abis';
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

describe('cross-components-rest-10 split exit invalid slippage gate', () => {
  it('disables Exit while split-mode slippage is out of range', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute(),
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 0n },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    const action = getCopy('en').portfolio.action;
    const desk = getCopy('en').verseDesk;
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
    const slipInput = (await screen.findByLabelText(
      `${desk.slippageTolerance} %`,
    )) as HTMLInputElement;
    fireEvent.change(slipInput, { target: { value: '60' } });
    const cta = screen.getByRole('button', { name: action.exitCta }) as HTMLButtonElement;
    // The settings layer already shows the slippage FieldError; the CTA must not stay armable.
    expect(cta.disabled).toBe(true);
    fireEvent.click(cta);
    await waitFor(() => expect(H.request).not.toHaveBeenCalled());
  });
});
