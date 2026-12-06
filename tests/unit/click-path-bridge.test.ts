// @vitest-environment jsdom
// Click-path budget for the cross-chain send (docs/engineering/performance.md · 点击链路 RPC 预算).
// While the dialog is open the fee preview reads the chosen source chain over the browser RPC —
// the token's decimals, then the LayerZero quote — and hands the decimals on to the click, so
// the click's own reads are only what the send needs from the wallet's chain.
import {
  CLICK,
  accountCenterMock,
  browserReadClient,
  clickPathChain,
  silentComponentsMock,
  snapshotAtRequest,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
  walletOnOtherChain,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PublicClient } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, uAssetOftAbi } from '../../lib/web3/abis';
import type { Locale } from '@/lib/data/site-data';
import { getCopy } from '../../components/global/copy';
import { BridgeDialog } from '../../components/portfolio/portfolio-dialogs';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  /** Runs when the click's alignment moves the wallet: the off-chain case flips its provider. */
  onSwitchChain: null as null | (() => void),
  // The browser read client over the case's own fake chain, handed out by the module mock.
  browserClient: null as PublicClient | null,
}));

// Real timers carry the dialog's debounced fee preview and the background build, so a case
// settles for a second or two — more than vitest's default leaves on a slow runner.
vi.setConfig({ testTimeout: 12_000 });

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    ...accountCenterMock().useAccountCenter(),
    switchChainAction: async () => {
      H.onSwitchChain?.();
      return true;
    },
  }),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CLICK.CHAIN, setPageChain: () => undefined }),
}));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
// The transfer journal is not on the click path: the click only hands the spec to the
// confirmation.
vi.mock('@/components/global/cross-chain-transfers', () => ({
  useRecordBridgeTransfer: () => undefined,
  openTransferWindow: vi.fn(),
}));
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => H.browserClient,
  browserReadChainIds: () => [CLICK.CHAIN, 84532, 11155111],
}));

const COPY = getCopy('en').portfolio.assets;
const TRIGGER = 'Send cross-chain';
const E18 = 10n ** 18n;
const CHAINS = [
  { chainId: CLICK.CHAIN, name: 'Arbitrum Sepolia' },
  { chainId: 84532, name: 'Base Sepolia' },
  { chainId: 11155111, name: 'Ethereum Sepolia' },
];
const BALANCES = [{ chainId: CLICK.CHAIN, name: 'Arbitrum Sepolia', amount: 5 }];

/** The reads the open-time balance legs, the fee preview and the click issue, served from one
 *  selector table: token decimals, wallet balances and the LayerZero send quote. */
function bridgeChain() {
  const chain = clickPathChain(CLICK.CHAIN, [
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: erc20ReadAbi, name: 'balanceOf', result: 5n * E18 },
    { abi: uAssetOftAbi, name: 'quoteSend', result: [10n ** 15n, 0n] },
  ]);
  H.browserClient = browserReadClient(chain);
  const snap = snapshotAtRequest(chain);
  H.onRequest = snap.onRequest;
  return { chain, snap };
}

/** Open the dialog, type the amount and wait for the fee preview to arm the send button. */
async function openArmed(amount: string): Promise<HTMLButtonElement> {
  render(
    createElement(BridgeDialog, {
      locale: 'en' as Locale,
      triggerLabel: TRIGGER,
      assetSymbol: 'UETH',
      kind: 'uasset',
      chains: CHAINS,
      balancesByChain: BALANCES,
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: TRIGGER }));
  await screen.findByText(COPY.bridgeTitle);
  fireEvent.change(screen.getByLabelText(`${COPY.amount} (UETH)`), { target: { value: amount } });
  return waitFor(
    () => {
      const send = screen.getByRole<HTMLButtonElement>('button', { name: COPY.bridgeSend });
      if (send.disabled) throw new Error('send CTA not armed');
      return send;
    },
    { timeout: 4_000 },
  );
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
  H.onSwitchChain = null;
  H.browserClient = null;
});

describe('Bridge: click → confirm.request', () => {
  it('a prewarmed draft costs one probe and no read round', async () => {
    const { chain, snap } = bridgeChain();
    setActiveEip1193Provider(chain.provider as never);
    const send = await openArmed('1');

    // The background build of this draft re-quotes on the wallet's chain — the second quoteSend,
    // after the preview's own — and once it has landed the click reuses the product. The ledger
    // must then stay still for a debounce window: the preview and the build's own timer can fire
    // late under load.
    await waitFor(() => expect(chain.count('call:quoteSend')).toBeGreaterThanOrEqual(2), {
      timeout: 4_000,
    });
    await chain.quiet(600);
    chain.reset();
    fireEvent.click(send);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    // probe only: the product was built and checked against this draft while the dialog was
    // open, so the click resolves it behind the alignment's hand-off and reads nothing.
    expect(snap.seen[0]).toEqual({ probes: 1, rounds: 1, calls: ['eth_chainId'] });
  });

  it('a cold build after the alignment costs one probe and the quote round', async () => {
    const { chain, snap } = bridgeChain();
    // The wallet sits on the destination chain until the click's alignment moves it.
    const wallet = walletOnOtherChain(chain, 84532);
    H.onSwitchChain = wallet.align;
    setActiveEip1193Provider(wallet.provider as never);
    const send = await openArmed('2');

    await chain.quiet(600);
    chain.reset();
    fireEvent.click(send);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    // probe · quoteSend: the decimals came from the fee preview's read of the same token on the
    // same chain, so the only read the send adds is the LayerZero fee it signs into msg.value.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 2,
      calls: ['eth_chainId', 'call:quoteSend'],
    });
  });
});
