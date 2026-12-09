// @vitest-environment jsdom
// The cross-chain transfer store: records, arrival polling, receipt retry, retirement, the status
// window's open/closed state, and the all-zones-empty presence signal.
//
// Time is faked throughout: the cadence assertions are about when reads happen, and the
// retirement assertions are about records leaving on their own schedule.
import { act, renderHook } from '@testing-library/react';
import type { Hex } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT,
  bridgeDraft,
  bridgeRecord,
  DST_CHAIN_ID,
  NOW,
  RECEIPT_LOGS,
  SRC_TX_HASH,
} from '../support/bridge-transfer-fixture';

const connected = vi.hoisted(() => ({ address: null as string | null }));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({ address: connected.address }),
}));
vi.mock('@/components/global/verse-write-signal', () => ({
  notifyVerseWrite: vi.fn(),
}));

const readContract = vi.hoisted(() => vi.fn());
const getTransactionReceipt = vi.hoisted(() => vi.fn());
const delivered = vi.hoisted(() => ({
  logs: [] as unknown[],
  responses: [] as Array<unknown[] | Error>,
}));
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: (chainId: number) => ({
    readContract: (args: Record<string, unknown>) => readContract({ ...args, chainId }),
    getTransactionReceipt: (args: Record<string, unknown>) =>
      getTransactionReceipt({ ...args, chainId }),
    getBlockNumber: async () => 10_000n,
    getLogs: async () => {
      const next = delivered.responses.shift();
      if (next instanceof Error) throw next;
      return next ?? delivered.logs;
    },
  }),
}));

import { notifyVerseWrite } from '@/components/global/verse-write-signal';
import {
  closeTransferWindow,
  dismissTransferArrival,
  ensureBridgeTransferPolling,
  getTransferArrivals,
  getBridgeTransfers,
  openTransferWindow,
  recordBridgeTransfer,
  resetBridgeTransferStoreForTests,
  subscribeBridgeTransfers,
  useBridgeTransfers,
  useRecordBridgeTransfer,
  useTransferArrivals,
  useTransferWindow,
} from '@/components/global/cross-chain-transfers';
import {
  getLiveZonePresenceSnapshot,
  publishLiveTransfers,
} from '@/components/global/live-presence';
import {
  ARRIVED_RETIRE_MS,
  TRANSFER_JOURNAL_KEY,
  UNTRACKED_RETIRE_MS,
} from '@/lib/web3/cross-chain-transfer-journal';

const OTHER_ACCOUNT = '0x00000000000000000000000000000000000000ff';
const HASH_B = `0x${'ab'.repeat(32)}` as Hex;
const HASH_C = `0x${'cd'.repeat(32)}` as Hex;
const EMPTY = `0x${'00'.repeat(32)}` as const;
const HASH = `0x${'12'.repeat(32)}` as const;
const ENDPOINT = '0x1111111111111111111111111111111111111111';
/** The packet's source-OFT identity, shared by fixtures that only change the source lane. */
const SENDER = bridgeRecord().sender as string;

const SRC_EID = 40231;
const OTHER_SRC_EID = 40161;
/** Per-lane answers the readContract mock serves. */
const lane = {
  next: null as bigint | null,
  slot: EMPTY as Hex,
  endpointRejects: false,
  /** Overrides for one `srcEid:sender` lane (multi-source tests). */
  byLane: new Map<string, { next: bigint; slot: Hex }>(),
};
/** Queued receipt answers for the untracked-retry path. */
const srcReceipt = {
  responses: [] as Array<{ status: 'success' | 'reverted'; logs: unknown[] | null }>,
};

function laneKey(srcEid: number, sender: string): string {
  return `${srcEid}:${sender.toLowerCase()}`;
}

function laneReads(): number {
  return readContract.mock.calls.filter(
    ([args]) => (args as { functionName: string }).functionName === 'lazyInboundNonce',
  ).length;
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetBridgeTransferStoreForTests();
  publishLiveTransfers(false);
  localStorage.clear();
  connected.address = null;
  lane.next = null;
  lane.slot = EMPTY;
  lane.endpointRejects = false;
  lane.byLane.clear();
  srcReceipt.responses = [];
  delivered.logs = [];
  delivered.responses = [];
  readContract.mockReset();
  getTransactionReceipt.mockReset();
  readContract.mockImplementation(async (args: { functionName: string; args?: unknown[] }) => {
    if (args.functionName === 'endpoint') {
      if (lane.endpointRejects) throw new Error('endpoint read failed');
      return ENDPOINT;
    }
    const [, srcEid, sender] = (args.args ?? []) as [string, number, string];
    const override = lane.byLane.get(laneKey(srcEid, sender));
    if (args.functionName === 'lazyInboundNonce') return override?.next ?? lane.next ?? 0n;
    if (args.functionName === 'inboundPayloadHash') return override?.slot ?? lane.slot;
    throw new Error(`unexpected browser read: ${args.functionName}`);
  });
  getTransactionReceipt.mockImplementation(async () => srcReceipt.responses.shift() ?? null);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  vi.mocked(notifyVerseWrite).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('bridge transfer store', () => {
  it('returns no records before anything is recorded', () => {
    expect(getBridgeTransfers(ACCOUNT)).toEqual([]);
  });
  it('records once per source transaction hash', () => {
    recordBridgeTransfer(bridgeRecord());
    recordBridgeTransfer(bridgeRecord());
    expect(getBridgeTransfers(ACCOUNT)).toHaveLength(1);
  });
  it('never regresses an arrived record back to transit', () => {
    recordBridgeTransfer({ ...bridgeRecord(), state: 'arrived', arrivedAt: NOW });
    recordBridgeTransfer(bridgeRecord());
    expect(getBridgeTransfers(ACCOUNT)[0]!.phase).toBe('arrived');
  });
  it('does not poll while there is no in-transit record', async () => {
    recordBridgeTransfer({ ...bridgeRecord(), state: 'arrived', arrivedAt: NOW });
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(laneReads()).toBe(0);
  });
  it('flips to arrived and notifies the write signal once when the payload-hash slot is empty', async () => {
    lane.next = 9n;
    lane.slot = EMPTY;
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.phase).toBe('arrived');
    expect(notifyVerseWrite).toHaveBeenCalledTimes(1);
    // Reads ride the destination chain's browser client.
    expect(readContract.mock.calls.every(([call]) => call.chainId === DST_CHAIN_ID)).toBe(true);
  });
  it('keeps transit when the lane passed the nonce but the message is verified, not executed', async () => {
    lane.next = 9n;
    lane.slot = HASH;
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.phase).toBe('transit');
  });
  it('keeps the previous state when a read throws', async () => {
    lane.endpointRejects = true;
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(getBridgeTransfers(ACCOUNT)[0]).toMatchObject({ state: 'transit', phase: 'transit' });
    lane.endpointRejects = false;
    lane.next = 9n;
    lane.slot = EMPTY;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.phase).toBe('arrived');
  });
  it('polls every 10s for a minute, then every 30s until ten minutes, then every 60s', async () => {
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(laneReads()).toBe(6); // 10s, 20s, …, 60s
    await vi.advanceTimersByTimeAsync(540_000);
    expect(laneReads()).toBe(24); // 90s, 120s, …, 600s
    await vi.advanceTimersByTimeAsync(59_000);
    expect(laneReads()).toBe(24);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(laneReads()).toBe(25); // 660s
  });
  it('stops fast polling at the cap and still catches a late arrival', async () => {
    lane.next = 6n;
    lane.slot = EMPTY;
    recordBridgeTransfer(bridgeRecord({ now: NOW - 86_399_000 }));
    ensureBridgeTransferPolling(ACCOUNT);
    expect(getBridgeTransfers(ACCOUNT)[0]!.phase).toBe('delayed');
    await vi.advanceTimersByTimeAsync(60_000); // 满 24 小时
    expect(getBridgeTransfers(ACCOUNT)[0]!.phase).toBe('stuck');
    const readsAtCap = laneReads();
    await vi.advanceTimersByTimeAsync(1_200_000);
    expect(laneReads()).toBe(readsAtCap + 4); // 之后每 5 分钟一次
    lane.next = 9n;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.phase).toBe('arrived');
  });
  it('does not poll while the document is hidden and polls on return to visible', async () => {
    recordBridgeTransfer(bridgeRecord());
    setVisibility('hidden');
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(laneReads()).toBe(0);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(laneReads()).toBe(1);
  });
  it('does not start a second round while one is awaiting a read', async () => {
    let release!: (value: bigint) => void;
    const gate = new Promise<bigint>((resolve) => {
      release = resolve;
    });
    readContract.mockImplementation(async (args: { functionName: string }) => {
      if (args.functionName === 'endpoint') return ENDPOINT;
      if (args.functionName === 'lazyInboundNonce') return gate;
      if (args.functionName === 'inboundPayloadHash') return EMPTY;
      throw new Error(`unexpected browser read: ${args.functionName}`);
    });
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    const stop = subscribeBridgeTransfers(() => undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(laneReads()).toBe(1);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(laneReads()).toBe(1);
    release(9n);
    await vi.advanceTimersByTimeAsync(0);
    stop();
  });
  it('does not re-arm polling after the last unsubscribe ends a round', async () => {
    let release!: (value: bigint) => void;
    const gate = new Promise<bigint>((resolve) => {
      release = resolve;
    });
    readContract.mockImplementation(async (args: { functionName: string }) => {
      if (args.functionName === 'endpoint') return ENDPOINT;
      if (args.functionName === 'lazyInboundNonce') return gate;
      if (args.functionName === 'inboundPayloadHash') return EMPTY;
      throw new Error(`unexpected browser read: ${args.functionName}`);
    });
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    const stop = subscribeBridgeTransfers(() => undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(laneReads()).toBe(1);
    stop();
    release(9n);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(laneReads()).toBe(1);
  });
  it('scopes records and polling to the connected account', async () => {
    recordBridgeTransfer(bridgeRecord());
    expect(getBridgeTransfers(OTHER_ACCOUNT)).toEqual([]);
    ensureBridgeTransferPolling(OTHER_ACCOUNT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(laneReads()).toBe(0);
  });
  it('reloads records when another tab writes the journal, and stops listening after the last unsubscribe', () => {
    const stop = subscribeBridgeTransfers(() => undefined);
    localStorage.setItem(
      TRANSFER_JOURNAL_KEY,
      JSON.stringify({
        version: 1,
        records: [bridgeRecord(), bridgeRecord({ srcTxHash: HASH_B })],
      }),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: TRANSFER_JOURNAL_KEY }));
    expect(getBridgeTransfers(ACCOUNT)).toHaveLength(2);
    stop();
    localStorage.setItem(TRANSFER_JOURNAL_KEY, JSON.stringify({ version: 1, records: [] }));
    window.dispatchEvent(new StorageEvent('storage', { key: TRANSFER_JOURNAL_KEY }));
    expect(getBridgeTransfers(ACCOUNT)).toHaveLength(2);
  });
  it('merges concurrent writes from another tab, terminal state wins', async () => {
    // 盘里已有 A(arrived) 与 B；本页内存是 A(transit) 与 C
    localStorage.setItem(
      TRANSFER_JOURNAL_KEY,
      JSON.stringify({
        version: 1,
        records: [
          { ...bridgeRecord(), state: 'arrived', arrivedAt: NOW },
          bridgeRecord({ srcTxHash: HASH_B }),
        ],
      }),
    );
    await recordBridgeTransfer(bridgeRecord({ srcTxHash: HASH_C }));
    const ids = JSON.parse(localStorage.getItem(TRANSFER_JOURNAL_KEY)!)
      .records.map((record: { id: string; state: string }) => [record.id, record.state])
      .sort();
    expect(ids).toEqual([
      [SRC_TX_HASH.toLowerCase(), 'arrived'],
      [HASH_B, 'transit'],
      [HASH_C, 'transit'],
    ]);
  });
  it('falls back to memory when Storage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    expect(() => recordBridgeTransfer(bridgeRecord())).not.toThrow();
    expect(getBridgeTransfers(ACCOUNT)).toHaveLength(1);
  });
  it('prunes retired records on load', () => {
    localStorage.setItem(
      TRANSFER_JOURNAL_KEY,
      JSON.stringify({
        version: 1,
        records: [
          { ...bridgeRecord(), state: 'arrived', arrivedAt: Date.now() - ARRIVED_RETIRE_MS - 1 },
        ],
      }),
    );
    subscribeBridgeTransfers(() => undefined);
    expect(getBridgeTransfers(ACCOUNT)).toEqual([]);
  });
  it("retries an untracked record's receipt and promotes it to transit", async () => {
    srcReceipt.responses = [
      { status: 'success', logs: null },
      { status: 'success', logs: [...RECEIPT_LOGS] },
    ];
    recordBridgeTransfer(bridgeRecord({ receiptLogs: null }));
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.state).toBe('untracked');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getBridgeTransfers(ACCOUNT)[0]).toMatchObject({
      state: 'transit',
      nonce: 7,
      broadcastAt: NOW,
      confirmedAt: NOW,
    });
  });
  it('stops retrying an untracked record twenty-four hours after broadcast', async () => {
    recordBridgeTransfer(bridgeRecord({ receiptLogs: null, now: NOW - 86_400_001 }));
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getTransactionReceipt).not.toHaveBeenCalled();
    expect(getBridgeTransfers(ACCOUNT)).toEqual([]);
  });
  it('keeps an arrived record for history and retires it twenty-four hours after arrival', async () => {
    lane.next = 9n;
    lane.slot = EMPTY;
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.phase).toBe('arrived');
    vi.setSystemTime(NOW + 10_000 + ARRIVED_RETIRE_MS - 1_000);
    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(getBridgeTransfers(ACCOUNT)).toHaveLength(1);
    vi.setSystemTime(NOW + 10_000 + ARRIVED_RETIRE_MS + 1);
    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(getBridgeTransfers(ACCOUNT)).toEqual([]);
  });
  it('checks each source lane independently when two transfers share the destination OFT', async () => {
    lane.byLane.set(laneKey(SRC_EID, SENDER), { next: 7n, slot: EMPTY });
    lane.byLane.set(laneKey(OTHER_SRC_EID, SENDER), { next: 0n, slot: EMPTY });
    recordBridgeTransfer(bridgeRecord());
    recordBridgeTransfer({
      ...bridgeRecord(),
      id: HASH_B,
      srcChainId: 11155111,
      srcEid: OTHER_SRC_EID,
    });
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(10_000);
    const views = getBridgeTransfers(ACCOUNT);
    expect(views.find((view) => view.id === SRC_TX_HASH.toLowerCase())?.phase).toBe('arrived');
    // The other source chain has not passed nonce 7; lane A's empty slot must not be read for it.
    expect(views.find((view) => view.id === HASH_B)?.phase).toBe('transit');
    expect(getTransferArrivals()).toHaveLength(1);
  });
  it('retires an arrived record while another transfer is still in flight', async () => {
    lane.byLane.set(laneKey(SRC_EID, SENDER), { next: 9n, slot: EMPTY });
    lane.byLane.set(laneKey(OTHER_SRC_EID, SENDER), { next: 0n, slot: EMPTY });
    recordBridgeTransfer({
      ...bridgeRecord(),
      id: HASH_B,
      srcEid: OTHER_SRC_EID,
      srcChainId: 11155111,
    });
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(
      getBridgeTransfers(ACCOUNT).find((view) => view.id === SRC_TX_HASH.toLowerCase())?.phase,
    ).toBe('arrived');
    expect(getBridgeTransfers(ACCOUNT).find((view) => view.id === HASH_B)?.phase).toBe('transit');
    vi.setSystemTime(NOW + 10_000 + ARRIVED_RETIRE_MS + 1);
    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    const views = getBridgeTransfers(ACCOUNT);
    expect(views.find((view) => view.id === SRC_TX_HASH.toLowerCase())).toBeUndefined();
    expect(views.find((view) => view.id === HASH_B)?.state).toBe('transit');
  });
  it('drops an untracked record when it expires while the page stays open', async () => {
    recordBridgeTransfer(bridgeRecord({ receiptLogs: null }));
    ensureBridgeTransferPolling(ACCOUNT);
    vi.setSystemTime(NOW + UNTRACKED_RETIRE_MS + 1);
    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(getBridgeTransfers(ACCOUNT)).toEqual([]);
  });
  it('picks up a cross-tab write made while the store had no subscribers', () => {
    const stop = subscribeBridgeTransfers(() => undefined);
    stop();
    localStorage.setItem(
      TRANSFER_JOURNAL_KEY,
      JSON.stringify({ version: 1, records: [bridgeRecord({ srcTxHash: HASH_B })] }),
    );
    const stopAgain = subscribeBridgeTransfers(() => undefined);
    expect(getBridgeTransfers(ACCOUNT).map((view) => view.id)).toContain(HASH_B);
    stopAgain();
  });
});

describe('useBridgeTransfers', () => {
  it('returns the connected account’s records', () => {
    recordBridgeTransfer(bridgeRecord());
    connected.address = ACCOUNT;
    const { result, rerender } = renderHook(() => useBridgeTransfers());
    expect(result.current).toHaveLength(1);
    connected.address = OTHER_ACCOUNT;
    rerender(); // 地址来自 mock 的普通变量，改了要手动重渲一次
    expect(result.current).toEqual([]);
  });
});

describe('useTransferWindow', () => {
  const mount = () => renderHook(() => useTransferWindow());
  it('opens from the button and closes again', () => {
    connected.address = ACCOUNT;
    const { result } = mount();
    expect(result.current).toEqual({ open: false, source: null });
    act(() => openTransferWindow('button'));
    expect(result.current).toEqual({ open: true, source: 'button' });
    act(() => closeTransferWindow());
    expect(result.current).toEqual({ open: false, source: null });
  });
  it('reopens by itself after a send and remembers where it was opened from', () => {
    connected.address = ACCOUNT;
    const { result } = mount();
    act(() => openTransferWindow('send'));
    expect(result.current).toEqual({ open: true, source: 'send' });
    act(() => openTransferWindow('button'));
    expect(result.current).toEqual({ open: true, source: 'button' });
  });
  it('closes the window when the account changes', () => {
    connected.address = ACCOUNT;
    const { result, rerender } = mount();
    act(() => openTransferWindow('button'));
    connected.address = OTHER_ACCOUNT;
    rerender();
    expect(result.current.open).toBe(false);
    connected.address = ACCOUNT;
    rerender();
    expect(result.current.open).toBe(false); // 已关掉，切回来也不自己打开
  });
});

describe('useRecordBridgeTransfer', () => {
  it('records the transfer once and opens the window by itself', () => {
    connected.address = ACCOUNT;
    const { result, rerender } = renderHook(() => {
      useRecordBridgeTransfer(bridgeDraft());
      return useTransferWindow();
    });
    expect(result.current).toEqual({ open: true, source: 'send' });
    expect(getBridgeTransfers(ACCOUNT)).toHaveLength(1);
    rerender();
    expect(getBridgeTransfers(ACCOUNT)).toHaveLength(1); // 同一笔只落一次
  });
  it('records nothing without a draft', () => {
    connected.address = ACCOUNT;
    const { result } = renderHook(() => {
      useRecordBridgeTransfer(null);
      return useTransferWindow();
    });
    expect(result.current.open).toBe(false);
    expect(getBridgeTransfers(ACCOUNT)).toHaveLength(0);
  });
});

describe('live presence', () => {
  it('publishes presence while an unfinished record exists and clears when it is gone', async () => {
    connected.address = ACCOUNT;
    expect(getLiveZonePresenceSnapshot()).toBe(false);
    await recordBridgeTransfer(bridgeRecord());
    const oldValue = localStorage.getItem(TRANSFER_JOURNAL_KEY);
    const { unmount } = renderHook(() => useBridgeTransfers());
    expect(getLiveZonePresenceSnapshot()).toBe(true);
    act(() => {
      const newValue = JSON.stringify({ version: 1, records: [] });
      localStorage.setItem(TRANSFER_JOURNAL_KEY, newValue);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: TRANSFER_JOURNAL_KEY,
          oldValue,
          newValue,
        }),
      );
    });
    expect(getLiveZonePresenceSnapshot()).toBe(false);
    unmount();
  });
  it('does not treat another wallet’s unfinished record as the current wallet’s presence', () => {
    ensureBridgeTransferPolling(ACCOUNT);
    recordBridgeTransfer(bridgeRecord({ account: OTHER_ACCOUNT }));
    expect(getLiveZonePresenceSnapshot()).toBe(false);
  });
});

describe('arrival notices', () => {
  const arrive = async () => {
    lane.next = 9n;
    lane.slot = EMPTY;
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(10_000);
  };

  it('announces an arrival nobody is watching', async () => {
    await arrive();
    expect(getTransferArrivals()).toHaveLength(1);
    expect(getTransferArrivals()[0]).toMatchObject({
      id: SRC_TX_HASH.toLowerCase(),
      symbol: 'UETH',
      amountLD: (10n ** 18n).toString(),
      decimals: 18,
      dstChainId: DST_CHAIN_ID,
    });
  });
  it('carries the destination delivery transaction into the record and the notice', async () => {
    delivered.logs = [
      {
        args: {
          origin: { srcEid: SRC_EID, sender: SENDER, nonce: 7n },
          receiver: bridgeRecord().receiver,
        },
        transactionHash: HASH,
      },
    ];
    await arrive();
    expect(getBridgeTransfers(ACCOUNT)[0]!.deliveredTxHash).toBe(HASH);
    expect(getTransferArrivals()[0]!.deliveredTxHash).toBe(HASH);
  });
  it('retries a missing delivery hash with a wider window after a failed read', async () => {
    const stop = subscribeBridgeTransfers(() => undefined);
    delivered.responses = [new Error('logs unavailable')];
    delivered.logs = [
      {
        args: {
          origin: { srcEid: SRC_EID, sender: SENDER, nonce: 7n },
          receiver: bridgeRecord().receiver,
        },
        transactionHash: HASH,
      },
    ];
    await arrive();
    expect(getBridgeTransfers(ACCOUNT)[0]!.deliveredTxHash).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.deliveredTxHash).toBe(HASH);
    stop();
  });
  it('stays quiet while the status window is open', async () => {
    openTransferWindow('button');
    await arrive();
    expect(getTransferArrivals()).toEqual([]);
  });
  it('resumes polling when the store is re-subscribed after the last unsubscribe', async () => {
    lane.next = 6n;
    lane.slot = EMPTY;
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    const stop = subscribeBridgeTransfers(() => undefined);
    stop();
    const stopAgain = subscribeBridgeTransfers(() => undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(laneReads()).toBeGreaterThan(0);
    stopAgain();
  });
  it('clears the notices when the wallet changes', async () => {
    await arrive();
    expect(getTransferArrivals()).toHaveLength(1);
    ensureBridgeTransferPolling(OTHER_ACCOUNT);
    expect(getTransferArrivals()).toEqual([]);
  });
  it('drops a notice when the user dismisses it', async () => {
    await arrive();
    const [notice] = getTransferArrivals();
    act(() => dismissTransferArrival(notice!.id));
    expect(getTransferArrivals()).toEqual([]);
  });
  it('keeps the newest three notices', async () => {
    const ids = [SRC_TX_HASH, HASH_B, HASH_C, `0x${'ef'.repeat(32)}`] as const;
    const hashOf = (hash: string) => hash as Hex;
    for (const [index, hash] of ids.entries()) {
      lane.next = 9n;
      lane.slot = EMPTY;
      recordBridgeTransfer(bridgeRecord({ srcTxHash: hashOf(hash), now: NOW + index }));
      ensureBridgeTransferPolling(ACCOUNT);
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(getTransferArrivals().map((notice) => notice.id)).toEqual([ids[1], ids[2], ids[3]]);
  });
  it('surfaces the same notices through the hook', async () => {
    await arrive();
    const { result } = renderHook(() => useTransferArrivals());
    expect(result.current).toHaveLength(1);
    expect(result.current[0]!.symbol).toBe('UETH');
  });
  it('clears notices with the rest of the store', async () => {
    await arrive();
    resetBridgeTransferStoreForTests();
    expect(getTransferArrivals()).toEqual([]);
  });
});

// The retry button is a promise: it may only appear when the destination still holds the message
// and the executor has had its own attempts. Both halves are read by the poll that already runs,
// so the row never offers a retry that would fail.
describe('retry readiness', () => {
  it('offers the retry while the destination holds the message, and withdraws it on landing', async () => {
    lane.next = 0n; // verified but never executed: the lane nonce has not advanced
    lane.slot = HASH; // the endpoint still stores the payload hash
    recordBridgeTransfer({ ...bridgeRecord(), confirmedAt: NOW - 15 * 60_000 });
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.retryReady).toBe(true);

    // The executor lands it a moment later: the slot clears and the button goes away.
    lane.slot = EMPTY;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.retryReady).toBe(false);
  });
  it('keeps the button away until the executor has had its attempts', async () => {
    lane.slot = HASH;
    recordBridgeTransfer(bridgeRecord());
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(20_000);
    const view = getBridgeTransfers(ACCOUNT)[0]!;
    expect(view.phase).toBe('transit');
    expect(view.retryReady).toBe(false);
  });
  it('never offers a retry for an untracked record', async () => {
    recordBridgeTransfer({
      ...bridgeRecord(),
      state: 'untracked',
      sender: null,
      confirmedAt: NOW - 900_000,
    });
    ensureBridgeTransferPolling(ACCOUNT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getBridgeTransfers(ACCOUNT)[0]!.retryReady).toBe(false);
  });
});
