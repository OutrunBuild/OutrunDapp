'use client'

/**
 * Live overlays for the portfolio page's personal zones (onchain builds): each wrapper mounts
 * the shared ledger probe (live-balances.ts — one network run per account+chain, all chains
 * merged) and swaps the
 * zone's SSR props for the landed rows; before the probe lands (or without a connected wallet, where the
 * probe is inert) the SSR props render unchanged, so sample baselines keep their samples and
 * onchain SSR keeps its accountless empty faces. Every wrapper stays inside UserDataGate on the
 * page — a disconnected wallet never mounts a probe.
 *
 * Chain scope: the page is all-chain (brief portfolio.md A3; user ruling 2026-11-22) — the
 * ledger probes every landed chain and merges the rows, each tagged with its chain, so what the
 * page shows never depends on the chain selector. Actions pick their own chain (Mint's chain
 * chips, Bridge's From/To, row-bound CDP/USR/Exit writes). The
 * hero totals wallet + savings + the participation USD total the participations scan publishes
 * (participation-total.ts — refund legs ride it too); legs with no price source (yield-vault
 * memecoin, multi-token incentives) stay out.
 */
import type {
  CdpPosition,
  Locale,
  PortfolioAction,
  PsmPair,
  UsrSavings,
  VaultRow,
} from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { formatAmount } from '../global/signal-ui'
import { ActionZone } from './action-zone'
import { useCrossChainAssetLegs, mergeAssetRows } from './cross-chain-balances'
import type { AssetRowView } from './assets-zone'
import { AssetsZone } from './assets-zone'
import { inTransitUsd, withInTransit } from './in-transit-total'
import { useBridgeTransfers } from '../global/cross-chain-transfers'
import { useAllChainLedger, type UsdPriceTable, type VerseHead } from './live-balances'
import { usePageChain } from '../global/page-chain-provider'
import { executionChainId } from '@/lib/web3/chains'
import { useParticipationUsdTotal } from './participation-total'
import { SavingsZone, StakedPositionsZone, VaultZone } from './positions-zone'
import { scrollToPortfolioSection } from './section-anchor'
import type { ProtectionExitContext } from './protection-exit-dialog'

/** SSR-resolved subgraph endpoints per chain (client builds never carry endpoint env — chains.ts).
 *  Null entry = chain has no provisioned endpoint; that chain's CDP discovery degrades to the
 *  full-table sweep. */
export type GraphEndpoints = Record<number, string | null>

export function LiveAssetsZone({
  locale,
  ssrAssets,
  chains,
  ssrReserveBalances,
  usdPrices,
  verseHeads,
  graphEndpoints,
}: {
  locale: Locale
  ssrAssets: AssetRowView[]
  /** Execution chain family — the deployed testnets (bridge dialog from/to) */
  chains: Array<{ chainId: number; name: string }>
  ssrReserveBalances: Record<string, number>
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}) {
  const all = useAllChainLedger(usdPrices, verseHeads, graphEndpoints)
  // The page-chain pick is only Mint's initial chain (its dialog carries chain chips);
  // the page itself is all-chain and the header selector is absent on /portfolio.
  const { pageChainId } = usePageChain()
  const defaultChainId = pageChainId ?? chains[0]?.chainId ?? 1
  const pageLedger = pageChainId == null ? undefined : all.byChain[executionChainId(pageChainId)]
  // Cross-chain legs: the assets section is cross-chain by contract; the page chain's rows get
  // the other testnet chains' balances merged in as extra chains[] legs
  const crossRows = useCrossChainAssetLegs(chains, usdPrices)
  const crossAssets: AssetRowView[] = crossRows.map((asset) => ({
    ...asset,
    psm: asset.kind === 'uasset' ? (pageLedger?.psmBySymbol[asset.symbol] ?? null) : null,
  }))
  const transfers = useBridgeTransfers()
  const mergedAssets: AssetRowView[] = pageLedger
    ? mergeAssetRows(
        pageLedger.assets.map((asset) => ({
          ...asset,
          psm: asset.kind === 'uasset' ? (pageLedger.psmBySymbol[asset.symbol] ?? null) : null,
        })),
        crossAssets,
      )
    : ssrAssets
  // Per-chain PSM/balance face for Mint: every landed chain contributes its own pair and
  // reserve legs; the SSR reserve table only fills the initial chain before the probe lands.
  const psmByChain: Record<number, Record<string, PsmPair>> = {}
  const reserveBalancesByChain: Record<number, Record<string, number>> = {}
  for (const chain of chains) {
    const ledger = all.byChain[executionChainId(chain.chainId)]
    psmByChain[chain.chainId] = ledger?.psmBySymbol ?? {}
    reserveBalancesByChain[chain.chainId] =
      ledger?.reserveBalances ?? (chain.chainId === defaultChainId ? ssrReserveBalances : {})
  }
  // What is on its way still counts: the money left one chain but has not landed on the other,
  // and the row total (plus the page hero) should not dip in between.
  const assets = withInTransit(mergedAssets, transfers, usdPrices)
  return (
    <>
      <AssetsZone
        locale={locale}
        assets={assets}
        transfers={transfers}
        chains={chains}
        psmByChain={psmByChain}
        reserveBalancesByChain={reserveBalancesByChain}
        uAssetBalancesByChain={all.uAssetBalancesByChain}
        defaultChainId={defaultChainId}
      />
    </>
  )
}

export function LiveSavingsZone({
  locale,
  ssrRows,
  ssrUAssetBalances,
  usdPrices,
  verseHeads,
  graphEndpoints,
}: {
  locale: Locale
  ssrRows: UsrSavings[]
  ssrUAssetBalances: Record<string, number>
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}) {
  const all = useAllChainLedger(usdPrices, verseHeads, graphEndpoints)
  // A card's deposit/withdraw balance leg is chain-local: the flat map only serves the SSR rows
  return (
    <SavingsZone
      locale={locale}
      usrSavings={all.landed ? all.savings : ssrRows}
      uAssetBalances={all.landed ? {} : ssrUAssetBalances}
      uAssetBalancesByChain={all.uAssetBalancesByChain}
    />
  )
}

export function LiveStakedPositionsZone({
  locale,
  ssrRows,
  ssrUAssetBalances,
  usdPrices,
  verseHeads,
  graphEndpoints,
}: {
  locale: Locale
  ssrRows: CdpPosition[]
  ssrUAssetBalances: Record<string, number>
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}) {
  const all = useAllChainLedger(usdPrices, verseHeads, graphEndpoints)
  // A row's redeem balance leg is chain-local: the flat map only serves the SSR rows
  return (
    <StakedPositionsZone
      locale={locale}
      cdpPositions={all.landed ? all.cdpPositions : ssrRows}
      uAssetBalances={all.landed ? {} : ssrUAssetBalances}
      uAssetBalancesByChain={all.uAssetBalancesByChain}
    />
  )
}

export function LiveVaultZone({
  locale,
  ssrRows,
  usdPrices,
  verseHeads,
  graphEndpoints,
}: {
  locale: Locale
  ssrRows: VaultRow[]
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}) {
  const all = useAllChainLedger(usdPrices, verseHeads, graphEndpoints)
  const rows = all.landed ? all.vaultRows : ssrRows
  return <VaultZone locale={locale} vaultRows={rows} />
}

export function LiveActionZone({
  locale,
  ssrActions,
  protectionExits,
  usdPrices,
  verseHeads,
  graphEndpoints,
}: {
  locale: Locale
  ssrActions: PortfolioAction[]
  protectionExits?: Record<string, ProtectionExitContext>
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}) {
  const all = useAllChainLedger(usdPrices, verseHeads, graphEndpoints)
  const actions = all.landed ? all.actions : ssrActions
  // Refund rows are the to-do zone's second kind (user ruling): the ledger has no SSR face for
  // them, so nothing landed yet means none to show.
  const refunds = all.landed ? all.refunds : []
  return (
    <ActionZone
      locale={locale}
      actions={actions}
      refunds={refunds}
      protectionExits={protectionExits}
    />
  )
}

/** KPI status strip: to-do count + claimable verse count, live-counted from the probe's derived
 *  to-do rows once landed. Zero-data collapses the strip (no zero-value placeholders) — the
 *  same rule the SSR face follows. */
export function LiveSignalStrip({
  locale,
  ssrSignals,
  usdPrices,
  verseHeads,
  graphEndpoints,
}: {
  locale: Locale
  ssrSignals: { actionCount: number; claimableVerses: number }
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}) {
  const copy = getCopy(locale).portfolio
  const all = useAllChainLedger(usdPrices, verseHeads, graphEndpoints)
  const signals = all.landed ? all.signals : ssrSignals
  const signalItems = [
    { href: '#pf-actions', tone: 'warning', label: copy.signals.todo, value: signals.actionCount },
    {
      href: '#pf-participations',
      tone: 'success',
      label: copy.signals.claimable,
      value: signals.claimableVerses,
    },
  ]
  const hasSignals = signals.actionCount > 0 || signals.claimableVerses > 0
  if (!hasSignals) return null
  return (
    <nav className="pf-kpi" aria-label={copy.signals.groupLabel}>
      {signalItems.map((item) => (
        <a
          key={`${item.href}-${item.tone}`}
          href={item.href}
          data-tone={item.tone}
          data-zero={item.value === 0 || undefined}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            // These chips are in-page navigation even when the target section is absent.
            event.preventDefault()
            scrollToPortfolioSection(item.href)
          }}
        >
          <span className="pf-kpi__label">
            <i aria-hidden="true" />
            {item.label}
          </span>
          <strong data-numeric>{item.value}</strong>
        </a>
      ))}
    </nav>
  )
}

/** Total-assets hero with live legs: wallet + savings from the all-chain probe (rows carry the SSR
 *  price table, so the USD conversion keeps one snapshot semantics) and the participations
 *  scan's published USD total (locked holdings at pool prices + genesis principal +
 *  refund-stage unrefunded principal). Legs without a price source stay out by the
 *  no-fabrication rule. Zero-total renders nothing (no zero-value placeholders) — identical
 *  to the SSR face. */
export function LiveNetWorthHero({
  locale,
  ssrWalletUsd,
  ssrSavingsUsd,
  usdPrices,
  verseHeads,
  graphEndpoints,
  chains,
}: {
  locale: Locale
  ssrWalletUsd: number
  ssrSavingsUsd: number
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
  chains: Array<{ chainId: number; name: string }>
}) {
  const copy = getCopy(locale).portfolio
  const all = useAllChainLedger(usdPrices, verseHeads, graphEndpoints)
  // The wallet leg spans the deployed testnets (same legs the assets section merges): the page
  // chain's ledger rows + the cross-chain rows, which price off the SSR table — zero-priced
  // legs stay out of the sum
  const { pageChainId } = usePageChain()
  const pageLedger = pageChainId == null ? undefined : all.byChain[executionChainId(pageChainId)]
  const crossRows = useCrossChainAssetLegs(chains, usdPrices)
  const crossUsd = crossRows.reduce(
    (sum, asset) => sum + (asset.usdPrice != null ? asset.total * asset.usdPrice : 0),
    0,
  )
  const transfers = useBridgeTransfers()
  // In-flight amounts price off the same table, independent of whether the asset still has an
  // on-chain leg to be summed from.
  const inTransit = inTransitUsd(transfers, usdPrices)
  const walletUsd = pageLedger
    ? pageLedger.assets.reduce(
        (sum, asset) => sum + (asset.usdPrice != null ? asset.total * asset.usdPrice : 0),
        0,
      ) + crossUsd + inTransit
    : ssrWalletUsd + inTransit
  // The savings leg is all-chain (every landed chain's cards)
  const savingsUsd = all.landed ? all.savingsUsd : ssrSavingsUsd

  // Participation legs (locked holdings + genesis/refund-unrefunded principal) publish from
  // the zone's scan; null = not landed / nothing priced yet — the leg joins the total when
  // it lands
  const participationsUsd = useParticipationUsdTotal() ?? 0

  const totalUsd = walletUsd + savingsUsd + participationsUsd
  if (totalUsd <= 0) return null
  return (
    <div className="pf-hero">
      <span className="pf-hero__label">{copy.totalLabel}</span>
      <strong className="pf-hero__value" data-numeric>
        ≈ ${formatAmount(totalUsd, locale)}
      </strong>
    </div>
  )
}
