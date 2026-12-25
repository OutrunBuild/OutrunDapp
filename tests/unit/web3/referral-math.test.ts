import { describe, expect, it } from 'vitest';
import { decodeFunctionData } from 'viem';

import { referralRegistryAbi } from '@/lib/web3/abis';
import {
  encodeReferralHookData,
  formatBpsPercent,
  referralEpochOf,
  referralSplitBps,
  referralTierForActive,
} from '@/lib/web3/referral-math';
import { referralClaimRebateCall, referralSetDiscountBpsCall } from '@/lib/web3/session-actions';

const REGISTRY = '0x3A2f147f1e69422cb36e6e8Afcc620EaaDC52c80' as const;
const UUSD = '0x0C59169421884871504b7Ce14bDde58fc89b0540' as const;
const USER = '0x1111111111111111111111111111111111111111' as const;

describe('referral tier & split math', () => {
  it('maps active referee counts to T1/T2/T3', () => {
    expect(referralTierForActive(0)).toBe(1);
    expect(referralTierForActive(14)).toBe(1);
    expect(referralTierForActive(15)).toBe(2);
    expect(referralTierForActive(49)).toBe(2);
    expect(referralTierForActive(50)).toBe(3);
  });

  it('clamps stored discount settings into each tier range', () => {
    // T1: carve 500, discount [0, 500]
    expect(referralSplitBps(1, 0)).toMatchObject({
      tier: 1,
      rebateBps: 500,
      discountBps: 0,
      treasuryBps: 3000,
    });
    expect(referralSplitBps(1, 900)).toMatchObject({
      tier: 1,
      rebateBps: 0,
      discountBps: 500,
      treasuryBps: 3000,
    });
    // T2: carve 1000, discount [250, 750]
    expect(referralSplitBps(2, 0)).toMatchObject({
      tier: 2,
      rebateBps: 750,
      discountBps: 250,
      treasuryBps: 2500,
    });
    expect(referralSplitBps(2, 900)).toMatchObject({
      tier: 2,
      rebateBps: 250,
      discountBps: 750,
      treasuryBps: 2500,
    });
    // T3: carve 1500, discount [500, 1000]
    expect(referralSplitBps(3, 100)).toMatchObject({
      tier: 3,
      rebateBps: 1000,
      discountBps: 500,
      treasuryBps: 2000,
    });
    expect(referralSplitBps(3, 1500)).toMatchObject({
      tier: 3,
      rebateBps: 500,
      discountBps: 1000,
      treasuryBps: 2000,
    });
  });

  it('computes 30-day epochs and formats bps percents', () => {
    expect(referralEpochOf(0, 1000)).toBe(0);
    expect(referralEpochOf(1000, 1000 + 30 * 86400 * 2 + 5)).toBe(2);
    expect(formatBpsPercent(0)).toBe('0%');
    expect(formatBpsPercent(250)).toBe('2.5%');
    expect(formatBpsPercent(1000)).toBe('10%');
  });

  it('encodes v1 hookData envelope and omits zero/empty referrer', () => {
    expect(encodeReferralHookData(null)).toBe('0x');
    expect(encodeReferralHookData('0x0000000000000000000000000000000000000000')).toBe('0x');
    expect(encodeReferralHookData(USER)).toBe('0x011111111111111111111111111111111111111111');
  });

  it('builds direct call payloads for claimRebate and setReferrerDiscountBps', () => {
    const claim = referralClaimRebateCall(REGISTRY, UUSD, USER);
    expect(claim.target).toBe(REGISTRY);
    expect(claim.value).toBe(0n);
    expect(decodeFunctionData({ abi: referralRegistryAbi, data: claim.callData })).toEqual({
      functionName: 'claimRebate',
      args: [UUSD, USER],
    });

    const split = referralSetDiscountBpsCall(REGISTRY, 250);
    expect(split.target).toBe(REGISTRY);
    expect(split.value).toBe(0n);
    expect(decodeFunctionData({ abi: referralRegistryAbi, data: split.callData })).toEqual({
      functionName: 'setReferrerDiscountBps',
      args: [250],
    });
  });
});
