// verse-write-signal pub/sub unit tests: data probes must not re-read until the browser RPC
// can serve the write's receipt (the read-after-write race), with the bounded 3s/8s fallback
// kept for a channel that cannot serve it; a newer write supersedes the previous run,
// teardown drops it, and a no-hash arrival keeps the legacy immediate window. Module listeners
// persist across tests, so every subscription is tracked and torn down after each test — the
// module only reaches its empty-set behavior on a clean slate.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import { splitterAbi } from '@/lib/web3/abis';
import { readStaticCall, type VerseSession } from '@/components/global/execution-reads';
import {
  notifyVerseWrite,
  resetVerseWriteSignalForTests,
  subscribeVerseWrites,
} from '@/components/global/verse-write-signal';
import { getVerseSession } from '@/components/global/write-session';

// The receipt visibility probe: the mock flips between "the public RPC has not seen the
// write" and "it can serve the receipt", which is the condition the signal polls.
const receipt = vi.hoisted(() => ({
  visible: false,
  calls: 0,
  mode: 'ok' as 'ok' | 'null' | 'throw',
}));
vi.mock('@/lib/web3/browser-rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/browser-rpc')>();
  return {
    ...actual,
    getBrowserReadClient: () => {
      if (receipt.mode === 'null') return null;
      if (receipt.mode === 'throw') throw new Error('no read channel');
      return {
        getTransactionReceipt: async () => {
          receipt.calls += 1;
          if (!receipt.visible) throw new Error('receipt not found');
          return { status: 'success' };
        },
      };
    },
  };
});

const CHAIN = 11155111;
const HASH = `0x${'11'.repeat(32)}` as Hex;
const HASH_2 = `0x${'22'.repeat(32)}` as Hex;

const offs: Array<() => void> = [];
const tracked = (fn: () => void) => {
  const off = subscribeVerseWrites(fn);
  offs.push(off);
  return off;
};

describe('verse-write-signal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetVerseWriteSignalForTests();
    receipt.visible = false;
    receipt.calls = 0;
    receipt.mode = 'ok';
  });
  afterEach(() => {
    for (const off of offs.splice(0)) off();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('wakes data probes when the write receipt becomes visible, not on the confirmation tick', async () => {
    const listener = vi.fn<() => void>();
    tracked(listener);

    notifyVerseWrite({ chainId: CHAIN, verseId: '71', txHash: HASH });
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).not.toHaveBeenCalled();

    receipt.visible = true;
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).toHaveBeenCalledTimes(1);

    // The fixed 3s miss is skipped; the 8s horizon keeps one late confirmation.
    await vi.advanceTimersByTimeAsync(7_000);
    expect(listener).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(listener).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps the bounded 3s/8s fallback when the receipt never becomes visible', async () => {
    const listener = vi.fn<() => void>();
    tracked(listener);

    notifyVerseWrite({ chainId: CHAIN, txHash: HASH });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(listener).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(listener).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(listener).toHaveBeenCalledTimes(2);
    // Bounded request budget: one poll per 400ms, never an open-ended retry loop.
    expect(receipt.calls).toBeGreaterThan(0);
    expect(receipt.calls).toBeLessThanOrEqual(21);
  });

  it('a receipt visible after the 3s fallback delivers the fresh read too', async () => {
    const listener = vi.fn<() => void>();
    tracked(listener);

    notifyVerseWrite({ chainId: CHAIN, txHash: HASH });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(listener).toHaveBeenCalledTimes(1);

    receipt.visible = true;
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).toHaveBeenCalledTimes(2);

    // The late confirmation still lands on the old 8s horizon.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(listener).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('a visibility this close to the deadline does not duplicate the late confirmation', async () => {
    const listener = vi.fn<() => void>();
    tracked(listener);

    notifyVerseWrite({ chainId: CHAIN, txHash: HASH });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(listener).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4_500);
    receipt.visible = true;
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).toHaveBeenCalledTimes(2);

    // The late confirmation is skipped: the visibility read is already settled.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('falls back to the fixed window when the chain has no browser read channel', async () => {
    receipt.mode = 'null';
    const listener = vi.fn<() => void>();
    tracked(listener);

    notifyVerseWrite({ chainId: CHAIN, txHash: HASH });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(listener).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('a throwing read channel never breaks the confirmation and keeps the fallback', async () => {
    receipt.mode = 'throw';
    const listener = vi.fn<() => void>();
    tracked(listener);

    expect(() => notifyVerseWrite({ chainId: CHAIN, txHash: HASH })).not.toThrow();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(listener).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('a newer write supersedes the previous run', async () => {
    const listener = vi.fn<() => void>();
    tracked(listener);

    notifyVerseWrite({ chainId: CHAIN, txHash: HASH });
    await vi.advanceTimersByTimeAsync(1_000);

    receipt.visible = true;
    notifyVerseWrite({ chainId: CHAIN, txHash: HASH_2 });
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).toHaveBeenCalledTimes(1);

    // The first run's pending fallbacks were cleared with it; only the second run's late
    // confirmation remains.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('a no-hash notice (cross-chain arrival) wakes probes immediately and keeps the fallback', async () => {
    const listener = vi.fn<() => void>();
    tracked(listener);

    notifyVerseWrite();
    expect(listener).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(listener).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(listener).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('drops the pending run when the last listener unsubscribes', async () => {
    const leaving = vi.fn<() => void>();
    const offLeaving = tracked(leaving);

    notifyVerseWrite({ chainId: CHAIN, txHash: HASH });
    offLeaving();

    receipt.visible = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(leaving).not.toHaveBeenCalled();
  });

  it('unsubscribing twice is safe', () => {
    const listener = vi.fn<() => void>();
    const off = subscribeVerseWrites(listener);
    off();
    off();

    notifyVerseWrite();
    expect(listener).not.toHaveBeenCalled();
  });

  it('notify with no listeners does not throw and does no receipt polling', () => {
    expect(() => notifyVerseWrite({ chainId: CHAIN, txHash: HASH })).not.toThrow();
    expect(receipt.calls).toBe(0);
  });
});

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const TOKEN = '0x2222222222222222222222222222222222222222' as Hex;
const SPLITTER = '0x3333333333333333333333333333333333333333' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;

function sessionOf(governance: Hex): VerseSession {
  return {
    client: {} as VerseSession['client'],
    reader: { read: async () => 18n },
    contracts: {},
    verse: {
      uAsset: TOKEN,
      memecoin: TOKEN,
      pol: TOKEN,
      yieldVault: governance,
      governor: governance,
    },
    kernel: TOKEN,
    hook: TOKEN,
    launcher: TOKEN,
    eoa: EOA,
    chain: {} as VerseSession['chain'],
    chainId: CHAIN,
    manifestVersion: 'test',
  };
}

const provider = {
  request: async ({ method }: { method: string }): Promise<unknown> => {
    if (method === 'eth_chainId') return `0x${CHAIN.toString(16)}`;
    throw new Error(`unexpected ${method}`);
  },
};

describe('stage-advance notice invalidates the execution caches', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetVerseWriteSignalForTests();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('clears the verse session and its chain static reads when the advance confirms', async () => {
    let launched = false;
    let resolves = 0;
    const resolve = async () => {
      resolves += 1;
      return sessionOf(launched ? TOKEN : ZERO);
    };
    let staticReads = 0;
    const reader = {
      read: async () => {
        staticReads += 1;
        return TOKEN;
      },
    };
    const ptCall = () => ({
      address: SPLITTER,
      abi: splitterAbi,
      functionName: 'getPT' as const,
      args: [71n],
    });

    const warmed = await getVerseSession(
      { provider, chains: [CHAIN], eoa: EOA, verseId: 71n },
      resolve,
    );
    expect(warmed.verse.yieldVault).toBe(ZERO);
    await readStaticCall(reader, CHAIN, ptCall());

    launched = true;
    notifyVerseWrite({ chainId: CHAIN, verseId: '71', stageOnly: 'locked' });

    const fresh = await getVerseSession(
      { provider, chains: [CHAIN], eoa: EOA, verseId: 71n },
      resolve,
    );
    expect(fresh.verse.yieldVault).toBe(TOKEN);
    expect(resolves).toBe(2);
    await readStaticCall(reader, CHAIN, ptCall());
    expect(staticReads).toBe(2);
  });

  it('leaves both caches warm for a write that cannot deploy (no stage advance)', async () => {
    let resolves = 0;
    const resolve = async () => {
      resolves += 1;
      return sessionOf(ZERO);
    };
    let staticReads = 0;
    const reader = {
      read: async () => {
        staticReads += 1;
        return TOKEN;
      },
    };
    const ptCall = () => ({
      address: SPLITTER,
      abi: splitterAbi,
      functionName: 'getPT' as const,
      args: [72n],
    });

    await getVerseSession({ provider, chains: [CHAIN], eoa: EOA, verseId: 72n }, resolve);
    await readStaticCall(reader, CHAIN, ptCall());

    notifyVerseWrite();

    await getVerseSession({ provider, chains: [CHAIN], eoa: EOA, verseId: 72n }, resolve);
    await readStaticCall(reader, CHAIN, ptCall());
    expect(resolves).toBe(1);
    expect(staticReads).toBe(1);
  });
});
