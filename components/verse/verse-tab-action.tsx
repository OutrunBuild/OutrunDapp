'use server'

import type { ReactNode } from 'react'

import {
  getPolPosition,
  getVerse,
  getVerseTrade,
  type Locale,
} from '@/lib/data/site-data'

import { VERSE_TAB_KEYS } from '../global/routes'
import { buildVerseTabPanel } from './verse-tab-content'
import type { VerseTabKey } from './verse-tabs'

const DECIMAL_ID = /^\d+$/
const MAX_UINT256_DIGITS = 78

type VerseTabActionInput = {
  verseId: string
  chainId?: number
  locale: Locale
  initialView?: 'withdraw'
}

function parseInput(value: unknown): VerseTabActionInput | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.verseId !== 'string') return null
  if (record.verseId.length === 0 || record.verseId.length > MAX_UINT256_DIGITS) return null
  if (!DECIMAL_ID.test(record.verseId)) return null
  // Canonicalize decimal ids once: the data layer normalizes leading zeros to the verse id
  // carried on the returned Verse, and downstream getters key React.cache on that id.
  const verseId = record.verseId.replace(/^0+(?=\d)/, '')
  let chainId: number | undefined
  if (record.chainId !== undefined) {
    if (typeof record.chainId !== 'number' || !Number.isInteger(record.chainId) || record.chainId <= 0) {
      return null
    }
    chainId = record.chainId
  }
  if (record.locale !== 'en' && record.locale !== 'zh') return null
  let initialView: 'withdraw' | undefined
  if (record.initialView !== undefined) {
    if (record.initialView !== 'withdraw') return null
    initialView = record.initialView
  }
  return { verseId, chainId, locale: record.locale, initialView }
}

/** On-demand read for a hidden trading-desk panel. Binds only public identifiers from the
 *  page render; the caller supplies the tab key, which is checked against the same whitelist
 *  the URL uses. Reads the same server getters as SSR and degrades to null on failure — the
 *  client renders the existing unavailable line instead of inventing data. */
export async function loadVerseTab(input: unknown, tab: unknown): Promise<ReactNode | null> {
  if (typeof tab !== 'string' || !VERSE_TAB_KEYS.includes(tab as VerseTabKey)) return null
  const parsed = parseInput(input)
  if (!parsed) return null
  const { verseId, chainId, locale, initialView } = parsed
  try {
    const verse = await getVerse(verseId, chainId)
    if (!verse) return null
    if (verse.stage !== 'locked' && verse.stage !== 'unlocked') return null
    // Keep the page's view-chain scoping: a requested landed chain resolves to that chain's
    // row; the verse object carries the validated render chain used by the panel getters.
    if (chainId != null && verse.chainId !== chainId) return null
    const trade = await getVerseTrade(verse.id, chainId)
    if (!trade) return null
    const polPosition = await getPolPosition(verse.id, chainId)
    return await buildVerseTabPanel(tab as VerseTabKey, {
      locale,
      verseIdParam: verse.id,
      verse,
      trade,
      polPosition,
      initialView,
    })
  } catch {
    return null
  }
}
