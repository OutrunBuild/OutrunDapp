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
import type { VerseTabKey } from './verse-tabs'

import { ClaimCenterPanel } from './claim-center'
import { claimUnitUsd } from './claim-prices'
import { claimEntitlements } from './claim-rows'
import { DaoPanel, LiquidityPanel, PolPanel } from './verse-tab-panels'
import { VaultPanel } from './verse-vault-panel'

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
 *  must run the getter itself (the on-demand server action path). */
export type VerseTabPrefetched = {
  staking?: Staking | null
  governance?: GovernanceState | null
  pendingProtocolFees?: PendingProtocolFees | null
  uAssetUsd?: number | null
}

/** Build one locked/unlocked trading-desk panel from already-known base data. Shared by the
 *  initial server render and the on-demand tab action so both paths render the same props and
 *  the same null/degrade semantics. */
export async function buildVerseTabPanel(
  tab: VerseTabKey,
  base: VerseTabBase,
  prefetched: VerseTabPrefetched = {},
): Promise<ReactNode | null> {
  const { locale, verseIdParam, verse, trade, polPosition, initialView } = base

  switch (tab) {
    case 'liquidity':
      return <LiquidityPanel locale={locale} verse={verse} trade={trade} pol={polPosition} />
    case 'pol':
      return <PolPanel locale={locale} verse={verse} pol={polPosition} price={trade.tokenStats.price} />
    case 'vault': {
      const staking =
        'staking' in prefetched
          ? (prefetched.staking ?? null)
          : await getStaking(verse.id, verse.chainId)
      return (
        <VaultPanel
          locale={locale}
          verse={verse}
          staking={staking}
          myMemecoin={polPosition?.myMemecoin ?? null}
          initialView={initialView}
          price={trade.tokenStats.price}
        />
      )
    }
    case 'dao': {
      const governance =
        'governance' in prefetched
          ? (prefetched.governance ?? null)
          : await getGovernanceState(verse.id, verse.chainId)
      return <DaoPanel locale={locale} verse={verse} governance={governance} />
    }
    case 'claim': {
      const pendingFees =
        'pendingProtocolFees' in prefetched
          ? (prefetched.pendingProtocolFees ?? null)
          : await getPendingProtocolFees(verse.id, verse.chainId)
      const uAssetUsd =
        'uAssetUsd' in prefetched
          ? (prefetched.uAssetUsd ?? null)
          : await getAssetUsdPrice(verse.raiseAsset)
      const prices = claimUnitUsd({
        uAssetUsd,
        memecoinPriceUAsset: trade.tokenStats.price,
        pol: polPosition,
        unlocked: verse.stage === 'unlocked',
      })
      return (
        <ClaimCenterPanel
          locale={locale}
          verseIdParam={verseIdParam}
          governanceChain={verse.governanceChain}
          viewChain={verse.chainId}
          deployedChainIds={verse.deployedChainIds}
          harness={claimEntitlements(polPosition, verse.symbol, verse.raiseAsset)}
          prices={prices}
          pendingFees={pendingFees}
          memecoinSymbol={verse.symbol}
          uAssetSymbol={verse.raiseAsset}
        />
      )
    }
    default:
      return null
  }
}
