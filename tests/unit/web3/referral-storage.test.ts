// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { decodeFunctionData, zeroAddress, type Hex } from 'viem';

import { swapRouterAbi } from '@/lib/web3/abis';
import { encodeReferralHookData } from '@/lib/web3/referral-math';
import {
  REFERRAL_STORAGE_KEY,
  buildReferralUrl,
  captureReferrerFromUrl,
  clearStoredReferrer,
  extractReferrerFromLocation,
  getStoredReferrer,
  parseReferrerParam,
} from '@/lib/web3/referral-storage';
import { buildSwapPlan } from '@/components/verse/swap-plan';
import type { SwapQuoteContext } from '@/components/verse/swap-live-quote';

const REFERRER = '0x1111111111111111111111111111111111111111' as Hex;
const OTHER_REFERRER = '0x9999999999999999999999999999999999999999' as Hex;
const TRADER = '0x2222222222222222222222222222222222222222' as Hex;

describe('referral-storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('validates candidate addresses and rejects zero address or garbage', () => {
    expect(parseReferrerParam(REFERRER)).toBe(REFERRER);
    expect(parseReferrerParam(zeroAddress)).toBeNull();
    expect(parseReferrerParam('not-an-address')).toBeNull();
    expect(parseReferrerParam('')).toBeNull();
  });

  it('extracts referrer from ?ref= query or /ref/<address> path', () => {
    expect(extractReferrerFromLocation(`?foo=1&ref=${REFERRER}`)).toBe(REFERRER);
    expect(extractReferrerFromLocation('', `/ref/${REFERRER}`)).toBe(REFERRER);
    expect(extractReferrerFromLocation(`?ref=${zeroAddress}`)).toBeNull();
  });

  it('persists captured referrer and excludes self-referral', () => {
    expect(captureReferrerFromUrl(`?ref=${REFERRER}`)).toBe(REFERRER);
    expect(window.localStorage.getItem(REFERRAL_STORAGE_KEY)).toBe(REFERRER);
    expect(getStoredReferrer(TRADER)).toBe(REFERRER);
    expect(getStoredReferrer(REFERRER)).toBeNull();
    expect(getStoredReferrer(REFERRER.toLowerCase())).toBeNull();
  });

  it('uses first-touch capture by default and allows explicit overwrite or clear', () => {
    expect(captureReferrerFromUrl(`?ref=${REFERRER}`)).toBe(REFERRER);
    expect(captureReferrerFromUrl(`?ref=${OTHER_REFERRER}`)).toBe(REFERRER);
    expect(getStoredReferrer(TRADER)).toBe(REFERRER);
    expect(captureReferrerFromUrl(`?ref=${OTHER_REFERRER}`, '', { overwrite: true })).toBe(
      OTHER_REFERRER,
    );
    expect(getStoredReferrer(TRADER)).toBe(OTHER_REFERRER);
    clearStoredReferrer();
    expect(getStoredReferrer(TRADER)).toBeNull();
  });

  it('builds shareable referral URLs preserving existing params', () => {
    expect(buildReferralUrl('https://outrun.network/', REFERRER)).toBe(
      `https://outrun.network/?ref=${REFERRER}`,
    );
    expect(buildReferralUrl('https://outrun.network/memeverse/1?tab=swap', REFERRER)).toBe(
      `https://outrun.network/memeverse/1?tab=swap&ref=${REFERRER}`,
    );
  });

  it('forwards referral hookData through buildSwapPlan into router calldata', () => {
    const router = '0x3333333333333333333333333333333333333333' as Hex;
    const tokenIn = '0x4444444444444444444444444444444444444444' as Hex;
    const tokenOut = '0x5555555555555555555555555555555555555555' as Hex;
    const hook = '0x6666666666666666666666666666666666666666' as Hex;
    const ctx = {
      chainId: 11155111,
      verseId: '1',
      reader: {} as SwapQuoteContext['reader'],
      router,
      hook,
      kernel: router,
      manifestVersion: 'v1-rc6',
      tokenIn,
      tokenOut,
      key: {
        currency0: tokenIn,
        currency1: tokenOut,
        fee: 0x800000,
        tickSpacing: 60,
        hooks: hook,
      },
      zeroForOne: true,
      decimalsIn: 18,
      decimalsOut: 18,
      cardDecimalsIn: 18,
      cardDecimalsOut: 18,
      amountIn: 10n ** 18n,
      amount: '1',
    } satisfies SwapQuoteContext;

    const hookData = encodeReferralHookData(REFERRER);
    const plan = buildSwapPlan({
      ctx,
      minOut: 1n,
      minUAssetOut: 0n,
      amountIn: 10n ** 18n,
      uAssetIn: 0n,
      deadline: 1_900_000_000n,
      eoa: TRADER,
      allowances: [10n ** 18n],
      hookData,
    });

    const decoded = decodeFunctionData({ abi: swapRouterAbi, data: plan.action.callData });
    expect(decoded.functionName).toBe('swap');
    expect(decoded.args?.[6]).toBe(hookData);
  });
});
