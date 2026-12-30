import type { ReactNode } from 'react'

import Link from 'next/link'

import type { Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { PageIntro } from '../global/page-intro'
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
    <PageIntro title={copy.title} dup={copy.title} sub={copy.sub} aside={hero}>
      <Link data-portfolio-airdrop-link href={localePath(locale, '/airdrop')}>
        {copy.airdropCta}
      </Link>
      {signalStrip}
    </PageIntro>
  )
}
