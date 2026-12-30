// Chainlink round validation: a stale, non-positive, or malformed round must read as
// "no price" — the gas control hides its USD line rather than showing a dead number.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex, PublicClient } from 'viem';

import {
  chainlinkAnswerToUsd,
  MAX_PRICE_AGE_SEC,
  NATIVE_PRICE_TTL_MS,
  readNativeUsdPrice,
  resetNativePriceCacheForTest,
} from '../../../lib/web3/native-price';

const NOW = 1_800_000_000;
const FEED_A = '0x694AA1769357215DE4FAC081bf1f309aDC325306' as Hex;
const FEED_B = '0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165' as Hex;

describe('chainlinkAnswerToUsd', () => {
  it('normalizes a fresh 8-decimal answer', () => {
    expect(
      chainlinkAnswerToUsd({ answer: 74_280_890_000n, decimals: 8, updatedAt: NOW - 60, now: NOW }),
    ).toBeCloseTo(742.8089, 4);
  });

  it('rejects a stale round', () => {
    expect(
      chainlinkAnswerToUsd({
        answer: 74_280_890_000n,
        decimals: 8,
        updatedAt: NOW - MAX_PRICE_AGE_SEC - 1,
        now: NOW,
      }),
    ).toBeNull();
  });

  it('rejects non-positive and malformed rounds', () => {
    expect(chainlinkAnswerToUsd({ answer: 0n, decimals: 8, updatedAt: NOW, now: NOW })).toBeNull();
    expect(chainlinkAnswerToUsd({ answer: -1n, decimals: 8, updatedAt: NOW, now: NOW })).toBeNull();
    expect(
      chainlinkAnswerToUsd({ answer: 100n, decimals: 99, updatedAt: NOW, now: NOW }),
    ).toBeNull();
    expect(chainlinkAnswerToUsd({ answer: 100n, decimals: 8, updatedAt: 0, now: NOW })).toBeNull();
  });
});

describe('readNativeUsdPrice caching and dedup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW * 1000);
    resetNativePriceCacheForTest();
  });

  afterEach(() => {
    resetNativePriceCacheForTest();
    vi.useRealTimers();
  });

  function mockClient(
    chainId: number,
    handler: (functionName: string) => Promise<unknown>,
  ): PublicClient {
    return {
      chain: { id: chainId },
      readContract: vi.fn(({ functionName }: { functionName: string }) => handler(functionName)),
    } as unknown as PublicClient;
  }

  it('caches USD price for 30s and decimals permanently per (chainId, feed)', async () => {
    const calls: string[] = [];
    let answer = 250_000_000_000n; // $2500
    const client = mockClient(11155111, async (fn) => {
      calls.push(fn);
      if (fn === 'decimals') return 8;
      if (fn === 'latestRoundData') {
        return [1n, answer, 0n, BigInt(Math.floor(Date.now() / 1000) - 10), 1n];
      }
      throw new Error(`unexpected ${fn}`);
    });

    // 1st read: latestRoundData + decimals = 2 calls.
    expect(await readNativeUsdPrice(client, FEED_A)).toBe(2500);
    expect(calls).toEqual(['latestRoundData', 'decimals']);

    // Repeated read within 30s: 0 RPC calls.
    calls.length = 0;
    answer = 260_000_000_000n;
    vi.advanceTimersByTime(NATIVE_PRICE_TTL_MS - 1);
    expect(await readNativeUsdPrice(client, FEED_A)).toBe(2500);
    expect(calls).toEqual([]);

    // After 30s expiry: only latestRoundData (1 RPC call); decimals stays cached permanently.
    vi.advanceTimersByTime(1);
    expect(await readNativeUsdPrice(client, FEED_A)).toBe(2600);
    expect(calls).toEqual(['latestRoundData']);
  });

  it('deduplicates concurrent in-flight reads for the same (chainId, feed)', async () => {
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = mockClient(11155111, async (fn) => {
      calls.push(fn);
      await gate;
      if (fn === 'decimals') return 8;
      return [1n, 300_000_000_000n, 0n, BigInt(NOW - 5), 1n];
    });

    const first = readNativeUsdPrice(client, FEED_A);
    const second = readNativeUsdPrice(client, FEED_A);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(3000);
    expect(b).toBe(3000);
    expect(calls).toEqual(['latestRoundData', 'decimals']);
  });

  it('keys caches by both chainId and feed address', async () => {
    const calls: string[] = [];
    const make = (chainId: number, usd: bigint) =>
      mockClient(chainId, async (fn) => {
        calls.push(`${chainId}:${fn}`);
        if (fn === 'decimals') return 8;
        return [1n, usd * 100_000_000n, 0n, BigInt(NOW - 5), 1n];
      });

    expect(await readNativeUsdPrice(make(11155111, 2000n), FEED_A)).toBe(2000);
    expect(await readNativeUsdPrice(make(421614, 2100n), FEED_A)).toBe(2100);
    expect(await readNativeUsdPrice(make(11155111, 600n), FEED_B)).toBe(600);
    expect(calls).toHaveLength(6);
  });

  it('does not cache failed or null reads', async () => {
    let mode: 'throw' | 'stale' | 'ok' = 'throw';
    const calls: string[] = [];
    const client = mockClient(11155111, async (fn) => {
      calls.push(fn);
      if (mode === 'throw') throw new Error('rpc down');
      if (fn === 'decimals') return 8;
      if (mode === 'stale') {
        return [1n, 200_000_000_000n, 0n, BigInt(NOW - MAX_PRICE_AGE_SEC - 10), 1n];
      }
      return [1n, 220_000_000_000n, 0n, BigInt(NOW - 5), 1n];
    });

    expect(await readNativeUsdPrice(client, FEED_A)).toBeNull();
    expect(calls).toEqual(['latestRoundData', 'decimals']);

    calls.length = 0;
    mode = 'stale';
    expect(await readNativeUsdPrice(client, FEED_A)).toBeNull();
    expect(calls).toEqual(['latestRoundData', 'decimals']);

    calls.length = 0;
    mode = 'ok';
    expect(await readNativeUsdPrice(client, FEED_A)).toBe(2200);
    expect(calls).toEqual(['latestRoundData']);
  });
});
