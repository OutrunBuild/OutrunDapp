// Claim-card USD pricing: unit prices fold uAsset usdPrice × the leg's own uAsset-term
// price (YT = the nominal settlement-residual derivation, not market), a missing or
// non-positive sample drops its USD slot (null 不渲染), and legs map to their unit by
// display symbol (POL-/PT-/YT-{memecoin} conventions).
import { describe, expect, it } from 'vitest';

import { claimLegUnitUsd, claimUnitUsd } from '../../components/verse/claim-prices';
import { ytWellValues } from '../../components/verse/pol-values';
import type { PolPosition } from '../../lib/data/site-data';

const pol = (overrides: Partial<PolPosition>): PolPosition => ({
  polAddress: '0xpol',
  polSupply: 1000,
  uAssetPerPol: 0.5,
  nominalValuePerPol: 2,
  marketPricePerPol: 1.8,
  marketPricePerPt: 0.48,
  marketPricePerYt: null,
  flashUserFeeRate: null,
  myPol: null,
  myPt: null,
  myYt: null,
  myMemecoin: null,
  myUAsset: null,
  myReserve: null,
  myLp: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
  claimableYt: null,
  ytRedeemUAssetPerUnit: null,
  ytRedeemMemecoinPerUnit: null,
  claimablePreorder: null,
  claimedPreorder: null,
  preorderTotal: null,
  preorderProgress: null,
  claimableUAssetFee: null,
  claimablePtFee: null,
  claimableLpMeme: null,
  claimableLpUAsset: null,
  ...overrides,
});

describe('ytWellValues', () => {
  it('locked stage derives the residual: meme leg = nominal/2 ÷ price, uAsset leg = nominal/2 − anchor', () => {
    // nominal 2 → meme leg = 1 ÷ 4 = 0.25 meme; uAsset leg = 1 − 0.5 = 0.5 uAsset
    const well = ytWellValues(pol({ nominalValuePerPol: 2 }), 4, false);
    expect(well.memeLeg).toBeCloseTo(0.25);
    expect(well.uAssetLeg).toBeCloseTo(0.5);
    expect(well.nominalUAsset).toBeCloseTo(0.25 * 4 + 0.5);
  });

  it('locked stage floors the uAsset leg at zero when the anchor exceeds half the nominal', () => {
    const well = ytWellValues(pol({ nominalValuePerPol: 0.8, uAssetPerPol: 0.5 }), 4, false);
    expect(well.uAssetLeg).toBe(0);
    expect(well.nominalUAsset).toBeCloseTo(0.1 * 4);
  });

  it('unlocked stage uses the settlement truth legs', () => {
    const well = ytWellValues(
      pol({ ytRedeemMemecoinPerUnit: 0.3, ytRedeemUAssetPerUnit: 0.2 }),
      4,
      true,
    );
    expect(well.memeLeg).toBeCloseTo(0.3);
    expect(well.uAssetLeg).toBeCloseTo(0.2);
    expect(well.nominalUAsset).toBeCloseTo(0.3 * 4 + 0.2);
  });

  it('nulls legs without their own denominators', () => {
    expect(ytWellValues(null, 4, false)).toEqual({
      memeLeg: null,
      uAssetLeg: null,
      nominalUAsset: null,
    });
    // no POL nominal (pool read failed) → locked legs unusable
    const noNominal = ytWellValues(pol({ nominalValuePerPol: null }), 4, false);
    expect(noNominal).toEqual({ memeLeg: null, uAssetLeg: null, nominalUAsset: null });
    // unpriced main pool → meme leg and nominal fold unavailable
    const noPrice = ytWellValues(pol({}), null, false);
    expect(noPrice.memeLeg).toBeNull();
    expect(noPrice.nominalUAsset).toBeNull();
  });
});

describe('claimUnitUsd', () => {
  const full = {
    uAssetUsd: 1,
    memecoinPriceUAsset: 4,
    pol: pol({}),
    unlocked: false,
  };

  it('prices every leg family at its own market, YT at nominal', () => {
    const prices = claimUnitUsd(full);
    expect(prices.uAssetUsd).toBe(1);
    expect(prices.memecoinUsd).toBe(4);
    expect(prices.polUsd).toBeCloseTo(1.8);
    expect(prices.ptUsd).toBeCloseTo(0.48);
    // nominal per unit = 0.25×4 + 0.5 = 1.5 uAsset → $1.5 (NOT the Flash-Swap market)
    expect(prices.ytNominalUsd).toBeCloseTo(1.5);
  });

  it('drops every slot when the uAsset USD sample is missing', () => {
    const prices = claimUnitUsd({ ...full, uAssetUsd: null });
    expect(prices).toEqual({
      uAssetUsd: null,
      memecoinUsd: null,
      polUsd: null,
      ptUsd: null,
      ytNominalUsd: null,
    });
  });

  it('drops POL/PT/YT slots without a POL position, memecoin without a pool price', () => {
    const prices = claimUnitUsd({ ...full, pol: null, memecoinPriceUAsset: null });
    expect(prices.memecoinUsd).toBeNull();
    expect(prices.polUsd).toBeNull();
    expect(prices.ptUsd).toBeNull();
    expect(prices.ytNominalUsd).toBeNull();
    // uAsset legs still price — the feed stands on its own
    expect(prices.uAssetUsd).toBe(1);
  });

  it('treats a zero pool read as unpriced, not as a $0 row', () => {
    const prices = claimUnitUsd({
      ...full,
      pol: pol({ marketPricePerPol: 0, marketPricePerPt: 0 }),
    });
    expect(prices.polUsd).toBeNull();
    expect(prices.ptUsd).toBeNull();
  });
});

describe('claimLegUnitUsd', () => {
  const prices = claimUnitUsd({
    uAssetUsd: 1,
    memecoinPriceUAsset: 4,
    pol: pol({}),
    unlocked: false,
  });

  it('maps each display symbol onto its family unit', () => {
    expect(claimLegUnitUsd('CACTUS', 'CACTUS', 'UUSD', prices)).toBe(4);
    expect(claimLegUnitUsd('UUSD', 'CACTUS', 'UUSD', prices)).toBe(1);
    expect(claimLegUnitUsd('POL-CACTUS', 'CACTUS', 'UUSD', prices)).toBeCloseTo(1.8);
    expect(claimLegUnitUsd('PT-CACTUS', 'CACTUS', 'UUSD', prices)).toBeCloseTo(0.48);
    expect(claimLegUnitUsd('YT-CACTUS', 'CACTUS', 'UUSD', prices)).toBeCloseTo(1.5);
  });

  it('nulls unknown symbols and unresolved uAsset symbols', () => {
    expect(claimLegUnitUsd('OTHER', 'CACTUS', 'UUSD', prices)).toBeNull();
    expect(claimLegUnitUsd('UUSD', 'CACTUS', null, prices)).toBeNull();
  });
});
