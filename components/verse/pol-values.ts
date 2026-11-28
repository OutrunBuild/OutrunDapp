// POL well mechanism values — pure, display-denominated. Extracted verbatim from the
// POL panel so the settlement-residual derivation stays one formula across its two
// consumers (the well readout here and the claim center's YT pricing).
import type { PolPosition } from '@/lib/data/site-data'

export type YtWellValues = {
  /** Memecoin leg per 1 YT (dual-leg form — "YT settlement payout=uAsset+Memecoin") */
  memeLeg: number | null
  /** uAsset leg per 1 YT (floored at 0 — a mid-lock dip below the anchor is
   *  settlement-time business, never a negative payout leg) */
  uAssetLeg: number | null
  /** YT nominal per unit in uAsset terms = meme leg × main-pool price + uAsset leg
   *  (non-null legs + a priced main pool) */
  nominalUAsset: number | null
}

/** Per-unit mechanism values of YT (the wells' readout):
 *  the memecoin leg is derivable in both stages (1 PT+1 YT=1 POL=M meme+U uAsset; PT fixedly
 *  consumes the uAsset side → residual nominal=memecoin side=half the LIVE POL nominal
 *  ÷main-pool price — the frozen anchor would understate the residual once the pool drifts;
 *  unlocked uses the settlement truth ytRedeemMemecoinPerUnit);
 *  uAsset leg=ytRedeemUAssetPerUnit sample (locked=settlement estimate sample — locked-stage
 *  estimate sample, not a settlement read; unlocked=settlement-derived truth). */
export function ytWellValues(
  pol: PolPosition | null,
  price: number | null,
  unlocked: boolean,
): YtWellValues {
  const nominal = pol?.nominalValuePerPol ?? null
  const memeLeg = !pol
    ? null
    : unlocked
      ? pol.ytRedeemMemecoinPerUnit
      : nominal != null && nominal > 0 && price != null && price > 0
        ? nominal / 2 / price
        : null
  // YT uAsset leg: unlocked=settlement truth (previewRedeemYTUAsset share); locked=live
  // residual derivation — settlement recovers the LP, PT holders take the frozen anchor out
  // of the uAsset side, so YT's uAsset side is the live excess over the anchor. Floored at 0:
  // a mid-lock dip below the anchor is settlement-time business, never a negative payout leg.
  // (The contract preview is definitionally 0 pre-settlement — derivation, not fabrication.)
  const uAssetLeg = !pol
    ? null
    : unlocked
      ? pol.ytRedeemUAssetPerUnit
      : nominal != null && nominal > 0
        ? Math.max(0, nominal / 2 - pol.uAssetPerPol)
        : null
  return {
    memeLeg,
    uAssetLeg,
    nominalUAsset:
      memeLeg != null && uAssetLeg != null && price != null ? memeLeg * price + uAssetLeg : null,
  }
}
