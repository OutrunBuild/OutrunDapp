// @vitest-environment jsdom
// Repro for b37-7: a failed quote after the LP amount changes must not serve the previous
// amount's quote (the dialog falls back to its reference ratio on quote=null).
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  quote: vi.fn(),
}));

vi.mock('@/lib/web3/execution-reads', () => ({
  resolveBrowserVerseSession: async () => ({
    reader: {},
    contracts: { MemeverseSwapRouter: '0x0000000000000000000000000000000000000001' },
    verse: { pol: '0x0000000000000000000000000000000000000002' },
  }),
  resolvePoolTokens: async () => ({
    base: '0x0000000000000000000000000000000000000003',
    quote: '0x0000000000000000000000000000000000000004',
  }),
  readStaticCall: async () => '0x0000000000000000000000000000000000000005',
  readLiquidityQuote: H.quote,
}));

vi.mock('@/components/global/write-session', () => ({
  getTokenDecimals: async () => 18,
}));

import { usePoolRemoveQuote } from '../../components/verse/pool-remove-quote';

afterEach(() => {
  vi.useRealTimers();
  H.quote.mockReset();
});

describe('usePoolRemoveQuote stale quote', () => {
  it('does not keep the previous amount quote when the new read rejects', async () => {
    vi.useFakeTimers();
    H.quote.mockResolvedValueOnce({ amountA: 10n ** 18n, amountB: 2n * 10n ** 18n });
    const view = renderHook(
      ({ lpAmount }) =>
        usePoolRemoveQuote({
          poolId: 'main',
          verseId: '7',
          chainId: 421614,
          lpAmount,
          enabled: true,
        }),
      { initialProps: { lpAmount: '1' } },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(view.result.current.quote).toEqual({ base: 1, quote: 2, ratio: 2 });

    // The amount moves to 10 and the router read fails (transient RPC failure). The 1-LP
    // quote is stale for 10 LP; the hook must clear it so the dialog shows its reference
    // ratio for the typed amount (spec: 读失败回退).
    H.quote.mockRejectedValueOnce(new Error('rpc down'));
    view.rerender({ lpAmount: '10' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(view.result.current.quote).toBeNull();
  });

  it('does not keep the previous quote when the poolId changes and the new read rejects', async () => {
    vi.useFakeTimers();
    H.quote.mockResolvedValueOnce({ amountA: 10n ** 18n, amountB: 2n * 10n ** 18n });
    const view = renderHook(
      ({ poolId }) =>
        usePoolRemoveQuote({ poolId, verseId: '7', chainId: 421614, lpAmount: '1', enabled: true }),
      { initialProps: { poolId: 'main' } },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(view.result.current.quote).toEqual({ base: 1, quote: 2, ratio: 2 });

    H.quote.mockRejectedValueOnce(new Error('rpc down'));
    view.rerender({ poolId: 'pol-uasset' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(view.result.current.quote).toBeNull();
  });

  it('does not keep the previous context quote when the new pool/verse read rejects', async () => {
    vi.useFakeTimers();
    H.quote.mockResolvedValueOnce({ amountA: 10n ** 18n, amountB: 2n * 10n ** 18n });
    const view = renderHook(
      ({ verseId }) =>
        usePoolRemoveQuote({
          poolId: 'main',
          verseId,
          chainId: 421614,
          lpAmount: '1',
          enabled: true,
        }),
      { initialProps: { verseId: '7' } },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(view.result.current.quote).toEqual({ base: 1, quote: 2, ratio: 2 });

    // Chain/verse/pool switch changes `read` and reruns the effect; a failed read for the new
    // context must not keep serving the previous context's quote.
    H.quote.mockRejectedValueOnce(new Error('rpc down'));
    view.rerender({ verseId: '8' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(view.result.current.quote).toBeNull();
  });
});
