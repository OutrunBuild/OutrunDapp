// @vitest-environment jsdom
// Bridge CTA readiness: the portfolio is all-chain, so any selected From chain is a valid
// send target; readiness is the session alone and submission-time alignment moves the
// wallet onto that chain. The fee preview reads the chosen source chain through the
// credential-free browser RPC, independent of where the wallet currently sits.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { decodeFunctionData, encodeFunctionResult, type Abi, type Hex } from 'viem';

import type { Locale } from '@/lib/data/site-data';
import { erc20ReadAbi, uAssetOftAbi } from '../../lib/web3/abis';
import { oftExecutorReceiveOptions } from '../../lib/web3/session-actions';
import { getCopy } from '../../components/global/copy';
import { BridgeDialog, bridgeExecutionReady } from '../../components/portfolio/portfolio-dialogs';
import { oftContractKey } from '../../lib/web3/lz-retry';
import { getClientChainConfig } from '../../lib/web3/chains';
import { RECEIPT_LOGS, SRC_TX_HASH } from '../support/bridge-transfer-fixture';

// Controlled samples shared by the mock factories below (vi.hoisted stays ahead of the
// import hoisting): `undeployedIds` simulates the registry/twin-map change that strips a
// deployed target's contracts shape, and
// `providerRequest` stands in for the wallet provider so the quote flow answers without a
// chain. The pure-function suites below are indifferent to this state.
const bridgeState = vi.hoisted(() => ({
  account: {
    source: 'harness' as string,
    connected: false,
    address: null as string | null,
  },
  pageChainId: 421614 as number | null,
  tx: {
    context: { txHash: null, review: null },
    display: 'idle' as string,
    walletKind: 'external' as string,
    reviewing: false,
    active: false,
    running: false,
    executeDirect: vi.fn(),
    executeSession: vi.fn(),
    reset: vi.fn(),
  },
  undeployedIds: new Set<number>(),
  ensureCalls: [] as number[],
  // When set, the chain alignment waits on it: models a slow wallet round trip on the click.
  ensureGate: null as Promise<void> | null,
  browserRead: vi.fn(),
  quoteChainId: null as number | null,
  providerRequest: vi.fn(),
  // The sendParam of the last quoteSend that reached the wallet provider (decoded), so the
  // component suites can lock the executor-options wiring
  quoteArgs: null as unknown as [Record<string, unknown>, boolean] | null,
  provider: null as unknown as {
    request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  } | null,
}));

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async (chainId: number) => {
    bridgeState.ensureCalls.push(chainId);
    if (bridgeState.ensureGate) await bridgeState.ensureGate;
    return true;
  },
}));
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    ...bridgeState.account,
    connectAction: () => undefined,
    switchChainAction: async () => false,
  }),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({
    pageChainId: bridgeState.pageChainId,
    setPageChain: vi.fn(),
  }),
}));
vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => bridgeState.tx,
  useClearOnConfirmed: () => undefined,
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => bridgeState.provider,
  useActiveEip1193Provider: () => bridgeState.provider,
  isWeb3Configured: () => true,
}));
// The balance hook and the bridge fee preview both read through the browser RPC table
// (source:'real'). The stub answers decimals/quoteSend locally so the suite never touches
// the public network, while counting preview reads separately from wallet-provider reads.
// The store is mocked: this suite pins WHAT BridgeDialog hands over, not how it is stored.
const handedOff = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('@/components/global/cross-chain-transfers', () => ({
  useRecordBridgeTransfer: (draft: Record<string, unknown> | null) => {
    if (draft) handedOff.push(draft);
  },
  openTransferWindow: vi.fn(),
}));

vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: (chainId: number) => ({
    readContract: (args: Record<string, unknown>) =>
      bridgeState.browserRead({ ...args, __chainId: chainId }),
  }),
}));
// Partial chains mock: only `getClientChainConfig` is replaceable — `executionChainId`
// and every other export stay the real implementation, so the twin mapping under test is
// production truth. The undeployed simulation keeps `status: 'ok'` and strips only the
// contracts shape — exactly the predicates the dst guards read.
vi.mock('@/lib/web3/chains', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/chains')>();
  return {
    ...actual,
    getClientChainConfig: (chainId: number) => {
      const real = actual.getClientChainConfig(chainId);
      if (bridgeState.undeployedIds.has(chainId) && real.status === 'ok') {
        return { status: 'ok', config: { ...real.config, contracts: { status: 'undeployed' } } };
      }
      return real;
    },
  };
});

const READY = {
  source: 'real',
  connected: true,
  address: '0xabc',
} as const;

describe('bridgeExecutionReady', () => {
  it('unlocks for any selected From chain once the session is real', () => {
    expect(bridgeExecutionReady({ ...READY })).toBe(true);
  });

  it('requires a real connected session', () => {
    expect(bridgeExecutionReady({ ...READY, source: 'harness' })).toBe(false);
    expect(bridgeExecutionReady({ ...READY, connected: false })).toBe(false);
    expect(bridgeExecutionReady({ ...READY, address: null })).toBe(false);
    expect(bridgeExecutionReady({ ...READY, address: undefined })).toBe(false);
  });
});

describe('BridgeDialog close reset', () => {
  it('clears the typed amount when the dialog is closed and reopened', async () => {
    await openDialog();
    const input = screen.getByLabelText(`${COPY.amount} (UETH)`) as HTMLInputElement;
    expect(input.value).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByText(COPY.bridgeTitle)).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Send cross-chain' }));
    await screen.findByText(COPY.bridgeTitle);
    expect((screen.getByLabelText(`${COPY.amount} (UETH)`) as HTMLInputElement).value).toBe('');
  });
});

describe('BridgeDialog From-chain independence', () => {
  it('sends on the selected From chain even when the page chain is another chain', async () => {
    // The regression: a Base header must not lock a From pick of Arbitrum Sepolia.
    bridgeState.pageChainId = 84532;
    await openDialog();
    const arbitrum = screen.getByRole('button', {
      name: `${COPY.bridgeFrom} Arbitrum Sepolia`,
    });
    expect(arbitrum.getAttribute('data-selected')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: COPY.bridgeSend }));

    await waitFor(() => expect(bridgeState.tx.executeSession).toHaveBeenCalledTimes(1));
    expect(bridgeState.ensureCalls).toEqual([421614]);
    const spec = bridgeState.tx.executeSession.mock.calls[0][0] as {
      expectedChainId: number;
      writeScope: { kind: string; chainId: number };
      review: { chainId: number };
    };
    expect(spec.expectedChainId).toBe(421614);
    expect(spec.writeScope).toEqual({ kind: 'portfolio', chainId: 421614 });
    expect(spec.review.chainId).toBe(421614);
  });
});

// ---------------------------------------------------------------------------
// Component-level dst-leg guards: the fee-quote effect and the click assembly
// both fail closed on an unquotable target chain. The predicates are black-box
// unreachable with today's registry (every twin target is deployed), so these
// suites simulate the bridge trigger shapes through the partial chains
// mock instead of waiting for a registry change to make them reachable.
// ---------------------------------------------------------------------------

const COPY = getCopy('en').portfolio.assets;

/** Preview quoteSend reads (the balance prefilter shares the same browser client). */
function quoteReads(): number {
  return bridgeState.browserRead.mock.calls.filter(
    ([args]) => (args as { functionName: string }).functionName === 'quoteSend',
  ).length;
}

const CHAINS = [
  { chainId: 421614, name: 'Arbitrum Sepolia' },
  { chainId: 84532, name: 'Base Sepolia' },
  { chainId: 11155111, name: 'Ethereum Sepolia' },
];
const FROM_BALANCES = [{ chainId: 421614, name: 'Arbitrum Sepolia', amount: 5 }];

const DECIMALS_FRAGMENT = erc20ReadAbi.filter(
  (item) => 'name' in item && item.name === 'decimals',
) as unknown as Abi;
const QUOTE_FRAGMENT = uAssetOftAbi.filter(
  (item) => 'name' in item && item.name === 'quoteSend',
) as unknown as Abi;
const QUOTE_FEE_LD = 1_000_000_000_000_000n;

beforeEach(() => {
  bridgeState.account.source = 'real';
  bridgeState.account.connected = true;
  bridgeState.account.address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
  bridgeState.pageChainId = 421614;
  bridgeState.tx.display = 'idle';
  bridgeState.tx.active = false;
  bridgeState.tx.running = false;
  bridgeState.undeployedIds.clear();
  bridgeState.providerRequest.mockClear();
  bridgeState.providerRequest.mockImplementation(
    async (args: { method: string; params?: unknown[] }) => {
      if (args.method !== 'eth_call') throw new Error(`unexpected wallet RPC: ${args.method}`);
      const data = (args.params as [{ data: Hex }])[0]?.data ?? '0x';
      // Every calldata is positively identified against a known ABI fragment; an unknown
      // selector fails loud (matching the method-level guard above) instead of silently
      // feeding the caller a quoteSend-shaped answer.
      try {
        decodeFunctionData({ abi: DECIMALS_FRAGMENT, data });
        return encodeFunctionResult({
          abi: DECIMALS_FRAGMENT,
          functionName: 'decimals',
          result: 18,
        });
      } catch {
        try {
          const decoded = decodeFunctionData({ abi: QUOTE_FRAGMENT, data }) as unknown as {
            args: [Record<string, unknown>, boolean];
          };
          bridgeState.quoteArgs = decoded.args;
          return encodeFunctionResult({
            abi: QUOTE_FRAGMENT,
            functionName: 'quoteSend',
            result: [QUOTE_FEE_LD, 0n],
          });
        } catch {
          throw new Error(`unexpected wallet RPC calldata: ${data.slice(0, 10)}`);
        }
      }
    },
  );
  bridgeState.tx.executeSession.mockClear();
  bridgeState.quoteArgs = null;
  bridgeState.ensureCalls.length = 0;
  bridgeState.ensureGate = null;
  bridgeState.provider = { request: bridgeState.providerRequest };
  bridgeState.browserRead.mockClear();
  bridgeState.browserRead.mockImplementation(
    async (args: { functionName: string; args?: unknown[]; __chainId?: number }) => {
      if (args.functionName === 'decimals') return 18;
      if (args.functionName === 'quoteSend') {
        bridgeState.quoteArgs = args.args as [Record<string, unknown>, boolean];
        bridgeState.quoteChainId = args.__chainId ?? null;
        return { nativeFee: QUOTE_FEE_LD, lzTokenFee: 0n };
      }
      // The balance prefilter's balanceOf reads are not this suite's subject; an empty
      // result simply contributes no cross-chain leg.
      throw new Error(`unexpected browser read: ${args.functionName}`);
    },
  );
  bridgeState.quoteChainId = null;
});

afterEach(() => {
  cleanup();
});

function openDialog({ settleQuote = true }: { settleQuote?: boolean } = {}) {
  const view = render(
    createElement(BridgeDialog, {
      locale: 'en' as Locale,
      triggerLabel: 'Send cross-chain',
      assetSymbol: 'UETH',
      kind: 'uasset',
      chains: CHAINS,
      balancesByChain: FROM_BALANCES,
    }),
  );
  return (async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send cross-chain' }));
    await screen.findByText(COPY.bridgeTitle);
    fireEvent.change(screen.getByLabelText(`${COPY.amount} (UETH)`), { target: { value: '1' } });
    if (settleQuote) {
      await waitFor(
        () => {
          const send = screen.getByRole('button', {
            name: COPY.bridgeSend,
          }) as HTMLButtonElement;
          expect(send.disabled).toBe(false);
        },
        { timeout: 4000 },
      );
    }
    return view;
  })();
}

const addressOf = (key: string, chainId = 421614) =>
  (
    getClientChainConfig(chainId) as {
      config: { contracts: { addresses: Record<string, string> } };
    }
  ).config.contracts.addresses[key]!;
const lastQuoteAddress = () =>
  bridgeState.browserRead.mock.calls
    .map(([args]) => args as { address: string; functionName: string })
    .filter((args) => args.functionName === 'quoteSend')
    .at(-1)!
    .address.toLowerCase();

async function sendOneRow(options: {
  kind: 'uasset' | 'credit';
  assetSymbol: string;
  chains: Array<{ chainId: number; name: string }>;
  balancesByChain: Array<{ chainId: number; name: string; amount: number }>;
}): Promise<string> {
  render(
    createElement(BridgeDialog, {
      locale: 'en' as Locale,
      triggerLabel: 'Send cross-chain',
      assetSymbol: options.assetSymbol,
      kind: options.kind,
      chains: options.chains,
      balancesByChain: options.balancesByChain,
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send cross-chain' }));
  await screen.findByText(COPY.bridgeTitle);
  fireEvent.change(screen.getByLabelText(`${COPY.amount} (${options.assetSymbol})`), {
    target: { value: '1' },
  });
  await waitFor(() => expect(bridgeState.quoteArgs).toBeTruthy(), { timeout: 4000 });
  await waitFor(
    () => {
      const send = screen.getByRole('button', { name: COPY.bridgeSend }) as HTMLButtonElement;
      expect(send.disabled).toBe(false);
    },
    { timeout: 4000 },
  );
  return lastQuoteAddress();
}

describe('oftContractKey', () => {
  it('resolves the contract family from the row kind', () => {
    expect(oftContractKey('uasset', 'UETH')).toBe('UAsset.UETH');
    expect(oftContractKey('credit', 'UETH')).toBe('GenesisCredit.UETH');
  });
});

describe('BridgeDialog contract resolution', () => {
  it('quotes and sends a credit row on the GenesisCredit contract', async () => {
    const expected = addressOf('GenesisCredit.UUSD', 11155111).toLowerCase();
    expect(expected).not.toBe(addressOf('UAsset.UUSD', 11155111).toLowerCase());
    const chain = { chainId: 11155111, name: 'Ethereum Sepolia' };
    expect(
      await sendOneRow({
        kind: 'credit',
        assetSymbol: 'UUSD',
        chains: [chain, { chainId: 84532, name: 'Base Sepolia' }],
        balancesByChain: [{ ...chain, amount: 5 }],
      }),
    ).toBe(expected);
    fireEvent.click(screen.getByRole('button', { name: COPY.bridgeSend }));
    await waitFor(() => expect(bridgeState.tx.executeSession).toHaveBeenCalledTimes(1));
    const spec = bridgeState.tx.executeSession.mock.calls[0][0] as {
      review: { targetContract: string };
    };
    expect(spec.review.targetContract.toLowerCase()).toBe(expected);
  });

  it('keeps quoting and sending a uasset row on the uAsset contract', async () => {
    const expected = addressOf('UAsset.UETH').toLowerCase();
    expect(
      await sendOneRow({
        kind: 'uasset',
        assetSymbol: 'UETH',
        chains: CHAINS,
        balancesByChain: FROM_BALANCES,
      }),
    ).toBe(expected);
    fireEvent.click(screen.getByRole('button', { name: COPY.bridgeSend }));
    await waitFor(() => expect(bridgeState.tx.executeSession).toHaveBeenCalledTimes(1));
    const spec = bridgeState.tx.executeSession.mock.calls[0][0] as {
      review: { targetContract: string };
    };
    expect(spec.review.targetContract.toLowerCase()).toBe(expected);
  });
});

describe('BridgeDialog records the transfer and hands off on confirmation', () => {
  const confirmWith = async (txHash: string | null, receiptLogs: readonly unknown[] | null) => {
    fireEvent.click(screen.getByRole('button', { name: COPY.bridgeSend }));
    await waitFor(() => expect(bridgeState.tx.executeSession).toHaveBeenCalledTimes(1));
    bridgeState.tx.display = 'confirmed';
    bridgeState.tx.context = {
      txHash,
      chainId: 421614,
      receiptLogs,
    } as unknown as typeof bridgeState.tx.context;
    // 关掉再打开：一次真实的界面状态切换让成功门读到改过的 tx 状态。
    // （确认后确认框自己关掉；成功弹窗要等真正到账才出，所以此刻页面上没有弹窗。）
    fireEvent.click(screen.getByRole('button', { name: getCopy('en').common.close }));
    await waitFor(() => expect(screen.queryByText(COPY.bridgeTitle)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Send cross-chain' }));
    await screen.findByText(COPY.bridgeTitle);
    await new Promise((resolve) => setTimeout(resolve, 50));
  };

  it('hands the receipt to the transfer journal with the send shape', async () => {
    handedOff.length = 0;
    await openDialog();
    await confirmWith(SRC_TX_HASH, RECEIPT_LOGS);
    await waitFor(() => expect(handedOff.length).toBeGreaterThan(0));
    expect(handedOff.at(-1)).toMatchObject({
      srcTxHash: SRC_TX_HASH,
      account: bridgeState.account.address,
      srcChainId: 421614,
      dstChainId: 84532,
      dstEid: 40245,
      token: addressOf('UAsset.UETH'),
      symbol: 'UETH',
      tokenKind: 'uasset',
      typedAmountLD: 10n ** 18n,
      decimals: 18,
    });
    expect((handedOff.at(-1) as { receiptLogs: unknown }).receiptLogs).toEqual(RECEIPT_LOGS);
  });
  it('no longer renders the "Bridge Sent" success face', async () => {
    handedOff.length = 0;
    await openDialog();
    await confirmWith(SRC_TX_HASH, RECEIPT_LOGS);
    expect(screen.queryByText('Bridge Sent')).toBeNull();
    expect(screen.queryByRole('link', { name: /0x1234/ })).toBeNull();
  });
  it('records nothing when the receipt carries no hash', async () => {
    handedOff.length = 0;
    await openDialog();
    await confirmWith(null, null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(handedOff).toHaveLength(0);
  });
});

describe('BridgeDialog quote feedback', () => {
  it('shows the fee recalculation and blocks Send until the new quote lands', async () => {
    await openDialog({ settleQuote: false });
    const pending = (await screen.findByRole('button', {
      name: COPY.bridgeFeePending,
    })) as HTMLButtonElement;
    expect(pending.disabled).toBe(true);
    expect(document.querySelector('.create-fee__pending')!.textContent).toContain(
      COPY.bridgeFeePending,
    );
    await waitFor(() => expect(document.querySelector('.create-fee__pending')).toBeNull(), {
      timeout: 4000,
    });
    const send = screen.getByRole('button', { name: COPY.bridgeSend }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    expect(screen.getByText(COPY.bridgeFee)).toBeTruthy();
  });
  it('re-enters the pending state when the destination chain changes', async () => {
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: `${COPY.bridgeTo} Ethereum Sepolia` }));
    const pending = (await screen.findByRole('button', {
      name: COPY.bridgeFeePending,
    })) as HTMLButtonElement;
    expect(pending.disabled).toBe(true);
    await waitFor(() => expect(document.querySelector('.create-fee__pending')).toBeNull(), {
      timeout: 4000,
    });
    expect(
      (screen.getByRole('button', { name: COPY.bridgeSend }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});

describe('BridgeDialog dst-leg guards (component level)', () => {
  it('fee-quote effect: a landed quote hides when the target loses deployment, with zero extra wallet RPC', async () => {
    await openDialog();
    // The default target (84532) stays deployed: the debounced quote flow answers through the
    // stubbed browser client (decimals + quoteSend) and the fee row renders.
    await waitFor(() => expect(screen.getByText(COPY.bridgeFee)).toBeTruthy(), { timeout: 4000 });
    // The quote must ride the executor receive options — the deployed OFTs carry no enforced
    // options and the ULN reverts on empty options, so a '0x' extraOptions regression reverts
    // on-chain exactly like the missing-fee bug this suite exists for.
    expect(bridgeState.quoteArgs).toBeTruthy();
    expect(bridgeState.quoteArgs![0].extraOptions).toBe(oftExecutorReceiveOptions());
    // The preview must read the selected From chain, not the stored page chain.
    expect(bridgeState.quoteChainId).toBe(421614);
    const callsAfterQuote = quoteReads();
    expect(callsAfterQuote).toBeGreaterThan(0);
    // 11155111 loses its contracts shape: the dst guard must hide the row and spend
    // no further quote read. A weakened guard (contracts predicate dropped — compiles, since
    // layerZeroEid is a top-level field) would re-quote here and go red on both asserts.
    bridgeState.undeployedIds.add(11155111);
    fireEvent.click(screen.getByRole('button', { name: `${COPY.bridgeTo} Ethereum Sepolia` }));
    await waitFor(() => expect(screen.queryByText(COPY.bridgeFee)).toBeNull(), { timeout: 4000 });
    expect(quoteReads()).toBe(callsAfterQuote);
  });

  it('click dst guard: an undeployed target degrades to the alert row instead of assembling the send', async () => {
    bridgeState.undeployedIds.add(84532);
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: COPY.bridgeSend }));
    // Submission-time alignment is awaited before the guards run — the alert lands a tick
    // after the click.
    await screen.findByRole('alert');
    expect(bridgeState.tx.executeSession).not.toHaveBeenCalled();
    expect(bridgeState.providerRequest).not.toHaveBeenCalled();
  });
});

// Src-leg mirrors: the same bridge trigger shape on the selected From chain (the bridge's
// source). The fee-quote effect drops any standing row and the click degrades to the alert
// row — the same fail-closed discipline the dst-leg suites above lock in.
describe('BridgeDialog src-leg guards (component level)', () => {
  it('fee-quote effect: a source-shape loss drops the standing quote with zero extra quote read', async () => {
    await openDialog();
    await waitFor(() => expect(screen.getByText(COPY.bridgeFee)).toBeTruthy(), { timeout: 4000 });
    const callsAfterQuote = quoteReads();
    // The selected From chain (421614) loses its contracts shape: the src guard must drop
    // the standing row on the next re-quote pass and spend no further quote read.
    bridgeState.undeployedIds.add(421614);
    fireEvent.change(screen.getByLabelText(`${COPY.amount} (UETH)`), { target: { value: '2' } });
    await waitFor(() => expect(screen.queryByText(COPY.bridgeFee)).toBeNull(), { timeout: 4000 });
    expect(quoteReads()).toBe(callsAfterQuote);
  });

  it('click src guard: an unquotable source degrades to the alert row instead of assembling the send', async () => {
    bridgeState.undeployedIds.add(421614);
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: COPY.bridgeSend }));
    // Submission-time alignment is awaited before the guards run — the alert lands a tick
    // after the click.
    await screen.findByRole('alert');
    expect(bridgeState.tx.executeSession).not.toHaveBeenCalled();
    expect(bridgeState.providerRequest).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The stretch between the click and the review card. It is chain round trips (alignment,
// the send quote, gas) — seconds on a slow link — and must not be invisible: the button says
// it is working from the instant it is clicked, and it skips the one read the fee preview had
// already made for the same token.
// ---------------------------------------------------------------------------
describe('BridgeDialog click path', () => {
  const sendButton = () => screen.getByRole('button', { name: COPY.bridgeSend });

  it('is busy and locked from the click, before the chain alignment has answered', async () => {
    let release!: () => void;
    bridgeState.ensureGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openDialog();
    const send = sendButton();
    fireEvent.click(send);
    // The click's own reads are in flight: the button says so in place, takes no second
    // click, and does not look like a form that cannot be used.
    expect(send.getAttribute('aria-busy')).toBe('true');
    expect(send.textContent).toContain(getCopy('en').common.preparing);
    expect((send as HTMLButtonElement).disabled).toBe(false);
    // The click first resolves this draft's prewarmed product (a cold one is built here) and
    // only then aligns: the second click lands inside that window and must not start a
    // second alignment.
    await waitFor(() => expect(bridgeState.ensureCalls).toHaveLength(1));
    fireEvent.click(send);
    // Let a regression-scheduled second handler run on its own tick before asserting the guard
    // held: the busy skin is synchronous, and the gate keeps the first alignment unanswered.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bridgeState.ensureCalls).toHaveLength(1);
    release();
    await waitFor(() => expect(bridgeState.tx.executeSession).toHaveBeenCalledTimes(1));
    // Settle once more so any delayed second submission would surface before the exact counts.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bridgeState.ensureCalls).toHaveLength(1);
    expect(bridgeState.tx.executeSession).toHaveBeenCalledTimes(1);
  });

  it('reuses the decimals the fee preview just read instead of asking the wallet again', async () => {
    await openDialog();
    const decimalsReads = () =>
      bridgeState.providerRequest.mock.calls.filter(([args]) => {
        try {
          decodeFunctionData({
            abi: DECIMALS_FRAGMENT,
            data: (args.params as [{ data: Hex }])[0]!.data,
          });
          return true;
        } catch {
          return false;
        }
      }).length;
    const before = decimalsReads();
    fireEvent.click(sendButton());
    await waitFor(() => expect(bridgeState.tx.executeSession).toHaveBeenCalledTimes(1));
    expect(decimalsReads()).toBe(before);
  });
});

describe('bridge receive gas budget', () => {
  it('asks for the deployed stack’s 500k, not the 115k that starved an Ethereum Sepolia receive', () => {
    // 115k reached the destination as a 155,825 executor budget while that path needs ~170k; the
    // token's storage write ran out of gas and the verified message stayed at the endpoint.
    expect(oftExecutorReceiveOptions()).toBe('0x0003010011010000000000000000000000000007a120');
  });
});
