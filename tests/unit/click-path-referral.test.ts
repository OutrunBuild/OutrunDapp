// @vitest-environment jsdom
// Click-path budget for ReferralAccountPanel (setReferrerDiscountBps and claimRebate).
import {
  CLICK,
  accountCenterMock,
  browserReadClient,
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
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { zeroAddress, type PublicClient } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { referralRegistryAbi } from '../../lib/web3/abis';
import { ReferralAccountPanel } from '../../components/referral/referral-account-panel';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  browserClient: null as PublicClient | null,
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
vi.mock('@/lib/web3/chains', () =>
  chainConfigMock({
    MemeverseReferralRegistry: `0x${'a1'.repeat(20)}`,
    'UAsset.UUSD': `0x${'a2'.repeat(20)}`,
  }),
);
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => H.browserClient,
  browserReadChainIds: () => [CLICK.CHAIN],
}));

function referralChain() {
  const chain = clickPathChain(CLICK.CHAIN, [
    { abi: referralRegistryAbi, name: 'referrerTier', result: 2 },
    { abi: referralRegistryAbi, name: 'referralSettings', result: 250 },
    { abi: referralRegistryAbi, name: 'epochStart', result: 0n },
    { abi: referralRegistryAbi, name: 'pendingRebate', result: 12n * 10n ** 18n },
    { abi: referralRegistryAbi, name: 'bindingOf', result: [zeroAddress, 0n, 0n] },
    { abi: referralRegistryAbi, name: 'discountExpiresAt', result: 0n },
  ]);
  H.browserClient = browserReadClient(chain);
  setActiveEip1193Provider(chain.provider as never);
  const snap = snapshotAtRequest(chain);
  H.onRequest = snap.onRequest;
  return { chain, snap };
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
  H.browserClient = null;
});

describe('ReferralAccountPanel / ReferralAccountLive: click → confirm.request', () => {
  it('save split and claim rebate each issue a single chain-alignment probe with zero extra RPC reads', async () => {
    const { chain, snap } = referralChain();
    render(createElement(ReferralAccountPanel, { locale: 'en' }));
    await waitFor(() => expect(screen.getByText('T2')).toBeTruthy());
    await chain.idle();

    chain.reset();
    fireEvent.click(screen.getByRole('button', { name: '5%' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Split' }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    expect(snap.seen[0]).toEqual({ probes: 1, rounds: 1, calls: ['eth_chainId'] });

    chain.reset();
    fireEvent.click(screen.getByRole('button', { name: 'Claim' }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(2));
    expect(snap.seen[1]).toEqual({ probes: 1, rounds: 1, calls: ['eth_chainId'] });
  });
});
