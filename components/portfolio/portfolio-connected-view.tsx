import type { ReactNode } from 'react'
import { getChainConfig } from '@/lib/web3/chains'

import type {
  CdpPosition,
  Locale,
  ParticipationRow,
  PortfolioAction,
  UsrSavings,
  VaultRow,
} from '@/lib/data/site-data'

import { ConnectWalletCta, ExploreCta } from '../global/connect-wallet-cta'
import { UserDataGate } from '../global/user-data-gate'
import type { AssetRowView } from './assets-zone'
import type { UsdPriceTable, VerseHead } from './live-balances'
import { PortfolioLedgerProvider } from './live-balances'
import type { GraphEndpoints } from './live-zones'
import {
  LiveActionZone,
  LiveAssetsZone,
  LiveNetWorthHero,
  LiveSavingsZone,
  LiveSignalStrip,
  LiveStakedPositionsZone,
  LiveVaultZone,
} from './live-zones'
import { PortfolioPageIntro } from './portfolio-page-intro'
import { PortfolioZoneTabs } from './portfolio-zone-tabs'
import { ParticipationsZone } from './participations-zone'
import type { ProtectionExitContext } from './protection-exit-dialog'

export type PortfolioConnectedViewProps = {
  locale: Locale
  signals: { actionCount: number; claimableVerses: number }
  actions: PortfolioAction[]
  assets: AssetRowView[]
  usrSavings: UsrSavings[]
  chains: Array<{ chainId: number; name: string }>
  usdPrices: UsdPriceTable
  vaultRows: VaultRow[]
  cdpPositions: CdpPosition[]
  participationRows: ParticipationRow[]
  protectionExits: Record<string, ProtectionExitContext>
  hasZoneData: boolean
  verseHeads: VerseHead[]
  uAssetBalances: Record<string, number>
  walletUsd: number
  savingsUsd: number
}

/** Connected /portfolio content (page head + gates + four zones). Shared by the connected SSR
 *  branch and the on-demand fallback action, so both render the same composition and props. */
export function portfolioConnectedView({
  locale,
  signals,
  actions,
  assets,
  usrSavings,
  chains,
  usdPrices,
  vaultRows,
  cdpPositions,
  participationRows,
  protectionExits,
  hasZoneData,
  verseHeads,
  uAssetBalances,
  walletUsd,
  savingsUsd,
}: PortfolioConnectedViewProps): ReactNode {
  // Only public Studio queries are browser-readable under the CSP. Keep gateway URLs
  // server-side; null falls back to the existing RPC-only CDP discovery path.
  const graphEndpoints: GraphEndpoints = {}
  for (const { chainId } of chains) {
    const resolved = getChainConfig(chainId)
    const endpoint = resolved.status === 'ok' ? resolved.config.subgraphEndpoint : null
    graphEndpoints[chainId] = endpoint && /^https:\/\/api\.studio\.thegraph\.com\/query\/\d+\/[\w-]+\/(?:version\/)?[\w.-]+\/?$/.test(endpoint)
      ? endpoint : null
  }
  return (
    <PortfolioLedgerProvider
      usdPrices={usdPrices}
      verseHeads={verseHeads}
      graphEndpoints={graphEndpoints}
    >
      <PortfolioPageIntro
        locale={locale}
        signalStrip={
          <UserDataGate>
            {/* Live strip: the counts swap to the probe's derived to-do rows once landed;
                the server render keeps the SSR counts (the probe only adds connected-wallet rows) */}
            <LiveSignalStrip
              locale={locale}
              ssrSignals={signals}
              usdPrices={usdPrices}
              verseHeads={verseHeads}
              graphEndpoints={graphEndpoints}
            />
          </UserDataGate>
        }
        hero={
          <UserDataGate>
            {/* Live hero: wallet/savings legs swap to the ledger probe's rows once they land;
                the server render keeps the SSR samples (the probe only adds connected-wallet rows) */}
            <LiveNetWorthHero
              locale={locale}
              ssrWalletUsd={walletUsd}
              ssrSavingsUsd={savingsUsd}
              usdPrices={usdPrices}
              verseHeads={verseHeads}
              graphEndpoints={graphEndpoints}
              chains={chains}
            />
          </UserDataGate>
        }
      />

      {/* The only action below the page head when there is no user participation (disappears
          along with the data cards once connected); connected with every zone empty, the
          explore CTA takes that slot instead */}
      <ConnectWalletCta locale={locale} />

      {/* Mobile zone tab deck: ≤54rem sticky four-segment tabs, one zone shown at a time,
          zero change on desktop; hides along with the four sections when there is no user
          participation — including when every zone's data is empty */}
      <UserDataGate>
        {/* Wallet assets and savings exist independently of the Verse index. Mount the
            probes on both connected paths even when no verse heads are available. */}
        <PortfolioZoneTabs
          locale={locale}
          initialZone={actions.length > 0 ? 'action' : 'money'}
          emptyState={!hasZoneData ? <ExploreCta locale={locale} /> : null}
          ssrActions={actions}
          ssrSignals={signals}
          usdPrices={usdPrices}
          verseHeads={verseHeads}
          graphEndpoints={graphEndpoints}
        >
          {{
            action: (
              <LiveActionZone
                locale={locale}
                ssrActions={actions}
                protectionExits={protectionExits}
                usdPrices={usdPrices}
                verseHeads={verseHeads}
                graphEndpoints={graphEndpoints}
              />
            ),
            money: (
              <>
                <LiveAssetsZone
                  locale={locale}
                  ssrAssets={assets}
                  chains={chains}
                  usdPrices={usdPrices}
                  verseHeads={verseHeads}
                  graphEndpoints={graphEndpoints}
                />
                <LiveSavingsZone
                  locale={locale}
                  ssrRows={usrSavings}
                  ssrUAssetBalances={uAssetBalances}
                  usdPrices={usdPrices}
                  verseHeads={verseHeads}
                  graphEndpoints={graphEndpoints}
                />
              </>
            ),
            positions: (
              <>
                <LiveStakedPositionsZone
                  locale={locale}
                  ssrRows={cdpPositions}
                  ssrUAssetBalances={uAssetBalances}
                  usdPrices={usdPrices}
                  verseHeads={verseHeads}
                  graphEndpoints={graphEndpoints}
                />
                <LiveVaultZone
                  locale={locale}
                  ssrRows={vaultRows}
                  usdPrices={usdPrices}
                  verseHeads={verseHeads}
                  graphEndpoints={graphEndpoints}
                />
              </>
            ),
            participations: (
              <ParticipationsZone
                locale={locale}
                rows={participationRows}
                candidates={verseHeads}
              />
            ),
          }}
        </PortfolioZoneTabs>
      </UserDataGate>
    </PortfolioLedgerProvider>
  )
}
