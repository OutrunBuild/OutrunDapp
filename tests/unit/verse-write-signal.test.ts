// verse-write-signal pub/sub unit tests: a confirmed verse write must reach every subscribed
// probe immediately plus a bounded settle window (the wallet-RPC read-after-write backstop),
// a newer write must supersede the previous window, teardown must drop the pending window,
// unsubscribe must stop delivery, and a notify with no listeners must not throw (pages without
// probes). Module listeners persist across tests, so every subscription is tracked and torn
// down after each test — the module only reaches its empty-set behavior on a clean slate.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import { splitterAbi } from '@/lib/web3/abis';
import { readStaticCall, type VerseSession } from '@/components/global/execution-reads';
import { notifyVerseWrite, subscribeVerseWrites } from '@/components/global/verse-write-signal';
import { getVerseSession } from '@/components/global/write-session';

const offs: Array<() => void> = [];
const tracked = (fn: () => void) => {
  const off = subscribeVerseWrites(fn);
  offs.push(off);
  return off;
};

describe('verse-write-signal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    for (const off of offs.splice(0)) off();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('delivers the write immediately, then twice inside the settle window', () => {
    const first = vi.fn<() => void>();
    const second = vi.fn<() => void>();
    const offFirst = tracked(first);
    tracked(second);

    notifyVerseWrite();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(3_000);
    expect(first).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(5_000);
    expect(first).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(60_000);
    expect(first).toHaveBeenCalledTimes(3);

    // second stays subscribed: a live listener sees the bump even after a sibling leaves.
    offFirst();
    notifyVerseWrite();
    expect(first).toHaveBeenCalledTimes(3);
    expect(second).toHaveBeenCalledTimes(4);
  });

  it('a newer write supersedes the previous window', () => {
    const listener = vi.fn<() => void>();
    tracked(listener);

    notifyVerseWrite();
    vi.advanceTimersByTime(3_000);
    expect(listener).toHaveBeenCalledTimes(2);

    // Second write at t=3s: clears the first window's pending +8s bump, schedules its own.
    notifyVerseWrite();
    expect(listener).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(3_000);
    expect(listener).toHaveBeenCalledTimes(4);

    vi.advanceTimersByTime(5_000);
    expect(listener).toHaveBeenCalledTimes(5);

    vi.advanceTimersByTime(60_000);
    expect(listener).toHaveBeenCalledTimes(5);
  });

  it('drops the pending settle window when the last listener unsubscribes', () => {
    const leaving = vi.fn<() => void>();
    const offLeaving = tracked(leaving);

    notifyVerseWrite();
    expect(leaving).toHaveBeenCalledTimes(1);
    offLeaving();

    // A consumer arriving after teardown must not be woken by the abandoned window.
    const arriving = vi.fn<() => void>();
    tracked(arriving);
    vi.advanceTimersByTime(10_000);
    expect(arriving).not.toHaveBeenCalled();
  });

  it('unsubscribing twice is safe', () => {
    const listener = vi.fn<() => void>();
    const off = subscribeVerseWrites(listener);
    off();
    off();

    notifyVerseWrite();
    expect(listener).not.toHaveBeenCalled();
  });

  it('notify with no listeners does not throw', () => {
    expect(() => notifyVerseWrite()).not.toThrow();
  });
});

const CHAIN = 97;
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
