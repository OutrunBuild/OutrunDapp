// Card-amount validity for the Swap panel: the typed amount must parse to a nonzero base unit
// at the selling token's decimals, or the quote layer resolves the request to no context and
// the card strands on its pending spinner. Pure and beside the panel (same seam as
// swap-plan.ts) so the decimals fallback chain stays unit-testable without mounting the card.
import { MAX_SWAP_AMOUNT, faceValue18 } from '@/lib/web3/contract-formulas'

import { typedAmountPositive } from '../global/amount-input'
import { toBaseUnits } from '@/lib/web3/base-units'

/** Decimals the typed amount is parsed at: the exact wallet read wins; without it the
 *  deployment constant decides — protocol tokens (memecoin/POL/PT/uAsset) are 18-dec by
 *  Memeverse's OutrunERC20Init (uAsset additionally enforced by the PSM init), reserves pass
 *  their Asset decimals. */
export function cardSellDecimals(input: {
  /** Decimals from the selling leg's exact balance probe (null = the probe has not landed) */
  exactDecimals: number | null
  /** The reserve Asset's decimals when the selling side is a PSM reserve */
  reserveDecimals: number | undefined
}): number {
  return input.exactDecimals ?? input.reserveDecimals ?? 18
}

/** Typed-amount validity at the selling token's decimals — never float-only. */
export function cardAmountValid(
  amount: string,
  input: { exactDecimals: number | null; reserveDecimals: number | undefined },
): boolean {
  return typedAmountPositive(amount, { decimals: cardSellDecimals(input) })
}

/** Base units the router will receive for this card amount. The router bounds the POOL leg,
 *  not the card leg: a reserve buy spends the PSM's 18-dec face value of the typed reserve
 *  amount (`faceValue18`, the mint's payout before its fee), while a uAsset buy and every
 *  memecoin sell spend the typed amount itself. Checking the card leg instead would pass a
 *  6-dec reserve of 1e21 at 1e27 base units while the pool leg carries ~1e39. */
export function poolLegInputBase(input: {
  amount: string
  direction: 'stable-to-meme' | 'meme-to-stable'
  /** The selling side is a PSM reserve (stable side selected as a reserve, buying the meme leg) */
  stableIsReserve: boolean
  exactDecimals: number | null
  reserveDecimals: number | undefined
}): bigint {
  const decimals = cardSellDecimals({
    exactDecimals: input.exactDecimals,
    reserveDecimals: input.reserveDecimals,
  })
  const base = toBaseUnits(input.amount, decimals)
  return input.direction === 'stable-to-meme' && input.stableIsReserve
    ? faceValue18(base, decimals)
    : base
}

/** Above the router's int128 swap ceiling (MAX_SWAP_AMOUNT): the quote would revert
 *  `AmountNotRepresentable` and execution is impossible, so the card refuses before asking. */
export function exceedsSwapLimit(input: Parameters<typeof poolLegInputBase>[0]): boolean {
  return poolLegInputBase(input) > MAX_SWAP_AMOUNT
}
