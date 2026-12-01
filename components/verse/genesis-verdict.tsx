'use client'

/**
 * Genesis verdict displays that follow the view chain: the What's-Next lead and the
 * Fast-reached note re-derive "threshold met" from the same view-chain sources as the
 * meters (`useVerseThresholdMet`). Genesis settles per chain, so a wallet sitting on a met
 * spoke must not read another chain's unmet verdict (the canonical row describes the
 * governance chain alone); with no chain-specific source the server verdict stands.
 */
import type { Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useVerseThresholdMet } from './genesis-live'

export function GenesisActionLead({
  locale,
  fastGenesis,
  deadlinePassed,
  threshold,
  fallbackMet,
}: {
  locale: Locale
  fastGenesis: boolean
  /** Server render snapshot (wall clock vs endsAt) — the same instant the page's advance
   *  CTA hydrated with; deadline is chain-agnostic so no per-chain re-derivation. */
  deadlinePassed: boolean
  /** Min success threshold in uAsset units; null = unread (no per-chain verdict to derive) */
  threshold: number | null
  /** Server verdict over the canonical chain's row (either progress ≥ 100) */
  fallbackMet: boolean
}) {
  const copy = getCopy(locale)
  const thresholdMet = useVerseThresholdMet(threshold, fallbackMet)
  const body = deadlinePassed
    ? thresholdMet
      ? copy.verse.genesisActionMetReady
      : copy.verse.genesisActionMissed
    : fastGenesis && thresholdMet
      ? copy.verse.genesisActionMetReady
      : fastGenesis
        ? copy.verse.genesisActionFast
        : copy.verse.genesisAction
  return <p>{body}</p>
}

export function GenesisFastNote({
  locale,
  threshold,
  fallbackMet,
}: {
  locale: Locale
  /** null = unread threshold; the server fallback verdict stands */
  threshold: number | null
  fallbackMet: boolean
}) {
  const copy = getCopy(locale)
  const thresholdMet = useVerseThresholdMet(threshold, fallbackMet)
  return (
    <p className="threshold-panel__fast" data-reached={thresholdMet || undefined}>
      {thresholdMet
        ? `${copy.verse.fastGenesisReached}. ${copy.verse.fastGenesisReachedNote}`
        : copy.verse.fastGenesisNote}
    </p>
  )
}
