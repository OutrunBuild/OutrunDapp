// @vitest-environment jsdom
// usePoolLiveRatio: a failed/empty-pool read or a chain/verse/pool scope change must leave
// the form on its reference ratio (ratio === null), never on a stale landed pool ratio.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const M = vi.hoisted(() => ({
  // Controlled quote result: [amountA, amountB] or a rejection / never-resolving promise.
  quote: (async () => ({ amountA: 1n, amountB: 2n })) as () => Promise<{
    amountA: bigint;
    amountB: bigint;
  }>,
}));

vi.mock('@/lib/web3/execution-reads', () => ({
  resolveBrowserVerseSession: async () => ({
    chainId: 421614,
    reader: {} as never,
    contracts: { MemeverseSwapRouter: '0x00000000000000000000000000000000000000cc' },
    verse: {
      memecoin: '0x0000000000000000000000000000000000000033',
      uAsset: '0x0000000000000000000000000000000000000022',
      pol: '0x0000000000000000000000000000000000000044',
    },
  }),
  resolvePoolTokens: async () => ({
    base: '0x0000000000000000000000000000000000000033',
    quote: '0x0000000000000000000000000000000000000022',
  }),
  readLiquidityQuote: async () => M.quote(),
}));

import { usePoolLiveRatio } from '@/components/verse/pool-live-ratio';

const baseProps = {
  poolId: 'main',
  verseId: '1',
  chainId: 421614,
  enabled: true,
};

beforeEach(() => {
  M.quote = async () => ({ amountA: 1n, amountB: 2n });
  Object.defineProperty(document, 'visibilityState', {
    value: 'visible',
    configurable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('usePoolLiveRatio', () => {
  it('clears the landed ratio when a later poll returns null (empty pool)', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => usePoolLiveRatio(baseProps));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.ratio).toBe(2);

    // Pool drains: the quote now reports amountA == 0 -> readRatio resolves null.
    M.quote = async () => ({ amountA: 0n, amountB: 0n });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(result.current.ratio).toBeNull();
  });

  it('clears the landed ratio when a later poll throws', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => usePoolLiveRatio(baseProps));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.ratio).toBe(2);

    M.quote = async () => {
      throw new Error('rpc down');
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(result.current.ratio).toBeNull();
  });

  it('clears the old pool ratio immediately when chain/verse scope changes', async () => {
    const { result, rerender } = renderHook((props) => usePoolLiveRatio(props), {
      initialProps: baseProps,
    });
    await waitFor(() => expect(result.current.ratio).toBe(2));

    // New scope: the fresh read has not landed yet (pending RPC).
    M.quote = () => new Promise(() => undefined);
    rerender({ ...baseProps, chainId: 8453, verseId: '2' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.ratio).toBeNull();
    expect(result.current.pending).toBe(true);
  });
});
