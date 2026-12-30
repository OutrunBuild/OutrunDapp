import type { ReactNode } from 'react'

import {
  getAssetUsdPrice,
  getGovernanceState,
  getPendingProtocolFees,
  getStaking,
  type GovernanceState,
  type Locale,
  type PendingProtocolFees,
  type PolPosition,
  type Staking,
  type Verse,
  type VerseTrade,
} from '@/lib/data/site-data'
import type { VerseTabData } from '@/lib/data/verse-tab-load'
import type { VerseTabKey } from './verse-tabs'

import { buildVerseTabPanelView } from './verse-tab-view'

export type VerseTabBase = {
  locale: Locale
  verseIdParam: string
  verse: Verse
  trade: VerseTrade
  polPosition: PolPosition | null
  initialView?: 'withdraw'
}

/** Data an initial page fan-out may already have fetched for the active panel. The presence
 *  of a key (even when its value is null) says the read ran; an absent key means the builder
 *  must run the getter itself. */
export type VerseTabPrefetched = {
  staking?: Staking | null
  governance?: GovernanceState | null
  pendingProtocolFees?: PendingProtocolFees | null
  uAssetUsd?: number | null
}

/** Build one locked/unlocked trading-desk panel from already-known base data. Shared by the
 *  initial server render and the on-demand tab action so both paths render the same props and
 *  the same null/degrade semantics; the panel switch itself lives in the neutral view builder. */
export async function buildVerseTabPanel(
  tab: VerseTabKey,
  base: VerseTabBase,
  prefetched: VerseTabPrefetched = {},
): Promise<ReactNode | null> {
  const { locale, verseIdParam, verse, trade, polPosition, initialView } = base

  // The USD sample rides as a prop now (panels are client-renderable for the parallel
  // tab-data route); its read is cached, so the builder is its single owner. The DAO panel
  // has no USD leg and must not pay the read.
  const uAssetUsd =
    tab === 'dao'
      ? null
      : 'uAssetUsd' in prefetched
        ? (prefetched.uAssetUsd ?? null)
        : await getAssetUsdPrice(verse.raiseAsset)
  const staking =
    tab === 'vault'
      ? 'staking' in prefetched
        ? (prefetched.staking ?? null)
        : await getStaking(verse.id, verse.chainId, verse)
      : null
  const governance =
    tab === 'dao'
      ? 'governance' in prefetched
        ? (prefetched.governance ?? null)
        : await getGovernanceState(verse.id, verse.chainId, verse)
      : null
  const pendingProtocolFees =
    tab === 'claim'
      ? 'pendingProtocolFees' in prefetched
        ? (prefetched.pendingProtocolFees ?? null)
        : await getPendingProtocolFees(verse.id, verse.chainId, verse)
      : null

  const data: VerseTabData = {
    tab,
    locale,
    verseIdParam,
    verse,
    trade,
    polPosition,
    staking,
    governance,
    pendingProtocolFees,
    uAssetUsd,
    initialView,
  }
  return buildVerseTabPanelView(data)
}
