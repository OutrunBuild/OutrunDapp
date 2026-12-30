// @vitest-environment jsdom
// resetBridgeTransferStoreForTests is documented "Tests only: drop timers, listeners and
// memory so each case starts from a cold store" but omits payloadSlots.clear(). The cached
// destination-slot verdict (payloadSlots, read at cross-chain-transfers.ts:170 to compute
// retryReady) therefore survives across tests: a record id reused in the next test gets
// retryReady=true without any destination read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACCOUNT, bridgeRecord, NOW } from '../support/bridge-transfer-fixture';

const readContract = vi.hoisted(() => vi.fn());

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({ address: null }),
}));
vi.mock('@/components/global/verse-write-signal', () => ({
  notifyVerseWrite: vi.fn(),
}));
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => ({
    readContract,
    getTransactionReceipt: async () => null,
    getBlockNumber: async () => 10_000n,
    getLogs: async () => [],
  }),
}));

import {
  ensureBridgeTransferPolling,
  getBridgeTransfers,
  recordBridgeTransfer,
  resetBridgeTransferStoreForTests,
} from '../../components/global/cross-chain-transfers';

const HASH = `0x${'12'.repeat(32)}` as const;
const ENDPOINT = '0x1111111111111111111111111111111111111111';
const SENDER = bridgeRecord().sender as string;
const SRC_EID = 40231;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetBridgeTransferStoreForTests();
  localStorage.clear();
  readContract.mockReset();
  readContract.mockImplementation(async (args: { functionName: string; args?: unknown[] }) => {
    if (args.functionName === 'endpoint') return ENDPOINT;
    const [, srcEid, sender] = (args.args ?? []) as [string, number, string];
    expect(srcEid).toBe(SRC_EID);
    expect(sender.toLowerCase()).toBe(SENDER.toLowerCase());
    if (args.functionName === 'lazyInboundNonce') return 0n; // message verified, not executed
    if (args.functionName === 'inboundPayloadHash') return HASH; // destination still holds it
    throw new Error(`unexpected browser read: ${args.functionName}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('resetBridgeTransferStoreForTests cold-store contract', () => {
  it('clears the cached payload-slot verdict so a reused record id does not inherit it', async () => {
    recordBridgeTransfer({ ...bridgeRecord(), confirmedAt: NOW - 15 * 60_000 });
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.retryReady).toBe(true);

    resetBridgeTransferStoreForTests();

    // Fresh test, same fixture id: no destination read happened in this store yet, so the
    // store is cold and retryReady must stay false until a poll observes the slot.
    recordBridgeTransfer({ ...bridgeRecord(), confirmedAt: NOW - 15 * 60_000 });
    expect(getBridgeTransfers(ACCOUNT)[0]!.retryReady).toBe(false);
  });
});
