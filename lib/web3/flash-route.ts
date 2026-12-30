// Flash swap route (design doc §3): POL↔YT through the PT/POL pool, optionally wrapped by a
// POL/uAsset swap so the user pays or receives uAsset. Pure bigint math and call construction;
// no React, no RPC. A `0n` / `null` result means "not usable" — callers treat it as no-quote and
// never fall back to a sample price.
import { encodeFunctionData, type Hex } from 'viem';

import { swapRouterAbi } from './abis/swap-router';
import { slipDown, slipUp } from './base-units';
import type { BatchExecution } from './kernel';
import type { SwapQuote } from './execution-reads';
import {
  approvalCall,
  flashPolToYtCall,
  flashYtToPolCall,
  limitForDirection,
  type PoolKey,
} from './session-actions';

export type FlashMode = 'buy' | 'sell';
export type FlashAsset = 'uasset' | 'pol';

/** The quote fields this route consumes, taken from the canonical quote type so the two cannot
 *  drift apart. */
export type FlashSwapQuote = Pick<
  SwapQuote,
  'feeBps' | 'estimatedUserInputAmount' | 'estimatedUserOutputAmount'
>;

/** Flash buy cost: the POL the user actually pays (`y − R`, MemeverseYTFlashSwapRouter:222).
 *  `0n` when the AMM leg produced nothing or covered the whole YT amount. */
export function flashBuyCost(input: { ytAmount: bigint; polOut: bigint }): bigint {
  if (input.polOut <= 0n || input.polOut >= input.ytAmount) return 0n;
  return input.ytAmount - input.polOut;
}

/** Flash sell output: the POL the user receives (`y − q`, MemeverseYTFlashSwapRouter:297).
 *  `0n` when the AMM leg consumed nothing or the whole YT amount. */
export function flashSellOut(input: { ytAmount: bigint; polIn: bigint }): bigint {
  if (input.polIn <= 0n || input.polIn >= input.ytAmount) return 0n;
  return input.ytAmount - input.polIn;
}

export type FlashQuote = {
  mode: FlashMode;
  asset: FlashAsset;
  /** Identity of the inputs this quote was built from; display/click must match it or it is stale. */
  input: { ytAmount: bigint; slippageBps: number };
  /** Flash leg base value: buy C, sell O (both modes). */
  polCost?: bigint;
  polOut?: bigint;
  /** Signed bound on the flash leg: POL mode slipUp(C) / slipDown(O); uAsset mode C_max / P_req. */
  maxPolIn?: bigint;
  minPolOut?: bigint;
  /** uAsset mode: the single slipped bound on the user-side amount. */
  uAssetMax?: bigint;
  uAssetMin?: bigint;
  /** Both auxiliary legs charge the same static base rate. */
  feeBps: bigint;
  /** Directions the quote was priced with; the call builder reuses them verbatim. */
  flashZeroForOne: boolean;
  wrapperZeroForOne?: boolean;
};

export type FlashLeg = { amount: bigint; symbol: 'yt' | 'uasset' | 'pol' };
export type FlashLegs = { pay: FlashLeg; receive: FlashLeg };

/**
 * Assemble the route quote from the flash leg plus (uAsset mode) the wrapper quotes.
 *
 * The user's slippage is applied exactly once, to the amount the user actually pays (buy) or
 * receives (sell); `wrapper.estimatedUserOutputAmount` / `estimatedUserInputAmount` are taken
 * verbatim as the other leg's exact requirement. `wrapperBase` is the pre-slippage user-side
 * amount (buy: exact-out POL=C cost; sell: exact-in POL=O output).
 */
export function assembleFlashQuote(input: {
  mode: FlashMode;
  asset: FlashAsset;
  ytAmount: bigint;
  slippageBps: number;
  flash: FlashSwapQuote;
  wrapperBase?: bigint;
  wrapper?: FlashSwapQuote;
  flashZeroForOne: boolean;
  wrapperZeroForOne?: boolean;
}): FlashQuote | null {
  const { mode, asset, ytAmount, slippageBps, flash } = input;
  const base = {
    mode,
    asset,
    input: { ytAmount, slippageBps },
    feeBps: flash.feeBps,
    flashZeroForOne: input.flashZeroForOne,
  };

  if (mode === 'buy') {
    const flashOutput = flash.estimatedUserOutputAmount;
    const cost = flashBuyCost({ ytAmount, polOut: flashOutput });
    if (cost === 0n) return null;

    if (asset === 'pol') {
      return {
        ...base,
        polCost: cost,
        maxPolIn: slipUp(cost, slippageBps),
      };
    }

    const { wrapperBase, wrapper } = input;
    if (wrapperBase == null || wrapperBase <= 0n || wrapper == null) return null;
    const uAssetMax = slipUp(wrapperBase, slippageBps);
    const cMax = wrapper.estimatedUserOutputAmount;
    if (uAssetMax === 0n || cMax === 0n) return null;
    return {
      ...base,
      polCost: cost,
      maxPolIn: cMax,
      uAssetMax,
      wrapperZeroForOne: input.wrapperZeroForOne,
    };
  }

  const flashInput = flash.estimatedUserInputAmount;
  const polOut = flashSellOut({ ytAmount, polIn: flashInput });
  if (polOut === 0n) return null;

  if (asset === 'pol') {
    return {
      ...base,
      polOut,
      minPolOut: slipDown(polOut, slippageBps),
    };
  }

  const { wrapperBase, wrapper } = input;
  if (wrapperBase == null || wrapperBase <= 0n || wrapper == null) return null;
  const uAssetMin = slipDown(wrapperBase, slippageBps);
  const pReq = wrapper.estimatedUserInputAmount;
  if (uAssetMin === 0n || pReq === 0n) return null;
  return {
    ...base,
    polOut,
    minPolOut: pReq,
    uAssetMin,
    wrapperZeroForOne: input.wrapperZeroForOne,
  };
}

/**
 * Whether `quote` was priced for exactly this route. The identity covers mode, asset, amount
 * and slippage: switching any of them invalidates the quote until the next read lands, so the
 * form never renders (or submits) a bound that belongs to a different route.
 */
export function isQuoteCurrent(
  quote: FlashQuote,
  input: { mode: FlashMode; asset: FlashAsset; ytAmount: bigint | null; slippageBps: number },
): boolean {
  if (quote.mode !== input.mode || quote.asset !== input.asset) return false;
  if (quote.input.slippageBps !== input.slippageBps) return false;
  return input.ytAmount == null || quote.input.ytAmount === input.ytAmount;
}

/** Display legs: buy = pay the chosen asset / receive YT; sell = pay YT / receive the chosen asset. */ export function flashLegs(input: {
  mode: FlashMode;
  asset: FlashAsset;
  quote: FlashQuote;
}): FlashLegs {
  const { mode, asset, quote } = input;
  if (mode === 'buy') {
    return {
      pay: {
        amount: asset === 'pol' ? (quote.polCost ?? 0n) : (quote.uAssetMax ?? 0n),
        symbol: asset,
      },
      receive: { amount: quote.input.ytAmount, symbol: 'yt' },
    };
  }
  return {
    pay: { amount: quote.input.ytAmount, symbol: 'yt' },
    receive: {
      amount: asset === 'pol' ? (quote.polOut ?? 0n) : (quote.uAssetMin ?? 0n),
      symbol: asset,
    },
  };
}

export type FlashRouteBatch = {
  approvals: BatchExecution[];
  sessionActions: BatchExecution[];
  action: BatchExecution;
  postSessionActions: BatchExecution[];
  postActions: BatchExecution[];
};

type FlashRouteBase = {
  /** MemeverseSwapRouter — the wrapper leg's target. */
  router: Hex;
  /** MemeverseYTFlashSwapRouter — the flash leg's target. */
  flashRouter: Hex;
  /** Executing account (= center.address = payer = recipient). */
  account: Hex;
  verseId: bigint;
  yt: Hex;
  pol: Hex;
  deadline: bigint;
  quote: FlashQuote;
  /** Pass-through referral address; the referral service owns the value. */
  referrer?: Hex;
};

export type FlashRouteInput =
  | (FlashRouteBase & { asset: 'pol' })
  | (FlashRouteBase & { asset: 'uasset'; uAsset: Hex; wrapperKey: PoolKey });

/** Wrapper-leg swap call (POL ↔ uAsset) shared by the buy and sell branches. */
function wrapperSwapCall(
  input: Extract<FlashRouteInput, { asset: 'uasset' }>,
  wrapperZeroForOne: boolean,
  amountSpecified: bigint,
  amountOutMinimum: bigint,
  amountInMaximum: bigint,
): BatchExecution {
  return {
    target: input.router,
    value: 0n,
    callData: encodeFunctionData({
      abi: swapRouterAbi,
      functionName: 'swap',
      args: [
        input.wrapperKey,
        {
          zeroForOne: wrapperZeroForOne,
          amountSpecified,
          sqrtPriceLimitX96: limitForDirection(wrapperZeroForOne),
        },
        input.account,
        input.deadline,
        amountOutMinimum,
        amountInMaximum,
        '0x',
      ],
    }),
  };
}

/**
 * Batch parts for one flash swap. The five segments feed `buildSessionWrite` verbatim:
 * approvals → begin → sessionActions → action → postSessionActions → end → postActions.
 *
 * Buy wraps before the flash (the wrapper funds the flash's POL cost); sell wraps after it
 * (the wrapper spends the flash's POL output) — hence the two different session slots.
 */
export function buildFlashRouteCalls(input: FlashRouteInput): FlashRouteBatch {
  const { quote } = input;
  const ytAmount = quote.input.ytAmount;
  const flashLimit = limitForDirection(quote.flashZeroForOne);
  const flashOpts = {
    verseId: input.verseId,
    sqrtPriceLimitX96: flashLimit,
    recipient: input.account,
    deadline: input.deadline,
    ...(input.referrer ? { referrer: input.referrer } : {}),
  };

  if (input.asset === 'pol') {
    if (quote.mode === 'buy') {
      const maxPolIn = quote.maxPolIn;
      if (maxPolIn == null || maxPolIn <= 0n) {
        throw new Error('outrun: malformed flash quote (POL buy)');
      }
      return {
        approvals: [approvalCall(input.pol, input.flashRouter, maxPolIn)],
        sessionActions: [],
        action: flashPolToYtCall(input.flashRouter, {
          ...flashOpts,
          exactYTOut: ytAmount,
          maxPOLIn: maxPolIn,
        }),
        postSessionActions: [],
        postActions: [approvalCall(input.pol, input.flashRouter, 0n)],
      };
    }
    const minPolOut = quote.minPolOut;
    if (minPolOut == null || minPolOut <= 0n) {
      throw new Error('outrun: malformed flash quote (POL sell)');
    }
    return {
      approvals: [approvalCall(input.yt, input.flashRouter, ytAmount)],
      sessionActions: [],
      action: flashYtToPolCall(input.flashRouter, {
        ...flashOpts,
        exactYTIn: ytAmount,
        minPOLOut: minPolOut,
      }),
      postSessionActions: [],
      postActions: [approvalCall(input.yt, input.flashRouter, 0n)],
    };
  }

  if (quote.mode === 'buy') {
    const { wrapperZeroForOne, uAssetMax, maxPolIn, polCost } = quote;
    if (wrapperZeroForOne == null || uAssetMax == null || maxPolIn == null || polCost == null) {
      throw new Error('outrun: malformed flash quote (uAsset buy)');
    }
    const wrapper = wrapperSwapCall(
      input,
      wrapperZeroForOne,
      -uAssetMax,
      // Intermediate hop floor is the base requirement, never the slipped cap.
      polCost,
      0n,
    );
    return {
      approvals: [
        approvalCall(input.uAsset, input.router, uAssetMax),
        approvalCall(input.pol, input.flashRouter, maxPolIn),
      ],
      sessionActions: [wrapper],
      action: flashPolToYtCall(input.flashRouter, {
        ...flashOpts,
        exactYTOut: ytAmount,
        maxPOLIn: maxPolIn,
      }),
      postSessionActions: [],
      postActions: [
        approvalCall(input.uAsset, input.router, 0n),
        approvalCall(input.pol, input.flashRouter, 0n),
      ],
    };
  }

  const { wrapperZeroForOne, uAssetMin, minPolOut: pReq } = quote;
  if (wrapperZeroForOne == null || uAssetMin == null || pReq == null) {
    throw new Error('outrun: malformed flash quote (uAsset sell)');
  }
  const wrapper = wrapperSwapCall(
    input,
    wrapperZeroForOne,
    uAssetMin,
    uAssetMin,
    // exact-out pulls the whole amountInMaximum up front, so it must equal the flash floor.
    pReq,
  );
  return {
    approvals: [
      approvalCall(input.yt, input.flashRouter, ytAmount),
      approvalCall(input.pol, input.router, pReq),
    ],
    sessionActions: [],
    action: flashYtToPolCall(input.flashRouter, {
      ...flashOpts,
      exactYTIn: ytAmount,
      minPOLOut: pReq,
    }),
    postSessionActions: [wrapper],
    postActions: [
      approvalCall(input.yt, input.flashRouter, 0n),
      approvalCall(input.pol, input.router, 0n),
    ],
  };
}
