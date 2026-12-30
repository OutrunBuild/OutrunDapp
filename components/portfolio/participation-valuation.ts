// Pure valuation math for the locked-stage participation card. Every function is
// all-or-nothing per output: a null/invalid leg nulls only its own result, and the USD
// total folds only the priced legs (partial-sum semantics, AGENTS.md §4 — unpriced is
// never treated as zero). No component state, no reads — the zone wires the legs.

import type { ParticipationRow } from '@/lib/data/domain'

export type NormalFeeLegs = {
  userFund: bigint
  totalNormalFunds: bigint
  accUAssetFee: bigint | null
  accPTFee: bigint | null
  claimedUAssetFee: bigint | null
  claimedPTFee: bigint | null
}

/** Standard-side pending aux-pool fees. Contract order matters: entitlement = accrual ×
 *  genesis share FIRST, then the user's own absolute claimed amount comes off
 *  (MemeverseSettlementImpl.sol:132-135) — (acc − claimed) × share would over-report after
 *  any partial claim. */
export function normalFeeEntitlement(legs: NormalFeeLegs): { uAsset: bigint; pt: bigint } | null {
  const { userFund, totalNormalFunds, accUAssetFee, accPTFee, claimedUAssetFee, claimedPTFee } = legs
  if (userFund <= 0n || totalNormalFunds <= 0n) return null
  if (accUAssetFee == null || accPTFee == null || claimedUAssetFee == null || claimedPTFee == null)
    return null
  const entitledU = (accUAssetFee * userFund) / totalNormalFunds
  const entitledPT = (accPTFee * userFund) / totalNormalFunds
  return {
    uAsset: entitledU > claimedUAssetFee ? entitledU - claimedUAssetFee : 0n,
    pt: entitledPT > claimedPTFee ? entitledPT - claimedPTFee : 0n,
  }
}

export type LeveragedYtLegs = {
  totalLeveragedYT: bigint | null
  totalLeveragedInterest: bigint | null
  interestPaid: bigint | null
  /** getLogs(ClaimLeveragedYT) outcome: true = already claimed (slot hides), null = the
   *  scan could not read it (slot stays null — never a fabricated pending figure). */
  claimed: boolean | null
  /** LendMarket.state gate — claim window is Locked/Settled (POLendUpgradeable.sol:571). */
  claimableState: boolean
}

/** Leveraged pending YT, pro rata by interest share (POLendUpgradeable.sol:567-583). */
export function leveragedYtEntitlement(legs: LeveragedYtLegs): bigint | null {
  if (!legs.claimableState) return null
  if (legs.claimed !== false) return null
  const { totalLeveragedYT, totalLeveragedInterest, interestPaid } = legs
  if (totalLeveragedYT == null || totalLeveragedInterest == null || interestPaid == null) return null
  if (totalLeveragedYT <= 0n || totalLeveragedInterest <= 0n || interestPaid <= 0n) return null
  return (totalLeveragedYT * interestPaid) / totalLeveragedInterest
}

/** Standard-side LP share per aux pool, pro rata by genesis share
 *  (MemeverseLiquidityImpl.sol:846-848 uses the same funding split). */
export function auxLpShares(
  auxLp: [bigint, bigint, bigint] | null,
  userFund: bigint,
  totalNormalFunds: bigint,
): [bigint, bigint, bigint] | null {
  if (auxLp == null || userFund <= 0n || totalNormalFunds <= 0n) return null
  return [
    (auxLp[0] * userFund) / totalNormalFunds,
    (auxLp[1] * userFund) / totalNormalFunds,
    (auxLp[2] * userFund) / totalNormalFunds,
  ]
}

/** Leveraged-side LP share per aux pool: auxLp × levDebt ÷ totalGenesisFunds. */
export function leveragedLpShares(
  auxLp: [bigint, bigint, bigint] | null,
  totalLeveragedDebt: bigint | null,
  totalNormalFunds: bigint,
): [bigint, bigint, bigint] | null {
  if (auxLp == null || totalLeveragedDebt == null || totalLeveragedDebt <= 0n) return null
  const totalGenesisFunds = totalNormalFunds + totalLeveragedDebt
  if (totalGenesisFunds <= 0n) return null
  return [
    (auxLp[0] * totalLeveragedDebt) / totalGenesisFunds,
    (auxLp[1] * totalLeveragedDebt) / totalGenesisFunds,
    (auxLp[2] * totalLeveragedDebt) / totalGenesisFunds,
  ]
}

export type LpBurnQuote = { baseOut: number; quoteOut: number }

/** One aux pool's burn quote folded to uAsset value: base leg × its uAsset price + quote
 *  leg (the quote side of all three valued pools prices in uAsset — pt-pol's quote leg is
 *  POL and arrives pre-multiplied as quotePriceUAsset). */
export function lpBurnValueUAsset(
  quote: LpBurnQuote | null,
  basePriceUAsset: number | null,
  quotePriceUAsset: number | null,
): number | null {
  if (quote == null || basePriceUAsset == null || basePriceUAsset <= 0) return null
  if (quotePriceUAsset == null || quotePriceUAsset < 0) return null
  return quote.baseOut * basePriceUAsset + quote.quoteOut * quotePriceUAsset
}

/** YT implied uAsset price from the split identity 1 POL ⇌ 1 PT + 1 YT
 *  (pol-splitter.md:16-20): merge-side arbitrage keeps POL ≥ PT + YT, so the residual
 *  reads as the market's YT ask. Floor at zero; unpriced inputs → null. */
export function impliedYtPriceUAsset(polUAsset: number | null, ptUAsset: number | null): number | null {
  if (polUAsset == null || ptUAsset == null || polUAsset <= 0 || ptUAsset < 0) return null
  return Math.max(polUAsset - ptUAsset, 0)
}

/** Leveraged settlement payout estimate in uAsset: surplus (leveraged LP recovery − debt,
 *  floored at zero) × the user's interest share (POLendUpgradeable.sol:400-409 +
 *  polend.md:36-38). An estimate by construction — the on-chain settlement removes the LP
 *  at its own prices — so callers mark it ≈. */
export function settlementResidualEstimateUAsset(input: {
  leveragedLpValueUAsset: number | null
  totalLeveragedDebt: number | null
  interestPaid: number | null
  totalLeveragedInterest: number | null
}): number | null {
  const { leveragedLpValueUAsset, totalLeveragedDebt, interestPaid, totalLeveragedInterest } = input
  if (leveragedLpValueUAsset == null || totalLeveragedDebt == null) return null
  if (interestPaid == null || totalLeveragedInterest == null) return null
  if (totalLeveragedInterest <= 0 || interestPaid < 0) return null
  const surplus = Math.max(leveragedLpValueUAsset - totalLeveragedDebt, 0)
  return (surplus * interestPaid) / totalLeveragedInterest
}

export type ParticipationValueInput = {
  /** null = that balance leg could not be read (unknown, never folded as zero) */
  balances: { pol: number | null; pt: number | null; yt: number | null; memecoin: number | null }
  prices: {
    memecoinUAsset: number | null
    polUAsset: number | null
    ptUAsset: number | null
    ytUAsset: number | null
  }
  pendingYt: number | null
  leveragedPendingYt: number | null
  feeUAsset: number | null
  feePt: number | null
  lpSharesValueUAsset: number | null
  settlementResidualUAsset: number | null
  /** User-owned LP maker fees across the four pools, folded to uAsset (null/absent = unpriced) */
  lpFeesValueUAsset?: number | null
  /** Aux-pool LP the wallet added itself, folded to uAsset (null/absent = none held) */
  ownAuxLpValueUAsset?: number | null
}

/** Fold every priced leg of one locked participation into a single uAsset-denominated
 *  value. Legs with a missing price drop out (partial sum); an all-unpriced row → null. */
export function participationValueUAsset(input: ParticipationValueInput): number | null {
  const legs: number[] = []
  const { prices, balances } = input
  const priceOr = (price: number | null): number | null => (price != null && price > 0 ? price : null)
  const memecoinUAsset = priceOr(prices.memecoinUAsset)
  const polUAsset = priceOr(prices.polUAsset)
  const ptUAsset = priceOr(prices.ptUAsset)
  const ytUAsset = priceOr(prices.ytUAsset)

  if (polUAsset != null && balances.pol != null) legs.push(balances.pol * polUAsset)
  if (ptUAsset != null && balances.pt != null) legs.push(balances.pt * ptUAsset)
  if (ytUAsset != null && balances.yt != null) legs.push(balances.yt * ytUAsset)
  if (memecoinUAsset != null && balances.memecoin != null)
    legs.push(balances.memecoin * memecoinUAsset)
  if (input.pendingYt != null && ytUAsset != null) legs.push(input.pendingYt * ytUAsset)
  if (input.leveragedPendingYt != null && ytUAsset != null)
    legs.push(input.leveragedPendingYt * ytUAsset)
  if (input.feeUAsset != null) legs.push(input.feeUAsset)
  if (input.feePt != null && ptUAsset != null) legs.push(input.feePt * ptUAsset)
  if (input.lpSharesValueUAsset != null) legs.push(input.lpSharesValueUAsset)
  if (input.lpFeesValueUAsset != null) legs.push(input.lpFeesValueUAsset)
  if (input.ownAuxLpValueUAsset != null) legs.push(input.ownAuxLpValueUAsset)
  if (input.settlementResidualUAsset != null) legs.push(input.settlementResidualUAsset)

  if (legs.length === 0) return null
  return legs.reduce((sum, leg) => sum + leg, 0)
}

/** uAsset value → USD (the single pricing bridge; a missing feed keeps the slot null). */
export function toUsd(valueUAsset: number | null, uAssetUsd: number | null): number | null {
  if (valueUAsset == null || uAssetUsd == null || uAssetUsd <= 0) return null
  return valueUAsset * uAssetUsd
}

/** Group summary total: skip null rows, null only when nothing is priced. */
export function sumUsd(values: Array<number | null>): number | null {
  const priced = values.filter((value): value is number => value != null)
  return priced.length === 0 ? null : priced.reduce((sum, value) => sum + value, 0)
}

/** Per-account participation USD total for the portfolio hero. Locked rows fold their
 *  priced chain positions (the same sum the row's ≈$ readout renders); genesis rows price
 *  the committed principal and refund rows its unrefunded portion (both at the raise
 *  uAsset's USD rate — vouchers do not exist before settlement, domain.ts: genesis rows
 *  carry no chains). Unlocked rows are unpriced by the scan and drop out. Partial-sum
 *  semantics: unpriced rows are skipped, null only when nothing prices. */
export function participationTotalUsd(
  rows: readonly ParticipationRow[],
  uAssetUsdBySymbol: Readonly<Record<string, number | null>>,
): number | null {
  const rowUsd = (row: ParticipationRow): number | null => {
    if (row.verse.stage === 'locked') {
      if (row.chains == null) return null
      return sumUsd(row.chains.map((chain) => toUsd(chain.valueUAsset, chain.prices.uAssetUsd)))
    }
    if (row.verse.stage === 'genesis' && row.genesis != null) {
      const price = row.verse.raiseAsset != null ? uAssetUsdBySymbol[row.verse.raiseAsset] : null
      return toUsd(row.genesis.total, price)
    }
    if (row.verse.stage === 'refund') {
      // Unrefunded principal only (the fold gates it on the chain ledgers' isRefunded
      // flags); a claimed refund's cash has already landed in the wallet leg
      const price = row.verse.raiseAsset != null ? uAssetUsdBySymbol[row.verse.raiseAsset] : null
      return toUsd(row.unrefundedTotal ?? null, price)
    }
    return null
  }
  return sumUsd(rows.map(rowUsd))
}
