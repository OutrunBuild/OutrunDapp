// Live flash quote reads: three chained quoteSwap calls for uAsset mode, one for
// POL mode, one slippage application on the user's final amount, the limit derivation that
// must follow PT/POL ordering instead of a hardcoded bound, and the flash-leg limit derivation
// follows the same rule.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import { MAX_SQRT_PRICE_X96, MIN_SQRT_PRICE_X96 } from '../../lib/web3/session-actions';
import { readPoolKey } from '../../lib/web3/execution-reads';

const state = vi.hoisted(() => ({
  quotes: [] as Array<{ input: bigint; output: bigint }>,
  calls: [] as Array<{
    zeroForOne: boolean;
    amountSpecified: bigint;
    sqrtPriceLimitX96: bigint;
  }>,
}));

vi.mock('../../lib/web3/execution-reads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/web3/execution-reads')>();
  return {
    ...actual,
    readPoolKey: vi.fn(async () => ({
      currency0: '0x0000000000000000000000000000000000000001' as Hex,
      currency1: '0x0000000000000000000000000000000000000002' as Hex,
      fee: 8388608,
      tickSpacing: 200,
      hooks: '0x0000000000000000000000000000000000000003' as Hex,
    })),
    readSwapQuote: vi.fn(
      async (
        _reader: unknown,
        _router: unknown,
        _key: unknown,
        params: { zeroForOne: boolean; amountSpecified: bigint; sqrtPriceLimitX96: bigint },
      ) => {
        state.calls.push(params);
        const next = state.quotes.shift();
        if (!next) throw new Error('unexpected quote read');
        return {
          feeBps: 30n,
          estimatedUserInputAmount: next.input,
          estimatedUserOutputAmount: next.output,
          estimatedProtocolFeeAmount: 0n,
          estimatedLpFeeAmount: 0n,
          protocolFeeOnInput: true,
        };
      },
    ),
  };
});

const { readFlashQuote } = await import('../../components/verse/pol-flash-quote');

const base = {
  reader: {} as never,
  router: '0x00000000000000000000000000000000000000a2' as Hex,
  verseId: 1n,
  slippageBps: 50,
  eoa: '0x00000000000000000000000000000000000000a4' as Hex,
};

const tokens = (pt: Hex, pol: Hex, uAsset: Hex) => ({ pt, yt: '0xaa' as Hex, pol, uAsset });

describe('readFlashQuote', () => {
  beforeEach(() => {
    state.quotes.length = 0;
    state.calls.length = 0;
    vi.mocked(readPoolKey).mockClear();
  });

  it('POL buy prices the flash leg with the PT-order limit', async () => {
    // pt > pol -> PT is currency1 -> buy is one-for-zero (limit MAX-1)
    state.quotes.push({ input: 1000n, output: 900n });
    const { quote } = await readFlashQuote({
      ...base,
      mode: 'buy',
      asset: 'pol',
      ytAmount: 1000n,
      tokens: tokens(
        '0x0000000000000000000000000000000000000009' as Hex,
        '0x0000000000000000000000000000000000000002' as Hex,
        '0x0000000000000000000000000000000000000005' as Hex,
      ),
    });
    expect(quote?.polCost).toBe(100n);
    expect(quote?.maxPolIn).toBe(101n);
    expect(state.calls[0]).toEqual({
      zeroForOne: false,
      amountSpecified: -1000n,
      sqrtPriceLimitX96: MAX_SQRT_PRICE_X96 - 1n,
    });
  });

  it('flips the flash direction and limit when PT < POL', async () => {
    state.quotes.push({ input: 1000n, output: 900n });
    const { quote } = await readFlashQuote({
      ...base,
      mode: 'buy',
      asset: 'pol',
      ytAmount: 1000n,
      tokens: tokens(
        '0x0000000000000000000000000000000000000001' as Hex,
        '0x0000000000000000000000000000000000000002' as Hex,
        '0x0000000000000000000000000000000000000005' as Hex,
      ),
    });
    expect(quote?.flashZeroForOne).toBe(true);
    expect(state.calls[0]!.sqrtPriceLimitX96).toBe(MIN_SQRT_PRICE_X96 + 1n);
  });

  it('uAsset buy: exact-out base, exact-in slipped budget, one slip', async () => {
    state.quotes.push(
      { input: 1000n, output: 900n }, // flash: R = 900, C = 100
      { input: 200n, output: 100n }, // wrapper exact-out POL=100 -> uAssetIn = 200
      { input: 201n, output: 101n }, // wrapper exact-in uAssetMax=201 -> C_max = 101
    );
    const { quote, wrapperKey } = await readFlashQuote({
      ...base,
      mode: 'buy',
      asset: 'uasset',
      ytAmount: 1000n,
      tokens: tokens(
        '0x0000000000000000000000000000000000000003' as Hex,
        '0x0000000000000000000000000000000000000002' as Hex,
        '0x0000000000000000000000000000000000000001' as Hex,
      ),
    });
    expect(wrapperKey).not.toBeNull();
    expect(quote?.uAssetMax).toBe(201n);
    expect(quote?.polCost).toBe(100n);
    expect(quote?.maxPolIn).toBe(101n);
    expect(state.calls[1]).toMatchObject({ zeroForOne: true, amountSpecified: 100n });
    expect(state.calls[2]).toMatchObject({ zeroForOne: true, amountSpecified: -201n });
  });

  it('uAsset sell: exact-in base, exact-out slipped target, one slip', async () => {
    state.quotes.push(
      { input: 400n, output: 1000n }, // flash exact-out: q = 400 -> O = 600
      { input: 600n, output: 100n }, // wrapper exact-in POL=600 -> uAssetOut = 100
      { input: 597n, output: 99n }, // wrapper exact-out uAssetMin=99 -> P_req = 597
    );
    const { quote } = await readFlashQuote({
      ...base,
      mode: 'sell',
      asset: 'uasset',
      ytAmount: 1000n,
      tokens: tokens(
        '0x0000000000000000000000000000000000000003' as Hex,
        '0x0000000000000000000000000000000000000002' as Hex,
        '0x0000000000000000000000000000000000000001' as Hex,
      ),
    });
    expect(quote?.polOut).toBe(600n);
    expect(quote?.uAssetMin).toBe(99n);
    expect(quote?.minPolOut).toBe(597n);
    expect(state.calls[1]).toMatchObject({ amountSpecified: -600n });
    expect(state.calls[2]).toMatchObject({ amountSpecified: 99n });
  });

  it('re-reads the wrapper for every slippage value (no stale bound)', async () => {
    state.quotes.push(
      { input: 1000n, output: 900n }, // flash
      { input: 200n, output: 100n },
      { input: 201n, output: 101n },
    );
    await readFlashQuote({
      ...base,
      mode: 'buy',
      asset: 'uasset',
      ytAmount: 1000n,
      slippageBps: 50,
      tokens: tokens(
        '0x0000000000000000000000000000000000000003' as Hex,
        '0x0000000000000000000000000000000000000002' as Hex,
        '0x0000000000000000000000000000000000000001' as Hex,
      ),
    });
    const firstCalls = state.calls.length;

    state.quotes.push(
      { input: 1000n, output: 900n }, // flash
      { input: 200n, output: 100n },
      { input: 202n, output: 102n },
    );
    const { quote } = await readFlashQuote({
      ...base,
      mode: 'buy',
      asset: 'uasset',
      ytAmount: 1000n,
      slippageBps: 100,
      tokens: tokens(
        '0x0000000000000000000000000000000000000003' as Hex,
        '0x0000000000000000000000000000000000000002' as Hex,
        '0x0000000000000000000000000000000000000001' as Hex,
      ),
    });
    expect(state.calls.length).toBe(firstCalls * 2);
    expect(quote?.uAssetMax).toBe(202n);
    expect(state.calls.at(-1)).toMatchObject({ amountSpecified: -202n });
  });

  it('reuses the pair pool keys across repeated quotes on the same reader', async () => {
    const reader = {} as never;
    state.quotes.push(
      { input: 1000n, output: 900n },
      { input: 200n, output: 100n },
      { input: 201n, output: 101n },
      { input: 1000n, output: 900n },
      { input: 200n, output: 100n },
      { input: 201n, output: 101n },
    );
    const input = {
      ...base,
      reader,
      mode: 'buy' as const,
      asset: 'uasset' as const,
      ytAmount: 1000n,
      tokens: tokens(
        '0x0000000000000000000000000000000000000003' as Hex,
        '0x0000000000000000000000000000000000000002' as Hex,
        '0x0000000000000000000000000000000000000001' as Hex,
      ),
    };
    await readFlashQuote(input);
    await readFlashQuote(input);
    expect(vi.mocked(readPoolKey)).toHaveBeenCalledTimes(2);
  });
});
