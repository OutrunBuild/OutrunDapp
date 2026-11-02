import {
  getAssetUsdPrice,
  getCdpPositions,
  getChainVerses,
  getChains,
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
import { executionChainId, getChainConfig } from '@/lib/web3/chains'

import { OutrunShell } from '../global/app-shell'
import { getCopy } from '../global/copy'
import { ConnectWalletCta, ExploreCta } from '../global/connect-wallet-cta'
import { UserDataGate } from '../global/user-data-gate'
import type { ProtectionExitContext } from './protection-exit-dialog'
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
import { ParticipationsZone } from './participations-zone'

/**
 * /portfolio, four sections: (1) to-do (only overdue items with consequences,
 * aggregated by kind) (2) assets & cross-chain (balances per chain + bridge / 1:1 convert /
 * deposit-to-savings dialogs; stranded items are not rendered) (3) positions & savings (CDP
 * staked positions + USR savings card + yield vault holdings table) (4) participations
 * (stage-grouped tables + client-side claimable filter). The signal status row = the page-level
 * signature (summary doubles as navigation, anchors jump straight to sections).
 * Page-head net-worth hero (wallet + savings + vault ready, converted at sample prices + a
 * three-segment allocation bar); the whole six-section
 * sequence sits at space-7 48px. No-user-participation state: when disconnected,
 * the KPI row / net-worth hero / four sections hide entirely (UserDataGate — cards without data
 * do not show, no zero-value placeholders), leaving only the page-head title + subtitle;
 * when disconnected, a yellow connect-wallet CTA appears below
 * the page head (ConnectWalletCta).
 */
export async function PortfolioPage({ locale }: { locale: Locale }) {
  const displayAccount = await getDisplayAccount()
  const copy = getCopy(locale).portfolio
  const signals = await getPortfolioSignals()
  const actions = await getPortfolioActions()
  const chains = (await getChains())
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
  const usrSavings = await getUsrSavings()
  const walletAssets = await getWalletAssets()
  const assets: AssetRowView[] = []
  for (const asset of walletAssets) {
    assets.push({
      ...asset,
      psm: asset.kind === 'uasset' ? await getPsmPair(asset.symbol) : null,
    })
  }
  const uAssetBalances: Record<string, number> = {}
  for (const asset of assets) {
    if (asset.kind === 'uasset') uAssetBalances[asset.symbol] = asset.total
  }
  const reserveBalances = await getReserveBalances()
  // uAsset price table for the live zones (wallet-provider probes price their rows through it;
  // onchain = PSM par / Chainlink feeds, sample = assets.json samples — null hides the USD row)
  const usdPrices = {
    UETH: await getAssetUsdPrice('UETH'),
    UUSD: await getAssetUsdPrice('UUSD'),
    UBNB: await getAssetUsdPrice('UBNB'),
  }

  // Protection-window Exit context: protection rows with a POL position sample =
  // in-page dialog; rows missing from the map → the card's Exit falls back to jumping to the
  // verse page. Price/USD samples feed the split-leg estimation and echo.
  const protectionExits: Record<string, ProtectionExitContext> = {}
  for (const action of actions) {
    if (action.kind !== 'protection' || !action.verse) continue
    // Point read by id (the actions list is small; no full verse pull)
    const verse = await getVerse(action.verse.id)
    const pol = verse ? await getPolPosition(verse.id) : null
    if (!verse || !pol) continue
    protectionExits[verse.id] = {
      verse,
      pol,
      price: verse.currentPrice,
      uAssetUsd:
        assets.find((asset) => asset.kind === 'uasset' && asset.symbol === verse.raiseAsset)
          ?.usdPrice ?? null,
    }
  }

  // Net-worth hero: wallet + savings + vault ready, converted at sample prices
  // (snapshot semantics)
  const walletUsd = assets.reduce(
    (sum, asset) => sum + (asset.usdPrice != null ? asset.total * asset.usdPrice : 0),
    0,
  )
  const savingsUsd = usrSavings.reduce(
    (sum, vault) => sum + (vault.usdPrice != null ? vault.myAssets * vault.usdPrice : 0),
    0,
  )
  const vaultRows = await getVaultRows()
  const vaultReadyUsd = vaultRows.reduce((sum, row) => sum + (row.readyUsd ?? 0), 0)
  const cdpPositions = await getCdpPositions()
  const participationRows = await getParticipationRows()
  // Verse heads for every stage: the participation zone's client scan groups rows by the head's
  // stage (genesis/locked/unlocked), and the ledger probe walks the same heads for the vault
  // clusters and refund legs of settled verses (stage on the head is a subgraph hint — the
  // probe re-reads the struct before trusting it). getChainVerses is one row per verse per
  // chain — dedupe by id, the scan fields are chain-invariant.
  const verseHeads = Array.from(
    new Map(
      (await getChainVerses())
        .map((verse) => [verse.id, verse] as const),
    ).values(),
  ).map((verse) => ({
    id: verse.id,
    symbol: verse.symbol,
    name: verse.name,
    stage: verse.stage,
    raiseAsset: verse.raiseAsset,
    endsAt: verse.endsAt,
    unlockAt: verse.unlockTimeAt,
    unlockedAt: verse.unlockedAt,
    execChain: executionChainId(verse.governanceChain),
  }))
  const participationCandidates = verseHeads
  const hasZoneData =
    actions.length > 0 ||
    assets.length > 0 ||
    usrSavings.length > 0 ||
    cdpPositions.length > 0 ||
    vaultRows.length > 0 ||
    participationRows.length > 0

  return (
    <OutrunShell locale={locale} accountAddress={displayAccount.address}>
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
            vaultReadyUsd={vaultReadyUsd}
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
            onchain builds carry no server account data, so the deck also renders for the
            client-side participation scan — every zone self-hides when empty */}
        {hasZoneData || participationCandidates.length > 0 ? (
        <PortfolioZoneTabs
        locale={locale}
        initialZone={actions.length > 0 ? 'action' : 'money'}
        hasAction={actions.length > 0}
        badges={{ action: signals.actionCount, participations: signals.claimableVerses }}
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
    </OutrunShell>
  )
}
