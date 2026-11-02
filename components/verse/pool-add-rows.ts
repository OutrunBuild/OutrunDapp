// "You supplied" receipt legs for Add Liquidity, in one place: the settled amounts replace
// the click-time budgets once the receipt decodes, and both branches format through the same
// exact-amount convention so the row does not change shape when the read lands.
import type { Locale } from '@/lib/data/site-data'

import { fmtTokenAmountExact } from '../global/amount-format'
import type { TxSuccessRow } from '../global/tx-success-dialog'

/** Click-time budget display (already formatted), shown until the receipt settles. */
export type AddSuppliedFallback = { base: string; quote: string }

export function buildAddSuppliedRows(input: {
  fallback: AddSuppliedFallback | null
  settled: { base: bigint; quote: bigint } | null
  settlement: { baseDecimals: number; quoteDecimals: number } | null
  baseSymbol: string
  quoteSymbol: string
  label: string
  locale: Locale
}): TxSuccessRow[] {
  const { fallback, settled, settlement } = input
  if (settled != null && settlement != null) {
    return [
      {
        label: input.label,
        value: fmtTokenAmountExact(settled.base, settlement.baseDecimals, input.locale),
        symbol: input.baseSymbol,
      },
      {
        label: input.label,
        value: fmtTokenAmountExact(settled.quote, settlement.quoteDecimals, input.locale),
        symbol: input.quoteSymbol,
      },
    ]
  }
  if (fallback == null) return []
  return [
    { label: input.label, value: fallback.base, symbol: input.baseSymbol },
    { label: input.label, value: fallback.quote, symbol: input.quoteSymbol },
  ]
}
