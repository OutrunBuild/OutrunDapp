// @vitest-environment jsdom
// Click-path budget of the cross-chain retry (docs/engineering/performance.md · 跨链重试的点击链路):
// the source receipt is re-read to rebuild the packet, then the destination pays ONE read — the
// payload-hash slot that proves the message is still waiting. The destination OFT's endpoint is
// already known: a row only becomes retry-ready after the lane poll read it, and the retry takes
// it from that same cache instead of reading it again behind the alignment.
import { act, renderHook } from '@testing-library/react';
import type { Abi, Hex } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT,
  bridgeRecord,
  DST_CHAIN_ID,
  NOW,
  RECEIPT_LOGS,
  UASSET_UETH,
} from '../support/bridge-transfer-fixture';

const H = vi.hoisted(() => ({
  address: null as string | null,
  request: vi.fn(async (_spec: unknown) => undefined),
  readContract: vi.fn(),
  getTransactionReceipt: vi.fn(),
  aligned: [] as number[],
  /** What the destination chain saw through the wallet provider (the retry's own client). */
  destCalls: [] as string[],
  slot: `0x${'00'.repeat(32)}` as Hex,
  endpointRejects: false,
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({ connected: true, address: H.address }),
}));
vi.mock('@/components/global/verse-write-signal', () => ({ notifyVerseWrite: vi.fn() }));
vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: 'idle',
    running: false,
    active: false,
    reset: () => undefined,
    context: { txHash: null, chainId: null, errorKind: null, submitted: false },
  }),
  useClearOnConfirmed: () => undefined,
}));
vi.mock('@/components/global/tx-confirm-dialog', () => ({
  TxConfirmDialog: () => null,
  useTxConfirm: () => ({
    request: H.request,
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
}));
vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));
vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async (chainId: number) => {
    H.aligned.push(chainId);
    return true;
  },
}));
// The wallet-independent browser reader (lane poll + source receipt), same mock table as the
// store's own tests.
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: (chainId: number) => ({
    readContract: (args: Record<string, unknown>) => H.readContract({ ...args, chainId }),
    getTransactionReceipt: (args: Record<string, unknown>) =>
      H.getTransactionReceipt({ ...args, chainId }),
    getBlockNumber: async () => 10_000n,
    getLogs: async () => [],
  }),
}));
vi.mock('@/lib/web3/chains', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/chains')>();
  const { baseSepolia } = await import('viem/chains');
  return {
    ...actual,
    getClientChainConfig: (chainId: number) =>
      chainId === DST_CHAIN_ID
        ? {
            status: 'ok',
            config: {
              viemChain: baseSepolia,
              contracts: {
                status: 'deployed',
                addresses: { 'UAsset.UETH': UASSET_UETH },
                abiVersion: 'test',
              },
            },
          }
        : actual.getClientChainConfig(chainId),
  };
});
// The wallet provider the retry builds its destination client on.
vi.mock('@/lib/web3/active-provider', async () => {
  const viem = await import('viem');
  const { uAssetOftAbi } = await import('@/lib/web3/abis');
  const { ENDPOINT_READ_ABI } = await import('@/lib/web3/lz-arrival');
  const abi: Abi = [...ENDPOINT_READ_ABI, ...uAssetOftAbi];
  return {
    getActiveEip1193Provider: () => ({
      request: async ({ method, params }: { method: string; params?: readonly unknown[] }) => {
        if (method !== 'eth_call') throw new Error(`retry click: unexpected ${method}`);
        const data = (params?.[0] as { data: Hex }).data;
        const { functionName } = viem.decodeFunctionData({ abi, data });
        H.destCalls.push(functionName);
        if (functionName === 'endpoint') {
          if (H.endpointRejects) throw new Error('endpoint read failed');
          return viem.encodeFunctionResult({
            abi: uAssetOftAbi,
            functionName: 'endpoint',
            result: ENDPOINT,
          });
        }
        return viem.encodeFunctionResult({
          abi,
          functionName: 'inboundPayloadHash',
          result: H.slot,
        });
      },
    }),
  };
});

import {
  ensureBridgeTransferPolling,
  getBridgeTransfers,
  readCachedOftEndpoint,
  recordBridgeTransfer,
  resetBridgeTransferStoreForTests,
} from '@/components/global/cross-chain-transfers';
import { useTransferRetry } from '@/components/global/use-transfer-retry';
import type { WriteSpec } from '@/lib/web3/tx-executor';

const ENDPOINT = '0x1111111111111111111111111111111111111111';
const HASH = `0x${'12'.repeat(32)}` as const;
const OTHER_OFT = `0x${'ab'.repeat(20)}` as Hex;

function endpointReads(): number {
  return H.readContract.mock.calls.filter(
    ([args]) => (args as { functionName: string }).functionName === 'endpoint',
  ).length;
}

/** A row the poll has already offered a retry for: past the retry threshold, slot still occupied. */
async function retryReadyRow() {
  H.slot = HASH;
  recordBridgeTransfer({ ...bridgeRecord(), confirmedAt: NOW - 15 * 60_000 });
  ensureBridgeTransferPolling(ACCOUNT);
  await vi.advanceTimersByTimeAsync(60_000);
  const view = getBridgeTransfers(ACCOUNT)[0]!;
  expect(view.retryReady).toBe(true);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetBridgeTransferStoreForTests();
  localStorage.clear();
  H.address = ACCOUNT;
  H.request.mockClear();
  H.readContract.mockReset();
  H.getTransactionReceipt.mockReset();
  H.aligned = [];
  H.destCalls = [];
  H.slot = `0x${'00'.repeat(32)}` as Hex;
  H.endpointRejects = false;
  H.readContract.mockImplementation(async (args: { functionName: string }) => {
    if (args.functionName === 'endpoint') {
      if (H.endpointRejects) throw new Error('endpoint read failed');
      return ENDPOINT;
    }
    if (args.functionName === 'lazyInboundNonce') return 0n;
    if (args.functionName === 'inboundPayloadHash') return H.slot;
    throw new Error(`unexpected browser read: ${args.functionName}`);
  });
  H.getTransactionReceipt.mockImplementation(async () => ({
    status: 'success',
    logs: RECEIPT_LOGS,
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('cross-chain retry: click → confirm.request', () => {
  it('pays one payload-hash read on the destination; the endpoint comes from the lane poll', async () => {
    const view = await retryReadyRow();
    // The poll that offered the retry resolved the destination endpoint once.
    expect(endpointReads()).toBe(1);

    const { result } = renderHook(() => useTransferRetry('en'));
    await act(async () => {
      await result.current.startRetry(view);
    });

    expect(H.aligned).toEqual([DST_CHAIN_ID]);
    // endpoint() is not re-read behind the alignment: the slot read is the only destination round.
    expect(H.destCalls).toEqual(['inboundPayloadHash']);
    expect(endpointReads()).toBe(1);
    expect(H.request).toHaveBeenCalledTimes(1);
    const spec = H.request.mock.calls[0]![0] as WriteSpec;
    expect(spec.direct?.to).toBe(ENDPOINT);
  });
});

describe('destination endpoint cache', () => {
  it('reads an OFT the poll has not seen once, then serves it from the cache', async () => {
    await retryReadyRow();
    const before = endpointReads();
    const client = { readContract: H.readContract };
    const first = await readCachedOftEndpoint(client, DST_CHAIN_ID, OTHER_OFT);
    expect(first).toBe(ENDPOINT);
    expect(endpointReads()).toBe(before + 1);
    // Case-insensitive key: the same address spelled differently is the same entry.
    expect(await readCachedOftEndpoint(client, DST_CHAIN_ID, `0x${'AB'.repeat(20)}` as Hex)).toBe(
      ENDPOINT,
    );
    expect(endpointReads()).toBe(before + 1);
    // Another chain is another endpoint, even for the same OFT address.
    await readCachedOftEndpoint(client, DST_CHAIN_ID + 1, OTHER_OFT);
    expect(endpointReads()).toBe(before + 2);
  });

  it('does not keep a failed read', async () => {
    H.endpointRejects = true;
    const client = { readContract: H.readContract };
    await expect(readCachedOftEndpoint(client, DST_CHAIN_ID, OTHER_OFT)).rejects.toThrow(
      'endpoint read failed',
    );
    H.endpointRejects = false;
    expect(await readCachedOftEndpoint(client, DST_CHAIN_ID, OTHER_OFT)).toBe(ENDPOINT);
    expect(endpointReads()).toBe(2);
  });
});
