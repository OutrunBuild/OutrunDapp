// Claim-card USD pricing — pure. Unit prices derive server-side (page-render snapshot,
// same sources the POL gauge's $ rows read: asset usdPrice + main-pool price + the POL
// position's pool reads) and map onto claim legs by symbol. A missing/non-positive sample
// drops its leg's USD row (null 不渲染 — never a fabricated $0). YT is the exception
// (user adjudication 2026-11-16): its row prices at the NOMINAL settlement-residual
// derivation (ytWellValues) with the ⊙ tip, not the Flash-Swap market price — every
// other leg prices at the market it trades on (the portfolio's valuation convention).
import type { PolPosition } from '@/lib/data/site-data'

import { ytWellValues } from './pol-values'

export type ClaimUnitUsd = {
  /** Unit USD for uAsset-denominated legs (the uAsset is the site's pricing asset) */
  uAssetUsd: number | null
  memecoinUsd: number | null
  /** POL market = the POL/uAsset pool's own read (0=empty pool → unpriced slot) */
  polUsd: number | null
  /** PT market = the PT/uAsset pool's own read */
  ptUsd: number | null
  /** YT NOMINAL per unit in USD — the ⊙-tipped reference anchor, not market */
  ytNominalUsd: number | null
}

/** Unit price → USD: both inputs must be known and positive (a zero pool read prices
 *  nothing — the row drops instead of printing a misleading $0.00) */
function toUsdPerUnit(priceUAsset: number | null, uAssetUsd: number | null): number | null {
  if (priceUAsset == null || priceUAsset <= 0 || uAssetUsd == null || uAssetUsd <= 0) return null
  return priceUAsset * uAssetUsd
}

export function claimUnitUsd(input: {
  uAssetUsd: number | null
  /** Main-pool memecoin price in uAsset terms (trade.tokenStats.price) */
  memecoinPriceUAsset: number | null
  pol: PolPosition | null
  unlocked: boolean
}): ClaimUnitUsd {
  const { uAssetUsd, memecoinPriceUAsset, pol, unlocked } = input
  return {
    uAssetUsd: toUsdPerUnit(1, uAssetUsd),
    memecoinUsd: toUsdPerUnit(memecoinPriceUAsset, uAssetUsd),
    polUsd: toUsdPerUnit(pol?.marketPricePerPol ?? null, uAssetUsd),
    ptUsd: toUsdPerUnit(pol?.marketPricePerPt ?? null, uAssetUsd),
    ytNominalUsd: toUsdPerUnit(ytWellValues(pol, memecoinPriceUAsset, unlocked).nominalUAsset, uAssetUsd),
  }
}

/** Map a claim leg's display symbol onto its unit USD price (unknown symbol → null →
 *  the row drops; symbols follow the POL-/PT-/YT-{memecoin} conventions) */
export function claimLegUnitUsd(
  symbol: string,
  memecoinSymbol: string,
  uAssetSymbol: string | null,
  prices: ClaimUnitUsd,
): number | null {
  if (symbol === memecoinSymbol) return prices.memecoinUsd
  if (uAssetSymbol != null && symbol === uAssetSymbol) return prices.uAssetUsd
  if (symbol === `YT-${memecoinSymbol}`) return prices.ytNominalUsd
  if (symbol === `POL-${memecoinSymbol}`) return prices.polUsd
  if (symbol === `PT-${memecoinSymbol}`) return prices.ptUsd
  return null
}
