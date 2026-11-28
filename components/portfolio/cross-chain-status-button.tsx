'use client'
// The cross-chain status entry: one icon in the assets card's nameplate row, where the asset count
// used to sit. It exists only while something is on its way or has just landed — no transfers, no
// button — and it carries no information of its own: which chains and how many belong to the window
// it opens.
//
// The icon is built on Iconoir's "shuffle", a stock glyph: two arrows that each bend twice and cross
// on the way — the shape cross-chain interfaces draw for "from one chain to the other, and back".
// The chains' own marks would be content, and every hand-drawn candidate tried here was turned down.
// Both arrows point right, so the heads always stand taller than the tails they start from; this
// one keeps that to two grid units (a quarter lower overall than a full-bleed glyph like Lucide's).
//
// It has two versions of that one glyph. Still by default. While a transfer is actually on its way
// (data-transit) the glyph itself does not change: a blurred light runs along each arrow from left
// to right, both at once, so a still icon never claims activity and landed history alone moves
// nothing.
import type { Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { openTransferWindow } from '../global/cross-chain-transfers'

/** Iconoir "shuffle" (MIT, iconoir-icons/iconoir, `icons/regular/shuffle.svg`), four paths in the
 *  file's order. The two heads are verbatim. The shafts keep the file's endpoints and crossing
 *  point but run flat → corner → straight diagonal → corner → flat instead of one long arc: the
 *  library's own shape, read less round. The component test pins all four. */
const SHAFT_TOP = 'M22 7H18.66A4 4 0 0 0 15.83 8.17L7.17 16.83A4 4 0 0 1 4.34 18H2'
const SHAFT_BOTTOM = 'M22 18H18.66A4 4 0 0 1 15.83 16.83L7.17 8.17A4 4 0 0 0 4.34 7H2'
const HEAD_TOP = 'M20 5C20 5 21.219 6.21895 22 7C21.219 7.78105 20 9 20 9'
const HEAD_BOTTOM = 'M20 20C20 20 21.219 18.781 22 18C21.219 17.219 20 16 20 16'

/** The in-flight light: a blurred halo with a bright core, riding one shaft. It is drawn only when
 *  the button is in transit (`.cc-button__spark` is otherwise transparent). */
function Spark({ shaft }: { shaft: string }) {
  return (
    <g
      className="cc-button__spark"
      // The shafts are drawn from their arrowheads backwards, so the path already starts at the
      // head; the keyframes run the distance from 100% (the tail) down to 0.
      style={{ offsetPath: `path('${shaft}')` }}
    >
      <circle className="cc-button__spark-halo" r="3" />
      <circle className="cc-button__spark-core" r="1.6" />
    </g>
  )
}

export function CrossChainIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="cc-button__icon"
      aria-hidden="true"
    >
      <path d={SHAFT_TOP} />
      <path d={HEAD_TOP} />
      <path d={SHAFT_BOTTOM} />
      <path d={HEAD_BOTTOM} />
      <Spark shaft={SHAFT_TOP} />
      <Spark shaft={SHAFT_BOTTOM} />
    </svg>
  )
}

export function CrossChainStatusButton({
  locale,
  count,
  tone,
  history = false,
}: {
  locale: Locale
  count: number
  tone: 'transit' | 'attention'
  /** Recent arrivals keep the entry reachable after the last transfer lands. */
  history?: boolean
}) {
  if (count <= 0 && !history) return null
  const copy = getCopy(locale).portfolio.assets
  const label =
    count > 0 ? copy.transferButtonLabel.replace('{n}', String(count)) : copy.transferButtonHistory
  return (
    <button
      type="button"
      className="cc-button"
      data-tone={tone}
      data-transit={count > 0 || undefined}
      aria-label={label}
      title={label}
      onClick={() => openTransferWindow('button')}
    >
      <CrossChainIcon />
    </button>
  )
}
