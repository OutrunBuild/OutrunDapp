'use client'

/**
 * Live overlays for the portfolio page's personal zones: each wrapper mounts the shared ledger
 * probe (live-balances.ts — one network run per account+chain, all chains merged) and swaps the
 * zone's SSR props for the landed rows; before the probe lands (or without a connected wallet,
 * where the probe is inert) the SSR props render unchanged, keeping their accountless empty
 * faces. Every wrapper stays inside UserDataGate on the page — a disconnected wallet never
 * mounts a probe.
 *
 * Chain scope: the page is all-chain (brief portfolio.md §3) — the
 * ledger probes every landed chain and merges the rows, each tagged with its chain, so what the
 * page shows never depends on the chain selector. Actions pick their own chain (Mint's chain
 * chips, Bridge's From/To, row-bound CDP/USR/Exit writes). The
 * hero totals wallet + savings + the participation USD total the participations scan publishes
 * (participation-total.ts — refund legs ride it too); legs with no price source (yield-vault
 * memecoin, multi-token incentives) stay out.
 *
 * When PortfolioLedgerProvider wraps the connected page, every wrapper reads that single lifted
 * ledger from context; isolated mounts/tests without the provider fall back to their own hook
 * call. The wrapper components keep hooks unconditional: each branch renders a component with
 * its own fixed hook order.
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
import {
  useAllChainLedger,
  usePortfolioLedgerContext,
  type AllChainLedger,
  type UsdPriceTable,
  type VerseHead,
} from './live-balances'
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

type AssetsProps = {
  locale: Locale
  ssrAssets: AssetRowView[]
  /** Execution chain family — the deployed testnets (bridge dialog from/to) */
  chains: Array<{ chainId: number; name: string }>
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}

function AssetsZoneConnected({
  locale,
  ssrAssets,
  chains,
  usdPrices,
  all,
}: AssetsProps & { all: AllChainLedger }) {
  // The page-chain pick is only Mint's initial chain (its dialog carries chain chips);
  // the page itself is all-chain and the header selector is absent on /portfolio.
  const { pageChainId } = usePageChain()
  const defaultChainId = pageChainId
  const pageLedger = all.byChain[executionChainId(pageChainId)]
  // Cross-chain legs: the assets section is cross-chain by contract; the page chain's rows get
  // the other testnet chains' balances merged in as extra chains[] legs
  const crossRows = useCrossChainAssetLegs(chains, usdPrices, all.byChain)
  const transfers = useBridgeTransfers()
  const mergedAssets: AssetRowView[] =
    pageLedger || crossRows.length > 0
      ? mergeAssetRows(pageLedger?.assets ?? [], crossRows).map((asset) => ({
          ...asset,
          psm: asset.kind === 'uasset' ? (pageLedger?.psmBySymbol[asset.symbol] ?? null) : null,
        }))
      : ssrAssets
  // Per-chain PSM/balance face for Mint: every landed chain contributes its own pair and
  // reserve legs once the account-keyed ledger probe lands.
  const psmByChain: Record<number, Record<string, PsmPair>> = {}
  const reserveBalancesByChain: Record<number, Record<string, number>> = {}
  for (const chain of chains) {
    const ledger = all.byChain[executionChainId(chain.chainId)]
    psmByChain[chain.chainId] = ledger?.psmBySymbol ?? {}
    reserveBalancesByChain[chain.chainId] = ledger?.reserveBalances ?? {}
  }
  // What is on its way still counts: the money left one chain but has not landed on the other,
  // and the row total (plus the page hero) should not dip in between.
  const assets = withInTransit(mergedAssets, transfers, usdPrices)
  return (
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
  )
}

function AssetsZoneStandalone(props: AssetsProps) {
  const all = useAllChainLedger(props.usdPrices, props.verseHeads, props.graphEndpoints)
  return <AssetsZoneConnected {...props} all={all} />
}

export function LiveAssetsZone(props: AssetsProps) {
  const shared = usePortfolioLedgerContext()
  return shared ? (
    <AssetsZoneConnected {...props} all={shared} />
  ) : (
    <AssetsZoneStandalone {...props} />
  )
}

type SavingsProps = {
  locale: Locale
  ssrRows: UsrSavings[]
  ssrUAssetBalances: Record<string, number>
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}

function SavingsZoneConnected({
  locale,
  ssrRows,
  ssrUAssetBalances,
  all,
}: SavingsProps & { all: AllChainLedger }) {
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

function SavingsZoneStandalone(props: SavingsProps) {
  const all = useAllChainLedger(props.usdPrices, props.verseHeads, props.graphEndpoints)
  return <SavingsZoneConnected {...props} all={all} />
}

export function LiveSavingsZone(props: SavingsProps) {
  const shared = usePortfolioLedgerContext()
  return shared ? (
    <SavingsZoneConnected {...props} all={shared} />
  ) : (
    <SavingsZoneStandalone {...props} />
  )
}

type StakedPositionsProps = {
  locale: Locale
  ssrRows: CdpPosition[]
  ssrUAssetBalances: Record<string, number>
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}

function StakedPositionsZoneConnected({
  locale,
  ssrRows,
  ssrUAssetBalances,
  all,
}: StakedPositionsProps & { all: AllChainLedger }) {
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

function StakedPositionsZoneStandalone(props: StakedPositionsProps) {
  const all = useAllChainLedger(props.usdPrices, props.verseHeads, props.graphEndpoints)
  return <StakedPositionsZoneConnected {...props} all={all} />
}

export function LiveStakedPositionsZone(props: StakedPositionsProps) {
  const shared = usePortfolioLedgerContext()
  return shared ? (
    <StakedPositionsZoneConnected {...props} all={shared} />
  ) : (
    <StakedPositionsZoneStandalone {...props} />
  )
}

type VaultProps = {
  locale: Locale
  ssrRows: VaultRow[]
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}

function VaultZoneConnected({
  locale,
  ssrRows,
  all,
}: VaultProps & { all: AllChainLedger }) {
  const rows = all.landed ? all.vaultRows : ssrRows
  return <VaultZone locale={locale} vaultRows={rows} />
}

function VaultZoneStandalone(props: VaultProps) {
  const all = useAllChainLedger(props.usdPrices, props.verseHeads, props.graphEndpoints)
  return <VaultZoneConnected {...props} all={all} />
}

export function LiveVaultZone(props: VaultProps) {
  const shared = usePortfolioLedgerContext()
  return shared ? (
    <VaultZoneConnected {...props} all={shared} />
  ) : (
    <VaultZoneStandalone {...props} />
  )
}

type ActionProps = {
  locale: Locale
  ssrActions: PortfolioAction[]
  protectionExits?: Record<string, ProtectionExitContext>
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}

function ActionZoneConnected({
  locale,
  ssrActions,
  protectionExits,
  all,
}: ActionProps & { all: AllChainLedger }) {
  const actions = all.landed ? all.actions : ssrActions
  // Refund rows are the to-do zone's second kind: the ledger has no SSR face for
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

function ActionZoneStandalone(props: ActionProps) {
  const all = useAllChainLedger(props.usdPrices, props.verseHeads, props.graphEndpoints)
  return <ActionZoneConnected {...props} all={all} />
}

export function LiveActionZone(props: ActionProps) {
  const shared = usePortfolioLedgerContext()
  return shared ? (
    <ActionZoneConnected {...props} all={shared} />
  ) : (
    <ActionZoneStandalone {...props} />
  )
}

type SignalProps = {
  locale: Locale
  ssrSignals: { actionCount: number; claimableVerses: number }
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
}

/** KPI status strip: to-do count + claimable verse count, live-counted from the probe's derived
 *  to-do rows once landed. Zero-data collapses the strip (no zero-value placeholders) — the
 *  same rule the SSR face follows. */
function SignalStripConnected({
  locale,
  ssrSignals,
  all,
}: SignalProps & { all: AllChainLedger }) {
  const copy = getCopy(locale).portfolio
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

function SignalStripStandalone(props: SignalProps) {
  const all = useAllChainLedger(props.usdPrices, props.verseHeads, props.graphEndpoints)
  return <SignalStripConnected {...props} all={all} />
}

export function LiveSignalStrip(props: SignalProps) {
  const shared = usePortfolioLedgerContext()
  return shared ? (
    <SignalStripConnected {...props} all={shared} />
  ) : (
    <SignalStripStandalone {...props} />
  )
}

type HeroProps = {
  locale: Locale
  ssrWalletUsd: number
  ssrSavingsUsd: number
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
  chains: Array<{ chainId: number; name: string }>
}

/** Total-assets hero with live legs: wallet + savings from the all-chain probe (rows carry the SSR
 *  price table, so the USD conversion keeps one snapshot semantics) and the participations
 *  scan's published USD total (locked holdings at pool prices + genesis principal +
 *  refund-stage unrefunded principal). Legs without a price source stay out by the
 *  no-fabrication rule. Zero-total renders nothing (no zero-value placeholders) — identical
 *  to the SSR face. */
function NetWorthHeroConnected({
  locale,
  ssrWalletUsd,
  ssrSavingsUsd,
  usdPrices,
  chains,
  all,
}: HeroProps & { all: AllChainLedger }) {
  const copy = getCopy(locale).portfolio
  // The wallet leg spans the deployed testnets (same legs the assets section merges): the page
  // chain's ledger rows + the cross-chain rows, which price off the SSR table — zero-priced
  // legs stay out of the sum
  const { pageChainId } = usePageChain()
  const pageLedger = all.byChain[executionChainId(pageChainId)]
  const crossRows = useCrossChainAssetLegs(chains, usdPrices, all.byChain)
  const walletAssetsUsd =
    pageLedger || crossRows.length > 0
      ? [...(pageLedger?.assets ?? []), ...crossRows].reduce(
          (sum, asset) => sum + (asset.usdPrice != null ? asset.total * asset.usdPrice : 0),
          0,
        )
      : ssrWalletUsd
  const transfers = useBridgeTransfers()
  // In-flight amounts price off the same table, independent of whether the asset still has an
  // on-chain leg to be summed from.
  const walletUsd = walletAssetsUsd + inTransitUsd(transfers, usdPrices)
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

function NetWorthHeroStandalone(props: HeroProps) {
  const all = useAllChainLedger(props.usdPrices, props.verseHeads, props.graphEndpoints)
  return <NetWorthHeroConnected {...props} all={all} />
}

export function LiveNetWorthHero(props: HeroProps) {
  const shared = usePortfolioLedgerContext()
  return shared ? (
    <NetWorthHeroConnected {...props} all={shared} />
  ) : (
    <NetWorthHeroStandalone {...props} />
  )
}
