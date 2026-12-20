import type { ReactNode } from 'react'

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
  reserveBalances: Record<string, number>
  usdPrices: UsdPriceTable
  vaultRows: VaultRow[]
  cdpPositions: CdpPosition[]
  participationRows: ParticipationRow[]
  protectionExits: Record<string, ProtectionExitContext>
  hasZoneData: boolean
  /** Force the zone deck to mount when SSR has no personal reads (on-demand fallback); each
   *  zone self-hides and ExploreCta follows the client live-presence store. */
  forceZoneDeck?: boolean
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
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
  reserveBalances,
  usdPrices,
  vaultRows,
  cdpPositions,
  participationRows,
  protectionExits,
  hasZoneData,
  forceZoneDeck = false,
  verseHeads,
  graphEndpoints,
  uAssetBalances,
  walletUsd,
  savingsUsd,
}: PortfolioConnectedViewProps): ReactNode {
  return (
    <>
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
      {!hasZoneData ? <ExploreCta locale={locale} /> : null}

      {/* Mobile zone tab deck: ≤54rem sticky four-segment tabs, one zone shown at a time,
          zero change on desktop; hides along with the four sections when there is no user
          participation — including when every zone's data is empty */}
      <UserDataGate>
        {/* hasZoneData keeps the sample semantics (ExploreCta's !hasZoneData face unchanged);
            the server carries no account data, so the deck also renders for the client-side
            participation scan — every zone self-hides when empty */}
        {hasZoneData || forceZoneDeck || verseHeads.length > 0 ? (
          <PortfolioZoneTabs
            locale={locale}
            initialZone={actions.length > 0 ? 'action' : 'money'}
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
                    ssrReserveBalances={reserveBalances}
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
        ) : null}
      </UserDataGate>
    </>
  )
}
