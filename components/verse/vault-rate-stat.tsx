'use client'

import type { Locale } from '@/lib/data/fixture-repository'

import { getCopy } from '../global/copy'
import { fmtTokenAmount } from '../global/amount-format'
import { useVerseBalances } from './trade-balances'

/**
 * Exchange-rate stat of the vault overview as a client shell: renders the server snapshot and
 * overrides it with the probe's live vault-wide rate once a connected wallet reads it. The
 * mount joins the shared probe run (no extra network round next to VaultActions) and re-reads
 * on any confirmed verse write; unconnected and fixture visitors keep the SSR value.
 */
export function VaultRateStat({
  locale,
  ssrRate,
  symbol,
  shareSymbol,
  verseId,
  governanceChain,
}: {
  locale: Locale
  /** Server snapshot (30s config cache) — the fallback when no live read exists */
  ssrRate: number
  symbol: string
  shareSymbol: string
  verseId: string
  governanceChain: number
}) {
  const copy = getCopy(locale).verseDesk
  const live = useVerseBalances({ verseId, governanceChain })
  const rate = live?.vault?.assetsPerShare ?? ssrRate
  return (
    <div>
      <dt>{copy.exchangeRate}</dt>
      <dd>
        1 <span className="ax-ticker">{shareSymbol}</span> ≈ {fmtTokenAmount(rate, locale)}{' '}
        <span className="ax-ticker">{symbol}</span>
      </dd>
    </div>
  )
}
