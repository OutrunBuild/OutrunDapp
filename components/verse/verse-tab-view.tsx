// Neutral trading-desk panel builder: maps already-resolved VerseTabData onto the five panel
// components. Shared by the server builder (verse-tab-content.tsx) and the client twin
// (verse-tab-client.tsx) so both paths render the same props and the same null/degrade
// semantics. Imports only the type from the tab loader — no server-only value imports.
import type { ReactNode } from 'react'

import type { VerseTabData } from '@/lib/data/verse-tab-load'

import { ClaimCenterPanel } from './claim-center'
import { claimUnitUsd } from './claim-prices'
import { claimEntitlements } from './claim-rows'
import { DaoPanel, LiquidityPanel, PolPanel } from './verse-tab-panels'
import { VaultPanel } from './verse-vault-panel'

export function buildVerseTabPanelView(data: VerseTabData): ReactNode {
  const { tab, locale, verseIdParam, verse, trade, polPosition, initialView } = data
  switch (tab) {
    case 'liquidity':
      return (
        <LiquidityPanel
          locale={locale}
          verse={verse}
          trade={trade}
          pol={polPosition}
          uAssetUsd={data.uAssetUsd}
        />
      )
    case 'pol':
      return (
        <PolPanel
          locale={locale}
          verse={verse}
          pol={polPosition}
          price={trade.tokenStats.price}
          uAssetUsd={data.uAssetUsd}
        />
      )
    case 'vault':
      return (
        <VaultPanel
          locale={locale}
          verse={verse}
          staking={data.staking}
          initialView={initialView}
          price={trade.tokenStats.price}
          uAssetUsd={data.uAssetUsd}
        />
      )
    case 'dao':
      return <DaoPanel locale={locale} verse={verse} governance={data.governance} />
    case 'claim': {
      const prices = claimUnitUsd({
        uAssetUsd: data.uAssetUsd,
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
          harness={claimEntitlements(polPosition != null, verse.symbol, verse.raiseAsset)}
          prices={prices}
          pendingFees={data.pendingProtocolFees}
          memecoinSymbol={verse.symbol}
          uAssetSymbol={verse.raiseAsset}
        />
      )
    }
    default:
      return null
  }
}
