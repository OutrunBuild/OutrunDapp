// Pure referral tier and split math mirroring Memeverse/src/referral/libraries/ReferralMath.sol,
// plus the v1 hookData envelope encoder (0x01 || bytes20(referrer)).
import { isAddress, type Hex } from 'viem';

export const REFERRAL_EPOCH_DURATION_S = 30 * 24 * 60 * 60;
export const REFERRAL_REBATE_WINDOW_DAYS = 730;
export const REFERRAL_DISCOUNT_WINDOW_DAYS = 365;
export const REFERRAL_MAX_DISCOUNT_BPS = 1_500;
export const REFERRAL_LP_SHARE_BPS = 6_500;
export const REFERRAL_PROTOCOL_GROSS_BPS = 3_500;
export const REFERRAL_HOOK_DATA_VERSION = '01';

export type ReferralTier = 1 | 2 | 3;

export type ReferralTierTerms = {
  tier: ReferralTier;
  minActive: number;
  nextTierMinActive: number | null;
  /** Total give-away carved from the protocol's 3500 bps share (in bps of total swap fee) */
  carveBps: number;
  discountFloorBps: number;
  minRebateBps: number;
  maxDiscountBps: number;
  /** Remaining treasury share in bps of total swap fee (3500 - carveBps) */
  treasuryBps: number;
};

export const REFERRAL_TIERS: readonly ReferralTierTerms[] = [
  {
    tier: 1,
    minActive: 0,
    nextTierMinActive: 15,
    carveBps: 500,
    discountFloorBps: 0,
    minRebateBps: 0,
    maxDiscountBps: 500,
    treasuryBps: 3_000,
  },
  {
    tier: 2,
    minActive: 15,
    nextTierMinActive: 50,
    carveBps: 1_000,
    discountFloorBps: 250,
    minRebateBps: 250,
    maxDiscountBps: 750,
    treasuryBps: 2_500,
  },
  {
    tier: 3,
    minActive: 50,
    nextTierMinActive: null,
    carveBps: 1_500,
    discountFloorBps: 500,
    minRebateBps: 500,
    maxDiscountBps: 1_000,
    treasuryBps: 2_000,
  },
] as const;

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export function normalizeReferralTier(raw: number | bigint): ReferralTier {
  const n = Number(raw);
  if (n === 3) return 3;
  if (n === 2) return 2;
  return 1;
}

export function referralEpochOf(epochStartSec: number, nowSec: number): number {
  if (epochStartSec <= 0 || nowSec < epochStartSec) return 0;
  return Math.floor((nowSec - epochStartSec) / REFERRAL_EPOCH_DURATION_S);
}

export function referralTierForActive(active: number): ReferralTier {
  if (active >= 50) return 3;
  if (active >= 15) return 2;
  return 1;
}

export function referralTierTerms(tier: number): ReferralTierTerms {
  if (tier === 3) return REFERRAL_TIERS[2]!;
  if (tier === 2) return REFERRAL_TIERS[1]!;
  return REFERRAL_TIERS[0]!;
}

export type ReferralSplitBps = {
  tier: ReferralTier;
  carveBps: number;
  rebateBps: number;
  discountBps: number;
  treasuryBps: number;
  lpBps: number;
};

/** Clamps a stored discount setting into the tier's effective range without rewriting it. */
export function referralSplitBps(tier: number, settingBps: number): ReferralSplitBps {
  const terms = referralTierTerms(tier);
  const clampedSetting = Math.max(0, Math.min(REFERRAL_MAX_DISCOUNT_BPS, Math.trunc(settingBps)));
  let discountBps = clampedSetting;
  if (discountBps < terms.discountFloorBps) {
    discountBps = terms.discountFloorBps;
  } else if (discountBps > terms.maxDiscountBps) {
    discountBps = terms.maxDiscountBps;
  }
  return {
    tier: terms.tier,
    carveBps: terms.carveBps,
    rebateBps: terms.carveBps - discountBps,
    discountBps,
    treasuryBps: terms.treasuryBps,
    lpBps: REFERRAL_LP_SHARE_BPS,
  };
}

/** Formats bps of total swap fee as percentage (e.g. 250 -> "2.5%", 500 -> "5%"). */
export function formatBpsPercent(bps: number): string {
  const pct = bps / 100;
  return `${Number.isInteger(pct) ? pct.toString() : pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

/**
 * Encodes a referrer address into the hook's v1 hookData envelope (`0x01 || bytes20(referrer)`).
 * Empty / zero address encodes as `'0x'` (no referrer).
 */
export function encodeReferralHookData(referrer: string | null | undefined): Hex {
  if (!referrer) return '0x';
  const trimmed = referrer.trim();
  if (!isAddress(trimmed) || trimmed.toLowerCase() === ZERO_ADDRESS) return '0x';
  return `0x${REFERRAL_HOOK_DATA_VERSION}${trimmed.slice(2).toLowerCase()}` as Hex;
}
