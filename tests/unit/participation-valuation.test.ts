// Valuation math for the locked participation card: null legs null only their own output,
// the USD total folds only priced legs (partial sums), and the leverage estimate floors at
// zero. All quantities are 18-decimal human units unless bigint-typed (contract raw).
import { describe, expect, it } from 'vitest';

import {
  auxLpShares,
  impliedYtPriceUAsset,
  leveragedLpShares,
  leveragedYtEntitlement,
  lpBurnValueUAsset,
  normalFeeEntitlement,
  participationTotalUsd,
  participationValueUAsset,
  settlementResidualEstimateUAsset,
  sumUsd,
  toUsd,
} from '../../components/portfolio/participation-valuation';
import type { ParticipationRow } from '@/lib/data/domain';

describe('normalFeeEntitlement', () => {
  const base = {
    userFund: 2_000_000_000_000_000_000n,
    totalNormalFunds: 10_000_000_000_000_000_000n,
    claimedUAssetFee: 10n,
    claimedPTFee: 5n,
  };

  it('entitlement × share first, then the absolute claimed amount comes off', () => {
    // entitled = 110 × 0.2 = 22; pending = 22 − 10 = 12 (claimed is absolute, not shared)
    expect(normalFeeEntitlement({ ...base, accUAssetFee: 110n, accPTFee: 205n })).toEqual({
      uAsset: 12n,
      pt: 36n,
    });
  });

  it('clamps past the entitled amount to zero instead of going negative', () => {
    expect(normalFeeEntitlement({ ...base, accUAssetFee: 5n, accPTFee: 205n })).toEqual({
      uAsset: 0n,
      pt: 36n,
    });
  });

  it('nulls on zero share or any unreadable leg (never a fabricated figure)', () => {
    expect(
      normalFeeEntitlement({ ...base, userFund: 0n, accUAssetFee: 110n, accPTFee: 205n }),
    ).toBeNull();
    expect(normalFeeEntitlement({ ...base, accUAssetFee: null, accPTFee: 205n })).toBeNull();
    expect(
      normalFeeEntitlement({ ...base, accUAssetFee: 110n, accPTFee: 205n, claimedPTFee: null }),
    ).toBeNull();
  });
});

describe('leveragedYtEntitlement', () => {
  const base = {
    totalLeveragedYT: 1_000_000n,
    totalLeveragedInterest: 4_000_000n,
    interestPaid: 1_000_000n,
    claimableState: true,
  };

  it('pro-ratas total leveraged YT by interest share', () => {
    expect(leveragedYtEntitlement({ ...base, claimed: false })).toBe(250_000n);
  });

  it('hides the slot once claimed and when the claim window is closed', () => {
    expect(leveragedYtEntitlement({ ...base, claimed: true })).toBeNull();
    expect(leveragedYtEntitlement({ ...base, claimed: false, claimableState: false })).toBeNull();
  });

  it('stays null while the claimed flag is unreadable (getLogs failure)', () => {
    expect(leveragedYtEntitlement({ ...base, claimed: null })).toBeNull();
  });

  it('nulls on zero totals or zero interest paid', () => {
    expect(leveragedYtEntitlement({ ...base, claimed: false, interestPaid: 0n })).toBeNull();
    expect(leveragedYtEntitlement({ ...base, claimed: false, totalLeveragedYT: null })).toBeNull();
  });
});

describe('auxLpShares / leveragedLpShares', () => {
  const auxLp: [bigint, bigint, bigint] = [10_000n, 20_000n, 30_000n];

  it('splits aux LP by genesis share (standard) and by debt share (leverage)', () => {
    expect(auxLpShares(auxLp, 3_000n, 10_000n)).toEqual([3_000n, 6_000n, 9_000n]);
    expect(leveragedLpShares(auxLp, 2_000n, 8_000n)).toEqual([2_000n, 4_000n, 6_000n]);
  });

  it('nulls on missing legs or zero shares', () => {
    expect(auxLpShares(null, 3_000n, 10_000n)).toBeNull();
    expect(auxLpShares(auxLp, 0n, 10_000n)).toBeNull();
    expect(leveragedLpShares(auxLp, null, 8_000n)).toBeNull();
    expect(leveragedLpShares(auxLp, 0n, 8_000n)).toBeNull();
  });
});

describe('lpBurnValueUAsset', () => {
  it('folds base leg at its price plus the quote leg at the quote-side price', () => {
    expect(lpBurnValueUAsset({ baseOut: 2, quoteOut: 5 }, 3, 1)).toBe(11);
  });

  it('prices the pt-pol pool quote leg at the POL market price', () => {
    expect(lpBurnValueUAsset({ baseOut: 1, quoteOut: 4 }, 2, 3)).toBe(14);
  });

  it('nulls on unpriced sides or a missing quote', () => {
    expect(lpBurnValueUAsset(null, 3, 1)).toBeNull();
    expect(lpBurnValueUAsset({ baseOut: 2, quoteOut: 5 }, null, 1)).toBeNull();
    expect(lpBurnValueUAsset({ baseOut: 2, quoteOut: 5 }, 0, 1)).toBeNull();
    expect(lpBurnValueUAsset({ baseOut: 2, quoteOut: 5 }, 3, -1)).toBeNull();
  });
});

describe('impliedYtPriceUAsset', () => {
  it('derives the YT ask from the split identity POL − PT, floored at zero', () => {
    expect(impliedYtPriceUAsset(1.5, 0.9)).toBe(0.6);
    expect(impliedYtPriceUAsset(0.5, 0.9)).toBe(0);
  });

  it('nulls on unpriced or invalid inputs', () => {
    expect(impliedYtPriceUAsset(null, 0.9)).toBeNull();
    expect(impliedYtPriceUAsset(1.5, null)).toBeNull();
    expect(impliedYtPriceUAsset(0, 0.9)).toBeNull();
    expect(impliedYtPriceUAsset(1.5, -1)).toBeNull();
  });
});

describe('settlementResidualEstimateUAsset', () => {
  it('pays the surplus (recovery − debt) by interest share', () => {
    expect(
      settlementResidualEstimateUAsset({
        leveragedLpValueUAsset: 300,
        totalLeveragedDebt: 200,
        interestPaid: 1,
        totalLeveragedInterest: 4,
      }),
    ).toBe(25);
  });

  it('floors a shortfall at zero — the interest already paid is the cap', () => {
    expect(
      settlementResidualEstimateUAsset({
        leveragedLpValueUAsset: 150,
        totalLeveragedDebt: 200,
        interestPaid: 1,
        totalLeveragedInterest: 4,
      }),
    ).toBe(0);
  });

  it('nulls on missing legs or a zero interest pool', () => {
    expect(
      settlementResidualEstimateUAsset({
        leveragedLpValueUAsset: null,
        totalLeveragedDebt: 200,
        interestPaid: 1,
        totalLeveragedInterest: 4,
      }),
    ).toBeNull();
    expect(
      settlementResidualEstimateUAsset({
        leveragedLpValueUAsset: 300,
        totalLeveragedDebt: 200,
        interestPaid: 1,
        totalLeveragedInterest: 0,
      }),
    ).toBeNull();
  });
});

describe('participationValueUAsset (partial-sum fold)', () => {
  const balances = { pol: 10, pt: 20, yt: 40, memecoin: 5 };
  const fullPrices = { memecoinUAsset: 2, polUAsset: 3, ptUAsset: 1, ytUAsset: 0.5 };

  it('sums every priced leg in uAsset terms', () => {
    expect(
      participationValueUAsset({
        balances,
        prices: fullPrices,
        pendingYt: 4,
        leveragedPendingYt: 8,
        feeUAsset: 100,
        feePt: 10,
        lpSharesValueUAsset: 300,
        settlementResidualUAsset: 25,
      }),
    ).toBe(10 * 3 + 20 * 1 + 40 * 0.5 + 5 * 2 + 4 * 0.5 + 8 * 0.5 + 100 + 10 * 1 + 300 + 25);
  });

  it('drops unpriced balance legs and keeps the rest (partial sum)', () => {
    expect(
      participationValueUAsset({
        balances,
        prices: { memecoinUAsset: null, polUAsset: 3, ptUAsset: null, ytUAsset: null },
        pendingYt: null,
        leveragedPendingYt: null,
        feeUAsset: 100,
        feePt: 10,
        lpSharesValueUAsset: null,
        settlementResidualUAsset: null,
      }),
    ).toBe(10 * 3 + 100);
  });

  it('folds the LP maker-fee leg and drops it when unpriced (partial sum)', () => {
    expect(
      participationValueUAsset({
        balances,
        prices: fullPrices,
        pendingYt: null,
        leveragedPendingYt: null,
        feeUAsset: null,
        feePt: null,
        lpSharesValueUAsset: null,
        settlementResidualUAsset: null,
        lpFeesValueUAsset: 12.5,
      }),
    ).toBe(10 * 3 + 20 * 1 + 40 * 0.5 + 5 * 2 + 12.5);
    expect(
      participationValueUAsset({
        balances,
        prices: { memecoinUAsset: null, polUAsset: null, ptUAsset: null, ytUAsset: null },
        pendingYt: null,
        leveragedPendingYt: null,
        feeUAsset: null,
        feePt: null,
        lpSharesValueUAsset: null,
        settlementResidualUAsset: null,
        lpFeesValueUAsset: null,
      }),
    ).toBeNull();
  });

  it('skips a zero price (unpriced ≠ zero-valued) and nulls an all-unpriced row', () => {
    expect(
      participationValueUAsset({
        balances,
        prices: { ...fullPrices, ptUAsset: 0 },
        pendingYt: null,
        leveragedPendingYt: null,
        feeUAsset: null,
        feePt: null,
        lpSharesValueUAsset: null,
        settlementResidualUAsset: null,
      }),
    ).toBe(10 * 3 + 40 * 0.5 + 5 * 2);
    expect(
      participationValueUAsset({
        balances,
        prices: { memecoinUAsset: null, polUAsset: null, ptUAsset: null, ytUAsset: null },
        pendingYt: null,
        leveragedPendingYt: null,
        feeUAsset: null,
        feePt: null,
        lpSharesValueUAsset: null,
        settlementResidualUAsset: null,
      }),
    ).toBeNull();
  });
});

describe('toUsd / sumUsd', () => {
  it('bridges uAsset value to USD once, null-safe on the feed', () => {
    expect(toUsd(1234.5, 3200)).toBeCloseTo(3_950_400);
    expect(toUsd(1234.5, null)).toBeNull();
    expect(toUsd(null, 3200)).toBeNull();
    expect(toUsd(100, 0)).toBeNull();
  });

  it('sums the priced rows and nulls an all-null group', () => {
    expect(sumUsd([1, null, 2])).toBe(3);
    expect(sumUsd([null, null])).toBeNull();
    expect(sumUsd([])).toBeNull();
  });
});

describe('participationTotalUsd (hero fold)', () => {
  const baseVerse = (stage: ParticipationRow['verse']['stage'], raiseAsset: string | null) => ({
    id: '1',
    symbol: 'PEPE',
    name: 'Pepe',
    stage,
    raiseAsset,
    endsAt: null,
    unlockAt: null,
    unlockedAt: null,
    execChain: 11155111,
  });

  const chainPosition = (overrides: {
    valueUAsset?: number | null;
    uAssetUsd?: number | null;
  }): NonNullable<ParticipationRow['chains']>[number] => ({
    chainId: 11155111,
    stage: 'locked',
    modes: ['standard'],
    holdings: { pol: 0, pt: 0, yt: 0, claimableYt: null },
    memecoinBalance: 0,
    valueUAsset: overrides.valueUAsset ?? null,
    entitlements: {
      feeUAsset: null,
      feePt: null,
      lpSharesValueUAsset: null,
      lpFeesLegs: null,
      lpFeesValueUAsset: null,
      ownAuxLpValueUAsset: null,
      leveragedPendingYt: null,
      settlementResidualUAsset: null,
      preorder: null,
    },
    prices: {
      uAssetUsd: overrides.uAssetUsd ?? null,
      memecoinUAsset: null,
      polUAsset: null,
      ptUAsset: null,
      ytUAsset: null,
    },
  });

  const lockedRow = (valueUAsset: number | null, uAssetUsd: number | null): ParticipationRow => ({
    verse: baseVerse('locked', 'UETH'),
    genesis: null,
    holdings: null,
    chains: [chainPosition({ valueUAsset, uAssetUsd })],
    totalUAsset: valueUAsset,
  });

  const genesisRow = (total: number, raiseAsset: string | null = 'UUSD'): ParticipationRow => ({
    verse: baseVerse('genesis', raiseAsset),
    genesis: { total, normal: total, leverage: 0, preorder: 0, stakeRoute: false },
    holdings: null,
    chains: null,
    totalUAsset: null,
  });

  it('nulls on no rows and on nothing priced', () => {
    expect(participationTotalUsd([], {})).toBeNull();
    expect(participationTotalUsd([lockedRow(100, null), genesisRow(50, 'UBNB')], {})).toBeNull();
  });

  it('prices locked rows through the same row-≈$ fold (valueUAsset × uAssetUsd)', () => {
    expect(participationTotalUsd([lockedRow(2, 3), lockedRow(10, 0.5)], {})).toBe(11);
  });

  it('prices genesis principal at the raise uAsset rate', () => {
    expect(
      participationTotalUsd([genesisRow(100, 'UUSD'), genesisRow(2, 'UETH')], {
        UUSD: 1,
        UETH: 3500,
      }),
    ).toBe(7100);
  });

  it('drops unpriced legs (missing rate, unpriced chain, null raise asset) from the partial sum', () => {
    expect(
      participationTotalUsd(
        [genesisRow(100, 'UUSD'), genesisRow(2, 'UBNB'), genesisRow(5, null), lockedRow(7, null)],
        { UUSD: 1, UBNB: null },
      ),
    ).toBe(100);
  });

  it('prices refund rows at their unrefunded portion; null drops, fully refunded contributes 0; unlocked rows stay out', () => {
    const refundRow = (unrefundedTotal: number | null): ParticipationRow => ({
      verse: baseVerse('refund', 'UUSD'),
      genesis: { total: 500, normal: 400, leverage: 0, preorder: 100, stakeRoute: false },
      holdings: null,
      chains: null,
      totalUAsset: null,
      unrefundedTotal,
    });
    // 300 unrefunded prices; null (no chain could assert) drops; 0 (fully refunded — the
    // cash has already landed in the wallet leg) contributes a priced zero
    expect(
      participationTotalUsd([refundRow(300), refundRow(null), refundRow(0)], { UUSD: 1 }),
    ).toBe(300);
    expect(participationTotalUsd([refundRow(null)], { UUSD: 1 })).toBeNull();
    const unlockedRow: ParticipationRow = {
      verse: baseVerse('unlocked', 'UETH'),
      genesis: null,
      holdings: { pol: 3, pt: 0, yt: 0, claimableYt: null },
      chains: [chainPosition({ valueUAsset: null, uAssetUsd: null })],
      totalUAsset: null,
    };
    expect(participationTotalUsd([unlockedRow, lockedRow(1, 2)], {})).toBe(2);
  });
});
