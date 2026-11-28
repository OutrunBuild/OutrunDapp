import { priceSegments } from './amount-format'

/** DOM price readout. Subscript zeros render as ordinary digits at 0.62em on a lowered
 *  baseline (`.price-sub`) so the glyph comes from the design font — U+2080–2089 is
 *  absent from every self-hosted face, so a Unicode subscript codepoint would fall back
 *  to a platform font. String consumers (canvas axes, aria labels, clipboard) keep
 *  fmtPrice; this component is the DOM-side counterpart (Uniswap's SubscriptZeroPrice
 *  makes the same split).
 *
 *  The styled run's own textContent is a wrong number (0.0₄42 reads as "0.042"), so it is
 *  aria-hidden decoration: assistive tech and find-in-page get the expanded decimal from a
 *  screen-reader-only sibling, and a selected range copies both forms separated by a space
 *  (the expanded one is the parseable value). */
export function PriceValue({ price }: { price: number }) {
  const parts = priceSegments(price)
  if (parts.kind === 'plain') return <>{parts.text}</>
  return (
    <>
      {/* NBSP, not a space: a trailing plain space is trimmed at the line end when a
          range is serialized, fusing the two forms into one unparseable run */}
      <span className="sr-only">{`0.${'0'.repeat(parts.zeros)}${parts.digits}\u00a0`}</span>
      <span aria-hidden="true">
        0.0<span className="price-sub">{parts.zeros}</span>
        {parts.digits}
      </span>
    </>
  )
}
