import type { ReactNode } from 'react'

import Link from 'next/link'

import type { Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { localePath } from '../global/routes'

/** Shared /portfolio page head: the title/sub block and the two header slots the connected
 *  view fills with the live signal strip (inside the text column) and the net-worth hero
 *  (right column). The unconnected shell leaves both slots empty. */
export function PortfolioPageIntro({
  locale,
  signalStrip,
  hero,
}: {
  locale: Locale
  signalStrip?: ReactNode
  hero?: ReactNode
}) {
  const copy = getCopy(locale).portfolio
  return (
    <header className="page-intro">
      <div>
        <h1 className="ax-fault-title">
          {copy.title}
          <span className="ax-fault-title__chroma" data-dup={copy.title} aria-hidden="true" />
          <span className="ax-fault-title__rip" data-dup={copy.title} aria-hidden="true" />
        </h1>
        <p>{copy.sub}</p>
        <Link data-portfolio-airdrop-link href={localePath(locale, '/airdrop')}>
          {copy.airdropCta}
        </Link>
        {signalStrip}
      </div>
      {hero}
    </header>
  )
}
