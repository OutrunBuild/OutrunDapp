import type { PolPosition, VerseTrade } from '@/lib/data/site-data'

export type PoolReferenceValues = {
  polPrice: number | null
  lpSymbol: string
  ptAnchorRatio: number | null
  ratio: number | null
}

/** Pool display/ratio references shared by the Add and Remove dialogs: LP pair scope name and
 *  the 1-base = ratio-quote reference (PT pools derive it from the anchor rate). */
export function poolReferenceValues(
  pool: VerseTrade['pools'][number],
  pol: PolPosition | null,
  price: number | null,
): PoolReferenceValues {
  const polPrice = pol?.marketPricePerPol ?? null
  // LP name = same pair scope as the pool card + LP suffix; an empty quote symbol (unresolved
  // raise asset) renders the base side alone — no "X/ LP" wreckage.
  const lpSymbol = `${pool.quoteSymbol ? `${pool.baseSymbol}/${pool.quoteSymbol}` : pool.baseSymbol} LP`
  const ptAnchorRatio =
    pol != null && pol.marketPricePerPol != null && pol.marketPricePerPol > 0
      ? pool.pool === 'pt-uasset'
        ? pol.uAssetPerPol
        : pol.uAssetPerPol / pol.marketPricePerPol
      : null
  const ratio =
    pool.pool === 'main' ? price : pool.pool === 'pol-uasset' ? polPrice : ptAnchorRatio
  return { polPrice, lpSymbol, ptAnchorRatio, ratio }
}
