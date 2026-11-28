'use client'

// Empty face for a chain the community has not landed on: the ?chain= URL names a
// chain with no registration, so there is no data to render — the hero stays (identity
// is chain-agnostic) and the data area collapses into a notice with one button that
// moves the page back to a landed chain (governance first, else the first landed).
// The wallet follows the pick silently (PageChainProvider); the page-chain mirror on
// this page rewrites ?chain=.
import { getClientChainConfig } from '@/lib/web3/chains'

import type { Locale } from '@/lib/data/site-data'

import { ChainLogoMark } from '../global/chain-icons'
import { getCopy } from '../global/copy'
import { usePageChain } from '../global/page-chain-provider'

export function VerseUnlandedNotice({
  locale,
  targetChain,
}: {
  locale: Locale
  /** Where the switch button lands: governance when it landed, else the first landed chain */
  targetChain: number
}) {
  const copy = getCopy(locale)
  const { setPageChain } = usePageChain()
  const config = getClientChainConfig(targetChain)
  const targetName = config.status === 'ok' ? config.config.viemChain.name : String(targetChain)

  return (
    <section className="verse-chain-gate" aria-labelledby="verse-unlanded-title">
      <div className="empty-state">
        <h2 id="verse-unlanded-title">{copy.verse.chainGateTitle}</h2>
        <p>{copy.verse.chainGateBody}</p>
        {/* The URL rewrite rides the page-chain mirror mounted on this page. */}
        <button
          type="button"
          className="ax-ghost-cta"
          onClick={() => setPageChain(targetChain)}
        >
          {copy.verseDesk.switchChainCta}{' '}
          <ChainLogoMark chainId={targetChain} size={16} aria-hidden="true" />
          {targetName}
        </button>
      </div>
    </section>
  )
}
