'use client'

// A write session warmed during Genesis carries zero yieldVault/governor: the launcher writes
// them only when changeStage deploys the verse's contracts. A page that renders locked/unlocked
// must not keep serving that entry, so the page's own stage (server render or router.refresh)
// drives the drop. This also covers a stage advanced by another account or tab: the cache is
// corrected the moment this page can show post-launch actions — no clock, no polling.
import { useEffect } from 'react'

import type { Verse } from '@/lib/data/site-data'

import { invalidateUndeployedVerseSession } from '../global/write-session'

export function VerseSessionStageSync({
  verseId,
  stage,
}: {
  /** Canonical numeric verse id (the session cache's key segment) */
  verseId: string
  stage: Verse['stage']
}) {
  useEffect(() => {
    if (stage === 'locked' || stage === 'unlocked') invalidateUndeployedVerseSession(verseId)
  }, [verseId, stage])
  return null
}
