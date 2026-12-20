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

/** On-demand read for a hidden trading-desk panel. Binds only public identifiers from the
 *  page render; the caller supplies the tab key, which is checked against the same whitelist
 *  the URL uses. Reads the same server getters as SSR and degrades to null on failure — the
 *  client renders the existing unavailable line instead of inventing data. */
export async function loadVerseTab(
  input: {
    verseId: string
    verseIdParam: string
    chainId?: number
    locale: Locale
    initialView?: 'withdraw'
  },
  tab: string,
): Promise<ReactNode | null> {
  if (!VERSE_TAB_KEYS.includes(tab as VerseTabKey)) return null
  if (!DECIMAL_ID.test(input.verseId)) return null
  if (input.chainId != null && (!Number.isInteger(input.chainId) || input.chainId <= 0)) return null
  if (input.locale !== 'en' && input.locale !== 'zh') return null
  const locale: Locale = input.locale
  const verseIdParam = DECIMAL_ID.test(input.verseIdParam) ? input.verseIdParam : input.verseId
  try {
    const verse = await getVerse(input.verseId, input.chainId)
    if (!verse) return null
    if (verse.stage !== 'locked' && verse.stage !== 'unlocked') return null
    // Keep the page's view-chain scoping: a requested landed chain resolves to that chain's
    // row; the verse object carries the validated render chain used by the panel getters.
    if (input.chainId != null && verse.chainId !== input.chainId) return null
    const trade = await getVerseTrade(verse.id, input.chainId)
    if (!trade) return null
    const polPosition = await getPolPosition(verse.id, input.chainId)
    return await buildVerseTabPanel(tab as VerseTabKey, {
      locale,
      verseIdParam,
      verse,
      trade,
      polPosition,
      initialView: input.initialView,
    })
  } catch {
    return null
  }
}
