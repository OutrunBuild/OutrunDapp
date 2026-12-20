import {
  getAssetUsdPrice,
  getCdpPositions,
  getChainVerses,
  getChains,
  getConnectedAccount,
  getPsmPair,
  getPolPosition,
  getPortfolioActions,
  getReserveBalances,
  getPortfolioSignals,
  getDisplayAccount,
  getUsrSavings,
  getVaultRows,
  getParticipationRows,
  getVerse,
  getWalletAssets,
  type Locale,
} from '@/lib/data/site-data'
import { getChainConfig } from '@/lib/web3/chains'

import { OutrunShell } from '../global/app-shell'
import { getCopy } from '../global/copy'
import { ConnectWalletCta, ExploreCta } from '../global/connect-wallet-cta'
import { TransferArrivalToast } from '../global/transfer-arrival-toast'
import { TransferWindow } from '../global/transfer-status-dialog'
import { PortfolioSectionAnchorCleanup } from './section-anchor-cleanup'
import { UserDataGate } from '../global/user-data-gate'
import type { ProtectionExitContext } from './protection-exit-dialog'
import { protectionExitKey } from './protection-exit-key'
import type { AssetRowView } from './assets-zone'
import {
  LiveActionZone,
  LiveAssetsZone,
  LiveNetWorthHero,
  LiveSavingsZone,
  LiveSignalStrip,
  LiveStakedPositionsZone,
  LiveVaultZone,
} from './live-zones'
import { PortfolioZoneTabs } from './portfolio-zone-tabs'
import { verseScanHeads } from './verse-scan-heads'
import { ParticipationsZone } from './participations-zone'

/**
 * /portfolio, four sections: (1) to-do (only overdue items with consequences,
 * aggregated by kind) (2) assets & cross-chain (balances per chain + bridge / 1:1 mint /
 * deposit-to-savings dialogs; stranded items are not rendered) (3) positions & savings (CDP
 * staked positions + USR savings card + yield vault holdings table) (4) participations
 * (stage-grouped tables + client-side claimable filter). The signal status row = the page-level
 * signature (summary doubles as navigation, anchors jump straight to sections).
 * Page-head total-assets hero (wallet + savings legs live via the probe; the participation
 * legs publish from the zone's scan); the whole six-section
 * sequence sits at space-7 48px. No-user-participation state: when disconnected,
 * the KPI row / total-assets hero / four sections hide entirely (UserDataGate — cards without data
 * do not show, no zero-value placeholders), leaving only the page-head title + subtitle;
 * when disconnected, a yellow connect-wallet CTA appears below
 * the page head (ConnectWalletCta).
 */
export async function PortfolioPage({ locale }: { locale: Locale }) {
  const copy = getCopy(locale).portfolio
  // The account cookie is the server's connection signal (written on connect, cleared on
  // disconnect, each followed by router.refresh()). Without it the personal subtree is hidden by
  // UserDataGate in the client anyway — returning only the public shell here keeps the personal
  // getters, verse scans and their props out of the SSR reads and the RSC payload.
  const connectedAccount = await getConnectedAccount()
  if (!connectedAccount) {
    const displayAccount = await getDisplayAccount()
    return (
      <OutrunShell locale={locale} current="portfolio" accountAddress={displayAccount.address}>
        <header className="page-intro">
          <div>
            <h1 className="ax-fault-title">
              {copy.title}
              <span
                className="ax-fault-title__chroma"
                data-dup={copy.title}
                aria-hidden="true"
              />
              <span
                className="ax-fault-title__rip"
                data-dup={copy.title}
                aria-hidden="true"
              />
            </h1>
            <p>{copy.sub}</p>
          </div>
        </header>
        <ConnectWalletCta locale={locale} />
        <ExploreCta locale={locale} />
        <TransferWindow locale={locale} />
        <TransferArrivalToast locale={locale} />
        <PortfolioSectionAnchorCleanup />
      </OutrunShell>
    )
  }

  // Independent reads start together: awaited one by one they chain their network legs into the
  // first screen (this RSC path blocks the route HTML until it returns).
  const [
    displayAccount,
    signals,
    actions,
    allChains,
    usrSavings,
    walletAssets,
    reserveBalances,
    usdPrices,
    vaultRows,
    cdpPositions,
    participationRows,
    chainVerses,
  ] = await Promise.all([
    getDisplayAccount(),
    getPortfolioSignals(),
    getPortfolioActions(),
    getChains(),
    getUsrSavings(),
    getWalletAssets(),
    getReserveBalances(),
    // uAsset price table for the live zones (wallet-provider probes price their rows through it;
    // prices come from UUSD par / Chainlink native-USD feeds — null hides the USD row)
    Promise.all([
      getAssetUsdPrice('UETH'),
      getAssetUsdPrice('UUSD'),
      getAssetUsdPrice('UBNB'),
    ]).then(([UETH, UUSD, UBNB]) => ({ UETH, UUSD, UBNB })),
    getVaultRows(),
    getCdpPositions(),
    getParticipationRows(),
    getChainVerses(),
  ])
  const chains = allChains
    .filter((chain) => chain.env === 'testnet')
    .map((chain) => ({ chainId: chain.chainId, name: chain.name }))
  // SSR-resolved subgraph endpoints per chain (getChainConfig is the server path — client
  // builds carry no endpoint env by design). Null = chain has no provisioned endpoint; the CDP
  // discovery leg degrades to the full-table sweep there. The URL is a public Studio query
  // endpoint — handing it to the browser leaks no credential (a keyed gateway would need a proxy).
  const graphEndpoints: Record<number, string | null> = {}
  for (const chain of chains) {
    const resolved = getChainConfig(chain.chainId)
    graphEndpoints[chain.chainId] = resolved.status === 'ok' ? resolved.config.subgraphEndpoint : null
  }
  const assets: AssetRowView[] = await Promise.all(
    walletAssets.map(async (asset) => ({
      ...asset,
      psm: asset.kind === 'uasset' ? await getPsmPair(asset.symbol) : null,
    })),
  )
  const uAssetBalances: Record<string, number> = {}
  for (const asset of assets) {
    if (asset.kind === 'uasset') uAssetBalances[asset.symbol] = asset.total
  }

  // Protection-window Exit context: protection rows with a POL position sample =
  // in-page dialog; rows missing from the map → the card's Exit falls back to jumping to the
  // verse page. Price/USD samples feed the split-leg estimation and echo.
  const protectionExits: Record<string, ProtectionExitContext> = {}
  const exitReads: Promise<ProtectionExitContext | null>[] = []
  for (const action of actions) {
    if (action.kind !== 'protection' || !action.verse) continue
    // Point read by id (the actions list is small; no full verse pull). One promise per row:
    // the rows read together, each row's POL position after its own verse.
    exitReads.push(
      getVerse(action.verse.id).then(async (verse) => {
        const pol = verse ? await getPolPosition(verse.id) : null
        if (!verse || !pol) return null
        return {
          verse,
          pol,
          chainId: action.chainId,
          price: verse.currentPrice,
          uAssetUsd:
            assets.find((asset) => asset.kind === 'uasset' && asset.symbol === verse.raiseAsset)
              ?.usdPrice ?? null,
        }
      }),
    )
  }
  for (const exit of await Promise.all(exitReads)) {
    if (exit) protectionExits[protectionExitKey(exit.verse.id, exit.chainId)] = exit
  }

  // Net-worth hero: wallet + savings legs, converted at sample prices (snapshot semantics)
  const walletUsd = assets.reduce(
    (sum, asset) => sum + (asset.usdPrice != null ? asset.total * asset.usdPrice : 0),
    0,
  )
  const savingsUsd = usrSavings.reduce(
    (sum, vault) => sum + (vault.usdPrice != null ? vault.myAssets * vault.usdPrice : 0),
    0,
  )
  // Verse heads for every stage: the participation zone's client scan groups rows by the head's
  // stage (genesis/locked/unlocked), and the ledger probe walks the same heads for the vault
  // clusters and refund legs of settled verses (stage on the head is a subgraph hint — the
  // probe re-reads the struct before trusting it). One head per (verse, chain) row — user
  // ledgers are chain-local, so each row scans on its own chain (verseScanHeads).
  const verseHeads = verseScanHeads(chainVerses)
  const participationCandidates = verseHeads
  const hasZoneData =
    actions.length > 0 ||
    assets.length > 0 ||
    usrSavings.length > 0 ||
    cdpPositions.length > 0 ||
    vaultRows.length > 0 ||
    participationRows.length > 0

  return (
    <OutrunShell locale={locale} current="portfolio" accountAddress={displayAccount.address}>
      <header className="page-intro">
        <div>
          <h1 className="ax-fault-title">
            {copy.title}
            <span
              className="ax-fault-title__chroma"
              data-dup={copy.title}
              aria-hidden="true"
            />
            <span
              className="ax-fault-title__rip"
              data-dup={copy.title}
              aria-hidden="true"
            />
          </h1>
          <p>{copy.sub}</p>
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
        </div>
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
      </header>

      {/* The only action below the page head when there is no user participation (disappears
          along with the data cards once connected); connected with every zone empty, the
          explore CTA takes that slot instead */}
      <ConnectWalletCta locale={locale} />
      {!hasZoneData ? <ExploreCta locale={locale} /> : null}

      {/* Mobile zone tab deck: ≤54rem sticky four-segment tabs, one zone shown at a
          time, zero change on desktop; hides along with the four sections when there is no user
          participation — including when every zone's data is empty */}
      <UserDataGate>
        {/* hasZoneData keeps the sample semantics (ExploreCta's !hasZoneData face unchanged);
            the server carries no account data, so the deck also renders for the client-side
            participation scan — every zone self-hides when empty */}
        {hasZoneData || participationCandidates.length > 0 ? (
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
            <ParticipationsZone locale={locale} rows={participationRows} candidates={participationCandidates} />
          ),
        }}
        </PortfolioZoneTabs>
        ) : null}
      </UserDataGate>
      {/* Page-level overlays: the notice and the status window must survive the mobile deck
          hiding a zone wrap, and an empty zone must stay collapsed. */}
      <TransferWindow locale={locale} />
      <TransferArrivalToast locale={locale} />
      <PortfolioSectionAnchorCleanup />
    </OutrunShell>
  )
}
