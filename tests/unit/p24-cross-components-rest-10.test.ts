// @vitest-environment jsdom
// cross-components-rest-10: ProtectionExitDialog returns silently on an out-of-range slippage
// unless the CTA disabled predicate includes slippageIssue, so the Exit button stays enabled
// and a click is a silent no-op (no error, no confirm).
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

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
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

describe('cross-components-rest-10 exit invalid slippage gate', () => {
  it('disables Exit while the slippage tolerance is out of range', async () => {
    const chain = clickPathChain(CLICK.CHAIN, protectionExitRoutes());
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
    fireEvent.click(await screen.findByRole('button', { name: action.exitSettingsTitle }));
    const slipInput = (await screen.findByLabelText(
      `${desk.slippageTolerance} %`,
    )) as HTMLInputElement;
    fireEvent.change(slipInput, { target: { value: '60' } });
    const cta = screen.getByRole('button', { name: action.exitCta }) as HTMLButtonElement;
    // The settings layer already shows the slippage FieldError; the CTA must not stay armable.
    expect(cta.disabled).toBe(true);
    // Closing the settings popover keeps the invalid-settings explanation on screen.
    slipInput.focus();
    fireEvent.keyDown(slipInput, { key: 'Escape' });
    expect(screen.getAllByText(desk.slippageTooHigh).length).toBeGreaterThanOrEqual(1);
    fireEvent.click(cta);
    await waitFor(() => expect(H.request).not.toHaveBeenCalled());
    await chain.idle();
  });
});
