// @vitest-environment jsdom
// Click-path budget for a faucet claim (docs/engineering/performance.md · 点击链路 RPC 预算).
// Claimability is probed over the browser RPC while the rows render; the claim itself is a
// direct call the deployment table already describes (external wallets skip the site dialog,
// embedded wallets confirm through TxConfirmDialog).
import {
  CLICK,
  accountCenterMock,
  browserReadClient,
  chainConfigMock,
  clickPathChain,
  installClickPathHooks,
  silentComponentsMock,
  snapshotAtRequest,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
} from '../support/click-path';
import { faucetFixture } from '../support/faucet';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PublicClient } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi } from '../../lib/web3/abis';
import { FaucetClaims } from '../../components/faucet/faucet-claims';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  // The browser read client over the case's own fake chain, handed out by the module mock.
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
// The panel's footer swap entry is another write entry's host; it renders nothing here.
vi.mock('../../components/faucet/faucet-swap-dialog', () => ({ FaucetSwapDialog: () => null }));
vi.mock('@/lib/web3/chains', () =>
  chainConfigMock({
    Faucet: `0x${'b1'.repeat(20)}`,
    MockUSDC: `0x${'b2'.repeat(20)}`,
    MockSUSDS: `0x${'b3'.repeat(20)}`,
    MockAUSDC: `0x${'b4'.repeat(20)}`,
  }),
);
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => H.browserClient,
  browserReadChainIds: () => [CLICK.CHAIN],
}));

const FAUCET = faucetFixture({ chainId: CLICK.CHAIN, chainName: 'Arbitrum Sepolia' });

installClickPathHooks(H, {
  after: () => {
    H.onRequest = null;
    H.browserClient = null;
  },
});

describe('FaucetClaims: click → confirm.request', () => {
  it("a claim waits on the probe alone; the receipt echo's decimals read rides unawaited", async () => {
    // The cooldown probe's storage slots answer the unset word; the only contract read is the
    // receipt echo's decimals.
    const chain = clickPathChain(CLICK.CHAIN, [
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    ]);
    H.browserClient = browserReadClient(chain);
    setActiveEip1193Provider(chain.provider as never);
    const snap = snapshotAtRequest(chain);
    H.onRequest = snap.onRequest;
    render(createElement(FaucetClaims, { locale: 'en', faucet: FAUCET }));
    // Never claimed: every row is Ready once the cooldown probe has landed.
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3));
    await chain.idle();

    chain.reset();
    fireEvent.click(screen.getAllByRole('button', { name: 'Claim' })[0] as HTMLButtonElement);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // Nothing is awaited after the probe: the claim's calldata is a direct call the deployment
    // table describes, so the send has no read round. The ledger's second entry is the receipt
    // echo's decimals read — fired over the browser RPC beside the request and never awaited, so
    // it holds up no popup. It lands in the click window only because it is issued a few lines
    // above confirm.request, on purpose: the echo has to be in before the receipt is.
    expect(snap.seen[0]).toEqual({ probes: 1, rounds: 2, calls: ['eth_chainId', 'call:decimals'] });
  });
});
