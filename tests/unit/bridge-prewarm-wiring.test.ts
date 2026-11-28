// @vitest-environment jsdom
// Layer 2 wiring for the bridge send: the click resolves the product prewarmed for this
// draft and hands it to the shared confirmation unchanged — it never re-reads or re-quotes.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import { getCopy } from '../../components/global/copy';
import { BridgeDialog } from '../../components/portfolio/portfolio-dialogs';

const H = vi.hoisted(() => ({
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
  ensureCalls: [] as number[],
  browserRead: vi.fn(),
  providerRequest: vi.fn(),
  provider: null as null | {
    request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  },
  resolve: vi.fn(),
  prewarmOptions: null as null | {
    enabled: boolean;
    draftKey: string;
    account: string | null;
    maxAgeMs?: number;
    chainId: number | null;
  },
}));

// The product the prewarm already built: a sentinel spec, so handing it over can be proven by
// identity (a click-time rebuild would be a different object).
const PREPARED = {
  spec: {
    quoteId: 'bridge-prewarmed',
    expectedChainId: 421614,
    review: { chainId: 421614, account: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' },
  } as never,
  sent: {
    oft: '0x00000000000000000000000000000000000000aa',
    amountLD: 1_000_000_000_000_000_000n,
    decimals: 18,
    srcChainId: 421614,
    dstChainId: 84532,
    dstEid: 40_232,
  },
};

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async (chainId: number) => {
    H.ensureCalls.push(chainId);
    return true;
  },
}));
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
    connectAction: () => undefined,
    switchChainAction: async () => false,
  }),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: 421614, setPageChain: () => undefined }),
}));
vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => H.tx,
  useClearOnConfirmed: () => undefined,
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => H.provider,
  useActiveEip1193Provider: () => H.provider,
  isWeb3Configured: () => true,
}));
vi.mock('@/components/global/cross-chain-transfers', () => ({
  useRecordBridgeTransfer: () => undefined,
  openTransferWindow: vi.fn(),
}));
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => ({
    readContract: (args: Record<string, unknown>) => H.browserRead(args),
  }),
}));
// Only the hook is replaced: `specMatches` stays the production guard, so the sentinel
// product must genuinely belong to this chain and payer to be accepted.
vi.mock('../../components/global/write-prewarm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/global/write-prewarm')>();
  return {
    ...actual,
    useWritePrewarm: (options: {
      enabled: boolean;
      draftKey: string;
      account: string | null;
      maxAgeMs?: number;
      chainId: number | null;
    }) => {
      H.prewarmOptions = options;
      return { resolve: H.resolve };
    },
  };
});

const COPY = getCopy('en').portfolio.assets;
const CHAINS = [
  { chainId: 421614, name: 'Arbitrum Sepolia' },
  { chainId: 84532, name: 'Base Sepolia' },
  { chainId: 11155111, name: 'Ethereum Sepolia' },
];
const FROM_BALANCES = [{ chainId: 421614, name: 'Arbitrum Sepolia', amount: 5 }];

beforeEach(() => {
  H.ensureCalls.length = 0;
  H.tx.executeSession.mockClear();
  H.resolve.mockReset();
  H.resolve.mockResolvedValue(PREPARED);
  H.prewarmOptions = null;
  H.provider = { request: H.providerRequest };
  H.providerRequest.mockReset();
  H.providerRequest.mockImplementation(async (args: { method: string }) => {
    if (args.method === 'eth_chainId') return '0x66eee';
    throw new Error(`unexpected wallet RPC: ${args.method}`);
  });
  H.browserRead.mockReset();
  H.browserRead.mockImplementation(async (args: { functionName: string }) => {
    if (args.functionName === 'decimals') return 18;
    if (args.functionName === 'quoteSend')
      return { nativeFee: 1_000_000_000_000_000n, lzTokenFee: 0n };
    if (args.functionName === 'balanceOf') return 0n;
    throw new Error(`unexpected browser read: ${args.functionName}`);
  });
});

afterEach(() => {
  cleanup();
});

const quoteReads = () =>
  H.browserRead.mock.calls.filter(
    ([args]) => (args as { functionName: string }).functionName === 'quoteSend',
  ).length;

describe('bridge click → prewarmed spec', () => {
  it('hands the prewarmed product to the shared confirmation instead of rebuilding it', async () => {
    render(
      createElement(BridgeDialog, {
        locale: 'en' as Locale,
        triggerLabel: 'Send cross-chain',
        assetSymbol: 'UETH',
        kind: 'uasset',
        chains: CHAINS,
        balancesByChain: FROM_BALANCES,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send cross-chain' }));
    await screen.findByText(COPY.bridgeTitle);
    fireEvent.change(screen.getByLabelText(`${COPY.amount} (UETH)`), { target: { value: '1' } });

    // The draft is submittable: the fee preview landed and the prewarm is armed for it.
    await waitFor(() => expect(H.prewarmOptions?.enabled).toBe(true));
    expect(H.prewarmOptions?.chainId).toBe(421614);
    // The asset and kind ride the key: the cache is shared across Bridge dialogs.
    expect(H.prewarmOptions?.draftKey).toBe('421614:84532:UETH:uasset:1');
    // Payer binding and the quote-tier freshness: the spec signs the quoted msg.value verbatim.
    expect(H.prewarmOptions?.account).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    expect(H.prewarmOptions?.maxAgeMs).toBe(3_000);
    await waitFor(() => expect(quoteReads()).toBeGreaterThan(0));

    const quotesBeforeClick = quoteReads();
    fireEvent.click(screen.getByRole('button', { name: COPY.bridgeSend }));

    // The click aligns first, then resolves the product and forwards it byte-for-byte: no
    // fresh quoteSend, no decimals re-read, and the alignment runs on the chosen From chain.
    await waitFor(() => expect(H.tx.executeSession).toHaveBeenCalledTimes(1));
    expect(H.resolve).toHaveBeenCalledTimes(1);
    expect(H.tx.executeSession.mock.calls[0]![0]).toBe(PREPARED.spec);
    expect(H.ensureCalls).toEqual([421614]);
    expect(quoteReads()).toBe(quotesBeforeClick);
  });
});
