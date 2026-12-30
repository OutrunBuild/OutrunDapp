// @vitest-environment jsdom
// usePoolMintQuote: a rejected poll or a chain/verse scope switch must not keep exposing
// another pool's quote to the Mint POL dialog's rate/output derivation.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const M = vi.hoisted(() => ({
  quote: (async () => ({ amountA: 2n * 10n ** 18n, amountB: 10n ** 18n })) as () => Promise<{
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
  readLiquidityQuote: async () => M.quote(),
}));

vi.mock('@/components/global/write-session', () => ({
  getTokenDecimals: async () => 18,
}));

import { usePoolMintQuote } from '@/components/verse/pool-mint-quote';

const baseProps = {
  verseId: '1',
  chainId: 421614,
  enabled: true,
};

beforeEach(() => {
  M.quote = async () => ({ amountA: 2n * 10n ** 18n, amountB: 10n ** 18n });
  Object.defineProperty(document, 'visibilityState', {
    value: 'visible',
    configurable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('usePoolMintQuote', () => {
  it('clears the landed quote when a poll read rejects', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => usePoolMintQuote(baseProps));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.quote?.ratio).toBe(2);

    M.quote = async () => {
      throw new Error('rpc down');
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(result.current.quote).toBeNull();
  });

  it('never exposes the previous chain/verse quote while the new scope read is in flight', async () => {
    const { result, rerender } = renderHook((props) => usePoolMintQuote(props), {
      initialProps: baseProps,
    });
    await waitFor(() => expect(result.current.quote?.ratio).toBe(2));

    M.quote = () => new Promise(() => undefined);
    rerender({ ...baseProps, chainId: 8453, verseId: '2' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.quote).toBeNull();
  });
});
