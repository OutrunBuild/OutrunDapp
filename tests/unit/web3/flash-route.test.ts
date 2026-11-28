// Flash swap route math (design doc §3): the flash leg's cost/output identity, the quote
// assembly (one slippage application on the user's final amount) and the display legs. Pure
// bigint: no React, no RPC. A `null`/`0n` result means "not usable" — callers treat it as
// no-quote and never fall back to a sample price.
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, type Hex } from 'viem';

import type { SwapQuote } from '../../../components/global/execution-reads';
import { erc20ReadAbi, swapRouterAbi, ytFlashRouterAbi } from '../../../lib/web3/abis';
import {
  assembleFlashQuote,
  buildFlashRouteCalls,
  flashBuyCost,
  flashLegs,
  flashSellOut,
  isQuoteCurrent,
} from '../../../lib/web3/flash-route';
import { MAX_SQRT_PRICE_X96, MIN_SQRT_PRICE_X96 } from '../../../lib/web3/session-actions';

const q = (input: bigint, output: bigint, fee = 0n): SwapQuote => ({
  feeBps: 30n,
  estimatedUserInputAmount: input,
  estimatedUserOutputAmount: output,
  estimatedProtocolFeeAmount: fee,
  estimatedLpFeeAmount: 0n,
  protocolFeeOnInput: true,
});

describe('flash route math', () => {
  it('buy cost = yt - R and rejects non-positive/over-y R', () => {
    expect(flashBuyCost({ ytAmount: 1000n, polOut: 900n })).toBe(100n);
    expect(flashBuyCost({ ytAmount: 1000n, polOut: 0n })).toBe(0n);
    expect(flashBuyCost({ ytAmount: 1000n, polOut: 1000n })).toBe(0n);
    expect(flashBuyCost({ ytAmount: 1000n, polOut: 1001n })).toBe(0n);
  });

  it('sell out = yt - q and rejects non-positive/over-y q', () => {
    expect(flashSellOut({ ytAmount: 1000n, polIn: 400n })).toBe(600n);
    expect(flashSellOut({ ytAmount: 1000n, polIn: 0n })).toBe(0n);
    expect(flashSellOut({ ytAmount: 1000n, polIn: 1000n })).toBe(0n);
    expect(flashSellOut({ ytAmount: 1000n, polIn: 1001n })).toBe(0n);
  });
});

describe('assembleFlashQuote', () => {
  it('POL buy: cost and max-in', () => {
    const quote = assembleFlashQuote({
      mode: 'buy',
      asset: 'pol',
      ytAmount: 1000n,
      slippageBps: 50,
      flash: q(1000n, 900n),
      flashZeroForOne: true,
    });
    expect(quote?.polCost).toBe(100n);
    expect(quote?.maxPolIn).toBe(101n);
    expect(quote?.flashZeroForOne).toBe(true);
    expect(flashLegs({ mode: 'buy', asset: 'pol', quote: quote! })).toEqual({
      pay: { amount: 100n, symbol: 'pol' },
      receive: { amount: 1000n, symbol: 'yt' },
    });
  });

  it('uAsset buy: one slip on uAssetMax, C_max straight from the wrapper quote', () => {
    const quote = assembleFlashQuote({
      mode: 'buy',
      asset: 'uasset',
      ytAmount: 1000n,
      slippageBps: 50,
      flash: q(1000n, 900n),
      wrapperBase: 200n,
      wrapper: q(201n, 101n),
      flashZeroForOne: false,
      wrapperZeroForOne: true,
    });
    expect(quote?.uAssetIn).toBe(200n);
    expect(quote?.uAssetMax).toBe(201n);
    expect(quote?.polCost).toBe(100n);
    expect(quote?.maxPolIn).toBe(101n);
    expect(quote?.wrapperZeroForOne).toBe(true);
    expect(flashLegs({ mode: 'buy', asset: 'uasset', quote: quote! }).pay).toEqual({
      amount: 201n,
      symbol: 'uasset',
    });
  });

  it('uAsset sell: one slip on uAssetMin, P_req straight from the wrapper quote', () => {
    const quote = assembleFlashQuote({
      mode: 'sell',
      asset: 'uasset',
      ytAmount: 1000n,
      slippageBps: 50,
      flash: q(400n, 1000n),
      wrapperBase: 100n,
      wrapper: q(597n, 99n),
      flashZeroForOne: false,
      wrapperZeroForOne: true,
    });
    expect(quote?.uAssetOut).toBe(100n);
    expect(quote?.uAssetMin).toBe(99n);
    expect(quote?.polOut).toBe(600n);
    expect(quote?.minPolOut).toBe(597n);
    expect(quote?.input).toEqual({ ytAmount: 1000n, slippageBps: 50 });
    expect(flashLegs({ mode: 'sell', asset: 'uasset', quote: quote! }).receive).toEqual({
      amount: 99n,
      symbol: 'uasset',
    });
  });

  it('returns null when the flash leg is not usable', () => {
    expect(
      assembleFlashQuote({
        mode: 'buy',
        asset: 'pol',
        ytAmount: 1000n,
        slippageBps: 50,
        flash: q(1000n, 1000n),
        flashZeroForOne: true,
      }),
    ).toBeNull();
  });

  it('returns null when the uAsset mode is missing its wrapper quote', () => {
    expect(
      assembleFlashQuote({
        mode: 'buy',
        asset: 'uasset',
        ytAmount: 1000n,
        slippageBps: 50,
        flash: q(1000n, 900n),
        flashZeroForOne: false,
      }),
    ).toBeNull();
  });
});

describe('isQuoteCurrent', () => {
  const quote = assembleFlashQuote({
    mode: 'buy',
    asset: 'pol',
    ytAmount: 1000n,
    slippageBps: 50,
    flash: q(1000n, 900n),
    flashZeroForOne: true,
  })!;

  it('accepts the exact input identity', () => {
    expect(
      isQuoteCurrent(quote, { mode: 'buy', asset: 'pol', ytAmount: 1000n, slippageBps: 50 }),
    ).toBe(true);
  });

  it('rejects a mode, asset, slippage or amount switch', () => {
    expect(
      isQuoteCurrent(quote, { mode: 'sell', asset: 'pol', ytAmount: 1000n, slippageBps: 50 }),
    ).toBe(false);
    expect(
      isQuoteCurrent(quote, { mode: 'buy', asset: 'uasset', ytAmount: 1000n, slippageBps: 50 }),
    ).toBe(false);
    expect(
      isQuoteCurrent(quote, { mode: 'buy', asset: 'pol', ytAmount: 1000n, slippageBps: 100 }),
    ).toBe(false);
    expect(
      isQuoteCurrent(quote, { mode: 'buy', asset: 'pol', ytAmount: 2000n, slippageBps: 50 }),
    ).toBe(false);
  });
});

describe('buildFlashRouteCalls', () => {
  const base = {
    router: '0x00000000000000000000000000000000000000a2' as Hex,
    flashRouter: '0x00000000000000000000000000000000000000a3' as Hex,
    account: '0x00000000000000000000000000000000000000a4' as Hex,
    verseId: 1n,
    yt: '0x00000000000000000000000000000000000000b2' as Hex,
    pol: '0x00000000000000000000000000000000000000b3' as Hex,
    uAsset: '0x00000000000000000000000000000000000000b4' as Hex,
    deadline: 1_800_000_000n,
    wrapperKey: {
      currency0: '0x00000000000000000000000000000000000000b4' as Hex,
      currency1: '0x00000000000000000000000000000000000000b3' as Hex,
      fee: 8388608,
      tickSpacing: 200,
      hooks: '0x00000000000000000000000000000000000000a1' as Hex,
    },
  };

  it('POL buy: approve -> flash -> reset with the direction-owned limit', () => {
    const quote = assembleFlashQuote({
      mode: 'buy',
      asset: 'pol',
      ytAmount: 1000n,
      slippageBps: 50,
      flash: q(1000n, 900n),
      flashZeroForOne: false,
    })!;
    const route = buildFlashRouteCalls({ ...base, asset: 'pol', quote });
    expect(route.approvals.map((c) => c.target)).toEqual([base.pol]);
    expect(route.sessionActions).toEqual([]);
    expect(route.postSessionActions).toEqual([]);
    expect(route.action.target).toBe(base.flashRouter);
    expect(route.postActions.map((c) => c.target)).toEqual([base.pol]);
    const flash = decodeFunctionData({ abi: ytFlashRouterAbi, data: route.action.callData });
    expect(flash.args?.[1]).toBe(1000n);
    expect(flash.args?.[2]).toBe(101n);
    expect(flash.args?.[3]).toBe(MAX_SQRT_PRICE_X96 - 1n);
    expect(flash.args?.[6]).toBe('0x0000000000000000000000000000000000000000');
  });

  it('flips the flash limit when PT < POL (never hardcoded)', () => {
    const quote = assembleFlashQuote({
      mode: 'buy',
      asset: 'pol',
      ytAmount: 1000n,
      slippageBps: 50,
      flash: q(1000n, 900n),
      flashZeroForOne: true,
    })!;
    const route = buildFlashRouteCalls({ ...base, asset: 'pol', quote });
    const flash = decodeFunctionData({ abi: ytFlashRouterAbi, data: route.action.callData });
    expect(flash.args?.[3]).toBe(MIN_SQRT_PRICE_X96 + 1n);
  });

  it('uAsset buy: wrapper exact-in inside the session, floor is polCost', () => {
    const quote = assembleFlashQuote({
      mode: 'buy',
      asset: 'uasset',
      ytAmount: 1000n,
      slippageBps: 50,
      flash: q(1000n, 900n),
      wrapperBase: 200n,
      wrapper: q(201n, 101n),
      flashZeroForOne: false,
      wrapperZeroForOne: true,
    })!;
    const route = buildFlashRouteCalls({ ...base, asset: 'uasset', quote });
    expect(route.sessionActions).toHaveLength(1);
    expect(route.postSessionActions).toEqual([]);
    const wrapper = decodeFunctionData({
      abi: swapRouterAbi,
      data: route.sessionActions[0]!.callData,
    });
    expect(wrapper.functionName).toBe('swap');
    expect(wrapper.args?.[1]).toMatchObject({
      zeroForOne: true,
      amountSpecified: -201n,
      sqrtPriceLimitX96: MIN_SQRT_PRICE_X96 + 1n,
    });
    expect(wrapper.args?.[4]).toBe(100n);
    expect(wrapper.args?.[5]).toBe(0n);
    const approveAmounts = route.approvals.map(
      (c) => decodeFunctionData({ abi: erc20ReadAbi, data: c.callData }).args?.[1],
    );
    expect(approveAmounts).toEqual([201n, 101n]);
  });

  it('uAsset sell: wrapper exact-out after the flash, three values agree', () => {
    const quote = assembleFlashQuote({
      mode: 'sell',
      asset: 'uasset',
      ytAmount: 1000n,
      slippageBps: 50,
      flash: q(400n, 1000n),
      wrapperBase: 100n,
      wrapper: q(597n, 99n),
      flashZeroForOne: false,
      wrapperZeroForOne: true,
    })!;
    const route = buildFlashRouteCalls({ ...base, asset: 'uasset', quote });
    expect(route.sessionActions).toEqual([]);
    expect(route.postSessionActions).toHaveLength(1);
    const wrapper = decodeFunctionData({
      abi: swapRouterAbi,
      data: route.postSessionActions[0]!.callData,
    });
    expect(wrapper.args?.[1]).toMatchObject({ zeroForOne: true, amountSpecified: 99n });
    expect(wrapper.args?.[4]).toBe(99n);
    expect(wrapper.args?.[5]).toBe(597n);
    const polApprove = route.approvals.find((c) => c.target === base.pol);
    expect(decodeFunctionData({ abi: erc20ReadAbi, data: polApprove!.callData }).args?.[1]).toBe(
      597n,
    );
  });

  it('passes a supplied referrer through to the flash leg only', () => {
    const quote = assembleFlashQuote({
      mode: 'buy',
      asset: 'pol',
      ytAmount: 1000n,
      slippageBps: 50,
      flash: q(1000n, 900n),
      flashZeroForOne: false,
    })!;
    const referrer = '0x00000000000000000000000000000000000000c9' as Hex;
    const route = buildFlashRouteCalls({ ...base, asset: 'pol', quote, referrer });
    const flash = decodeFunctionData({ abi: ytFlashRouterAbi, data: route.action.callData });
    expect(String(flash.args?.[6]).toLowerCase()).toBe(referrer.toLowerCase());
  });

  it('throws instead of emitting a malformed uAsset batch', () => {
    const quote = assembleFlashQuote({
      mode: 'sell',
      asset: 'uasset',
      ytAmount: 1000n,
      slippageBps: 50,
      flash: q(400n, 1000n),
      wrapperBase: 100n,
      wrapper: q(597n, 99n),
      flashZeroForOne: false,
      wrapperZeroForOne: true,
    })!;
    const broken = { ...quote, wrapperZeroForOne: undefined };
    expect(() => buildFlashRouteCalls({ ...base, asset: 'uasset', quote: broken })).toThrow(
      'malformed flash quote',
    );
  });
});
