// @vitest-environment jsdom
// Click-path budget for the stage advance (docs/engineering/performance.md · 点击链路 RPC 预算).
// The advance signs a call the deployment table already describes, so the click owes the chain
// nothing but the alignment's probe.
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  chainConfigMock,
  clickPathChain,
  silentComponentsMock,
  snapshotAtRequest,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import type { Locale } from '@/lib/data/site-data';
import { EndGenesisButton } from '../../components/verse/end-genesis-button';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));

/** The button past its deadline on a connected real account: anyone may advance the stage. */
async function renderArmed(): Promise<HTMLButtonElement> {
  render(
    createElement(EndGenesisButton, {
      locale: 'en' as Locale,
      verseIdParam: '361',
      fastGenesis: false,
      thresholdMet: false,
      threshold: 20_000,
      endsAt: new Date(Date.now() - 60_000).toISOString(),
      initialNow: Date.now(),
      viewChain: CLICK.CHAIN,
    }),
  );
  return waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('.advance-countdown');
    if (button == null || button.disabled) throw new Error('advance CTA not armed');
    return button;
  });
}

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

describe('EndGenesisButton: click → confirm.request', () => {
  it('costs one probe and no read round', async () => {
    // No routes: any read besides the probe would be refused by the chain and fail the click.
    const chain = clickPathChain(CLICK.CHAIN, []);
    setActiveEip1193Provider(chain.provider as never);
    const snap = snapshotAtRequest(chain);
    H.onRequest = snap.onRequest;
    const button = await renderArmed();
    await chain.idle();

    chain.reset();
    fireEvent.click(button);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    expect(snap.seen[0]).toEqual({ probes: 1, rounds: 1, calls: ['eth_chainId'] });
  });
});
