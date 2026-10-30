'use client'

/**
 * Live overlays for the portfolio page's personal zones (onchain builds): each wrapper mounts
 * the shared ledger probe (live-balances.ts — one network run per account+chain) and swaps the
 * zone's SSR props for the landed rows; before the probe lands (or on fixture builds, where the
 * probe is inert) the SSR props render unchanged, so fixture baselines keep their samples and
 * onchain SSR keeps its accountless empty faces. Every wrapper stays inside UserDataGate on the
 * page — a disconnected wallet never mounts a probe.
 *
 * Cross-chain scope: the probe reads the wallet's current chain only (the wallet provider
 * serves one chain), so live rows carry that chain's leg — the row's chain badge follows the
 * wallet until it switches. The hero's vault-ready leg stays SSR-fed (readyUsd has no memecoin
 * price source; the live rows carry null → the leg stays out of the allocation bar).
 */
import type {
  CdpPosition,
  Locale,
  PortfolioAction,
  UsrSavings,
  VaultRow,
} from '@/lib/data/fixture-repository'

import { getCopy } from '../global/copy'
import { formatAmount } from '../global/signal-ui'
import { ActionZone } from './action-zone'
import { useCrossChainAssetLegs, mergeAssetRows } from './cross-chain-balances'
import type { AssetRowView } from './assets-zone'
import { AssetsZone } from './assets-zone'
import { usePortfolioLedger, type UsdPriceTable, type VerseHead } from './live-balances'
import { SavingsZone, StakedPositionsZone, VaultZone } from './positions-zone'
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
  const ledger = usePortfolioLedger(usdPrices, verseHeads, graphEndpoints)
  // Cross-chain legs: the assets section is cross-chain by contract; the wallet provider's
  // current-chain rows get the other testnet chains' balances merged in as extra chains[] legs.
  // Cross-only uAsset rows keep the family's PSM pair (Convert acts on the current chain, where
  // the dialog reads its balance legs)
  const crossRows = useCrossChainAssetLegs(chains, usdPrices)
  const crossAssets: AssetRowView[] = crossRows.map((asset) => ({
    ...asset,
    psm: asset.kind === 'uasset' ? (ledger?.psmBySymbol[asset.symbol] ?? null) : null,
  }))
  const assets: AssetRowView[] = ledger
    ? mergeAssetRows(
        ledger.assets.map((asset) => ({
          ...asset,
          psm: asset.kind === 'uasset' ? (ledger.psmBySymbol[asset.symbol] ?? null) : null,
        })),
        crossAssets,
      )
    : ssrAssets
  const reserveBalances = ledger ? ledger.reserveBalances : ssrReserveBalances
  return (
    <AssetsZone
      locale={locale}
      assets={assets}
      chains={chains}
      reserveBalances={reserveBalances}
    />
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
  const ledger = usePortfolioLedger(usdPrices, verseHeads, graphEndpoints)
  const rows = ledger ? ledger.savings : ssrRows
  const uAssetBalances = ledger ? ledger.uAssetBalances : ssrUAssetBalances
  return <SavingsZone locale={locale} usrSavings={rows} uAssetBalances={uAssetBalances} />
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
  const ledger = usePortfolioLedger(usdPrices, verseHeads, graphEndpoints)
  const rows = ledger ? ledger.cdpPositions : ssrRows
  const uAssetBalances = ledger ? ledger.uAssetBalances : ssrUAssetBalances
  return <StakedPositionsZone locale={locale} cdpPositions={rows} uAssetBalances={uAssetBalances} />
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
  const ledger = usePortfolioLedger(usdPrices, verseHeads, graphEndpoints)
  const rows = ledger ? ledger.vaultRows : ssrRows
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
  const ledger = usePortfolioLedger(usdPrices, verseHeads, graphEndpoints)
  const actions = ledger ? ledger.actions : ssrActions
  return <ActionZone locale={locale} actions={actions} protectionExits={protectionExits} />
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
  const ledger = usePortfolioLedger(usdPrices, verseHeads, graphEndpoints)
  const signals = ledger ? ledger.signals : ssrSignals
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

/** Net-worth hero with live wallet/savings legs: the probe's rows already carry the SSR price
 *  table, so the USD conversion keeps one snapshot semantics. Zero-total renders nothing (no
 *  zero-value placeholders) — identical to the SSR face. */
export function LiveNetWorthHero({
  locale,
  ssrWalletUsd,
  ssrSavingsUsd,
  vaultReadyUsd,
  usdPrices,
  verseHeads,
  graphEndpoints,
  chains,
}: {
  locale: Locale
  ssrWalletUsd: number
  ssrSavingsUsd: number
  vaultReadyUsd: number
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
  chains: Array<{ chainId: number; name: string }>
}) {
  const copy = getCopy(locale).portfolio
  const ledger = usePortfolioLedger(usdPrices, verseHeads, graphEndpoints)
  // The wallet leg spans the deployed testnets (same legs the assets section merges); the
  // cross-chain rows price off the SSR table, zero-priced legs stay out of the sum
  const crossRows = useCrossChainAssetLegs(chains, usdPrices)
  const crossUsd = crossRows.reduce(
    (sum, asset) => sum + (asset.usdPrice != null ? asset.total * asset.usdPrice : 0),
    0,
  )
  const walletUsd = ledger
    ? ledger.assets.reduce(
          (sum, asset) => sum + (asset.usdPrice != null ? asset.total * asset.usdPrice : 0),
          0,
        ) + crossUsd
    : ssrWalletUsd
  const savingsUsd = ledger
    ? ledger.savings.reduce(
        (sum, vault) => sum + (vault.usdPrice != null ? vault.myAssets * vault.usdPrice : 0),
        0,
      )
    : ssrSavingsUsd

  const totalUsd = walletUsd + savingsUsd + vaultReadyUsd
  const pct = (part: number) => (totalUsd > 0 ? Math.round((part / totalUsd) * 100) : 0)
  // Allocation segments: zero-value segments are not drawn, legend items rounding to 0% are not
  // rendered
  const heroParts = [
    { seg: 'pf-hero__seg--wallet', dot: 'pf-hero__dot--wallet', usd: walletUsd, label: copy.legendWallet },
    { seg: 'pf-hero__seg--savings', dot: 'pf-hero__dot--savings', usd: savingsUsd, label: copy.legendSavings },
    { seg: 'pf-hero__seg--ready', dot: 'pf-hero__dot--ready', usd: vaultReadyUsd, label: copy.legendReady },
  ]
  if (totalUsd <= 0) return null
  return (
    <div className="pf-hero">
      <span className="pf-hero__label">{copy.totalLabel}</span>
      <strong className="pf-hero__value" data-numeric>
        ≈ ${formatAmount(totalUsd, locale)}
      </strong>
      <div className="pf-hero__bar" aria-hidden="true">
        {heroParts
          .filter((part) => part.usd > 0)
          .map((part) => (
            <span key={part.seg} className={part.seg} style={{ flexGrow: part.usd }} />
          ))}
      </div>
      {/* Legend = the allocation's accessible text (color dots map to segment colors) */}
      <p className="pf-hero__legend">
        {heroParts
          .filter((part) => pct(part.usd) > 0)
          .map((part) => (
            <span key={part.dot} className="pf-hero__legend-item">
              <i className={`pf-hero__dot ${part.dot}`} aria-hidden="true" />
              {part.label} <span data-numeric>{pct(part.usd)}%</span>
            </span>
          ))}
      </p>
    </div>
  )
}
