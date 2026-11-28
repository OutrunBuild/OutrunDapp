// Claim-center card derivation: render rules per the ledger — a vesting preorder position
// stays visible at zero claimable (the rest is still locked in), one-shot cards drop out
// once claimed, multi-currency claims split into a hero leg plus equal-basis extra legs,
// and the badge only counts cards with a live claim action.
import { describe, expect, it } from 'vitest';

import {
  claimableBadgeCount,
  deriveClaimRows,
  type ClaimEntitlements,
} from '../../components/verse/claim-rows';

const base: ClaimEntitlements = { memecoinSymbol: 'CACTUS', uAssetSymbol: 'UUSD' };

describe('deriveClaimRows', () => {
  it('renders all three cards in display order; the fee card merges aux share into LP legs', () => {
    const rows = deriveClaimRows({
      ...base,
      preorder: { claimable: 1240.5, claimed: 2000, total: 4154.49 },
      yt: { claimable: 512 },
      fees: { uAsset: 18.2, pt: 3.4 },
      lp: { meme: 320.6, uAsset: 4.1, pol: 2.2, pt: 1.05 },
    });
    // 2026-11-17 user adjudication: no separate aux-share card — its uAsset/PT legs sum
    // into the LP-fee card's per-token legs (both sources ride one batched claim).
    expect(rows.map((row) => row.kind)).toEqual(['preorder', 'yt', 'lp']);
    expect(rows[0].main).toEqual({ amount: 1240.5, symbol: 'CACTUS' });
    expect(rows[0].total).toBe(4154.49);
    expect(rows[1].main).toEqual({ amount: 512, symbol: 'YT-CACTUS' });
    expect(rows[2].main).toEqual({ amount: 320.6, symbol: 'CACTUS' });
    // per-leg amounts are float sums of the two fee sources — tolerance, not exact equality
    expect(rows[2].extra.map((leg) => ({ ...leg, amount: Number(leg.amount.toFixed(6)) }))).toEqual(
      [
        { amount: 22.3, symbol: 'UUSD' },
        { amount: 2.2, symbol: 'POL-CACTUS' },
        { amount: 4.45, symbol: 'PT-CACTUS' },
      ],
    );
  });

  it('promotes an auxiliary-only LP pending leg to hero (main-pool legs at zero)', () => {
    const rows = deriveClaimRows({ ...base, lp: { meme: 0, uAsset: 0, pol: 2.2 } });
    expect(rows).toHaveLength(1);
    expect(rows[0].main).toEqual({ amount: 2.2, symbol: 'POL-CACTUS' });
    expect(rows[0].extra).toEqual([]);
  });

  it('keeps a vesting preorder position at zero claimable, but not a fully-empty one', () => {
    const vesting = deriveClaimRows({ ...base, preorder: { claimable: 0, claimed: 2000 } });
    expect(vesting).toHaveLength(1);
    expect(vesting[0].claimable).toBe(false);

    expect(deriveClaimRows({ ...base, preorder: { claimable: 0, claimed: 0 } })).toHaveLength(0);
  });

  it('drops a fully-vested, fully-claimed preorder position', () => {
    expect(
      deriveClaimRows({
        ...base,
        preorder: { claimable: 0, claimed: 5000, total: 5000, progress: 1 },
      }),
    ).toHaveLength(0);
    // Still vesting: the card stays at zero (the rest is locked in and keeps unlocking).
    expect(
      deriveClaimRows({ ...base, preorder: { claimable: 0, claimed: 2000, progress: 0.3 } }),
    ).toHaveLength(1);
    // Unknown progress: exhaustion is unprovable, so the position stays visible.
    expect(deriveClaimRows({ ...base, preorder: { claimable: 0, claimed: 2000 } })).toHaveLength(1);
  });

  it('carries the linear-unlock progress sample only when provided', () => {
    expect(
      deriveClaimRows({ ...base, preorder: { claimable: 1, claimed: 0 } })[0].progress,
    ).toBeNull();
    expect(
      deriveClaimRows({ ...base, preorder: { claimable: 1, claimed: 0, progress: 0.78 } })[0]
        .progress,
    ).toBe(0.78);
    expect(
      deriveClaimRows({ ...base, preorder: { claimable: 1, claimed: 0 } })[0].total,
    ).toBeNull();
  });

  it('promotes the sole non-zero leg to hero when the first currency is zero (aux-only)', () => {
    const onlyPt = deriveClaimRows({ ...base, fees: { uAsset: 0, pt: 2 } });
    expect(onlyPt).toHaveLength(1);
    expect(onlyPt[0].kind).toBe('lp');
    expect(onlyPt[0].main).toEqual({ amount: 2, symbol: 'PT-CACTUS' });
    expect(onlyPt[0].extra).toEqual([]);
  });

  it('drops fully-zero cards', () => {
    expect(deriveClaimRows({ ...base, lp: { meme: 0, uAsset: 0 } })).toHaveLength(0);
    expect(deriveClaimRows({ ...base, yt: { claimable: 0 } })).toHaveLength(0);
    expect(deriveClaimRows(base)).toEqual([]);
  });
});

describe('claimableBadgeCount', () => {
  it('counts only cards with a live claim action', () => {
    const rows = deriveClaimRows({
      ...base,
      preorder: { claimable: 0, claimed: 2000 },
      fees: { uAsset: 1, pt: 0 },
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.kind)).toEqual(['preorder', 'lp']);
    expect(claimableBadgeCount(rows)).toBe(1);
  });

  it('is zero when nothing is actionable', () => {
    expect(claimableBadgeCount(deriveClaimRows(base))).toBe(0);
  });
});
