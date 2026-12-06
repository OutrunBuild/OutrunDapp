/**
 * (2) Assets & cross-chain zone (cross-chain lives inside Portfolio, there is no
 * standalone /bridge page; balances = a Data surface panel (bridgeable rows: uAsset section
 * first, Credit section behind a divider nameplate).
 * The rows stay plain ledgers: a transfer on its way prints nothing here. Its amount is folded
 * into the row total (in-transit-total.ts), and the only surface that talks about it is the card
 * header's status button, which takes the place of the asset count.
 */
import type { PsmPair, WalletAsset, Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { ChainLogoMark } from '../global/chain-icons'
import { TokenIconMark } from '../global/token-icons'
import { formatAmount, formatMarketCap, SectionHeading } from '../global/signal-ui'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { BridgeTransferView } from '../global/cross-chain-transfers'
import { AssetActionsSheet, BridgeDialog, MintDialog } from './portfolio-dialogs'
import { CrossChainStatusButton } from './cross-chain-status-button'
import type { AssetWithInTransit } from './in-transit-total'

export type AssetRowView = WalletAsset & {
  /** PSM pair (Mint entry); null = no pair, the action is not rendered */
  psm: PsmPair | null
}

/**
 * Asset row: desktop = tile | identity + chain distribution | total + fiat | inline buttons;
 * mobile = a pure ledger single line (chain distribution numbers give way to chain badges,
 * buttons give way to a full-row hit layer) — tapping the row opens the bottom action panel
 * (chain distribution detail + Mint/Bridge), normalizing the row-height rhythm. The trigger
 * cannot serve double duty: the desktop button and the panel CTA are two independent instances,
 * each opening/closing without affecting the other.
 */
function AssetRow({
  locale,
  asset,
  chains,
  psmByChain,
  reserveBalancesByChain,
  uAssetBalancesByChain,
  defaultChainId,
}: {
  locale: Locale
  asset: AssetRowView
  /** Execution chain family — the deployed testnets (bridge dialog from/to) */
  chains: Array<{ chainId: number; name: string }>
  /** Per-chain PSM pairs by uAsset symbol (Mint dialog chain chips) */
  psmByChain: Record<number, Record<string, PsmPair>>
  /** Per-chain reserve-token balances, by symbol (Mint dialog Max legs) */
  reserveBalancesByChain: Record<number, Record<string, number>>
  /** Per-chain uAsset balances (successful reads only; absent chain/symbol = unknown) */
  uAssetBalancesByChain: Readonly<Record<number, Record<string, number>>>
  /** Initial Mint chain (stored page chain; the dialog can switch freely) */
  defaultChainId: number
}) {
  const copy = getCopy(locale).portfolio.assets
  const balancesByChain = asset.chains.map((chain) => ({
    chainId: chain.chainId,
    name: chain.chainName,
    amount: chain.amount,
  }))
  // Per-chain face for Mint: the selected chain's pair/balances drive the whole dialog.
  // Balance legs come from the ledger's successful reads (a real zero is 0; an unread
  // chain/symbol is null — never a fabricated zero). The SSR pair fills its own chain until
  // the all-chain probe lands.
  const psmByChainForAsset: Record<number, PsmPair | null> = {}
  const uAssetBalanceByChain: Record<number, number | null> = {}
  for (const chain of chains) {
    psmByChainForAsset[chain.chainId] =
      psmByChain[chain.chainId]?.[asset.symbol] ??
      (asset.psm?.chainId === chain.chainId ? asset.psm : null)
    uAssetBalanceByChain[chain.chainId] =
      uAssetBalancesByChain[chain.chainId]?.[asset.symbol] ?? null
  }
  const hasPair = chains.some((chain) => psmByChainForAsset[chain.chainId] != null)
  const fallbackReserveSymbol =
    chains
      .map((chain) => psmByChainForAsset[chain.chainId])
      .find((candidate): candidate is PsmPair => candidate != null)?.reserveSymbol ?? ''
  const mint =
    asset.kind === 'uasset' && hasPair ? (
      <MintDialog
        locale={locale}
        triggerLabel={copy.mintCta}
        uAssetSymbol={asset.symbol}
        reserveSymbol={fallbackReserveSymbol}
        chains={chains}
        psmByChain={psmByChainForAsset}
        uAssetBalanceByChain={uAssetBalanceByChain}
        reserveBalancesByChain={reserveBalancesByChain}
        defaultChainId={defaultChainId}
      />
    ) : null
  const bridge = (
    <BridgeDialog
      locale={locale}
      triggerLabel={copy.bridgeCta}
      assetSymbol={asset.symbol}
      kind={asset.kind}
      chains={chains}
      balancesByChain={balancesByChain}
    />
  )

  return (
    <li className="pf-asset-row" data-kind={asset.kind}>
      {/* Asset identity = token icon (a chain badge expresses chain membership,
          not the asset, so it is not used for the identity slot). Chain badges remain in the
          chain-distribution row below (hover = chain name) */}
      <span className="pf-asset-row__tile">
        <TokenIconMark symbol={asset.symbol} size={36} aria-hidden="true" />
      </span>
      <div className="pf-asset-row__id">
        <strong className="ax-ticker">{asset.symbol}</strong>
        <span className="pf-asset-row__chains">
          {asset.chains.map((chain) => (
            <span key={chain.chainId} className="pf-asset-row__chain">
              <Tooltip>
                <TooltipTrigger aria-label={chain.chainName} className="pf-asset-row__icon-trigger">
                  <ChainLogoMark chainId={chain.chainId} size={20} />
                </TooltipTrigger>
                <TooltipContent>{chain.chainName}</TooltipContent>
              </Tooltip>
              <span data-numeric>{formatAmount(chain.amount, locale, true)}</span>
            </span>
          ))}
        </span>
      </div>
      <div className="pf-asset-row__balance">
        <span className="pf-asset-row__total" data-numeric>
          {formatAmount(asset.total, locale, true)}
        </span>
        {asset.usdPrice != null ? (
          <span className="pf-asset-row__sub" data-numeric>
            ≈ ${formatMarketCap(asset.total * asset.usdPrice)}
          </span>
        ) : null}
      </div>
      <div className="pf-asset-row__actions">
        {mint}
        {bridge}
      </div>
      {/* Mobile full-row hit layer (shown ≤54rem): opens the bottom action panel; on desktop the
          display:none buttons keep handling the actions */}
      <AssetActionsSheet
        locale={locale}
        title={asset.symbol}
        triggerLabel={`${asset.symbol} · ${copy.sheetLabel}`}
        chains={balancesByChain}
      >
        {mint}
        {bridge}
      </AssetActionsSheet>
    </li>
  )
}

export function AssetsZone({
  locale,
  assets,
  transfers,
  chains,
  psmByChain,
  reserveBalancesByChain,
  uAssetBalancesByChain,
  defaultChainId,
}: {
  locale: Locale
  /** Rows already carrying their in-transit amounts (see withInTransit) */
  assets: AssetWithInTransit[]
  /** Cross-chain transfers of the connected wallet; the header button exists only while some are on their way */
  transfers: readonly BridgeTransferView[]
  /** Execution chain family — the deployed testnets (bridge dialog from/to) */
  chains: Array<{ chainId: number; name: string }>
  /** Per-chain PSM pairs by uAsset symbol (Mint dialog chain chips) */
  psmByChain: Record<number, Record<string, PsmPair>>
  /** Per-chain reserve-token balances, by symbol (Mint dialog Max legs) */
  reserveBalancesByChain: Record<number, Record<string, number>>
  /** Per-chain uAsset balances (successful reads only; absent chain/symbol = unknown) */
  uAssetBalancesByChain: Readonly<Record<number, Record<string, number>>>
  /** Initial Mint chain (stored page chain; the dialog can switch freely) */
  defaultChainId: number
}) {
  const copy = getCopy(locale).portfolio.assets
  const inFlight = transfers.filter((transfer) => transfer.phase !== 'arrived')
  const hasHistory = transfers.some((transfer) => transfer.phase === 'arrived')
  const attention = inFlight.some(
    (transfer) => transfer.phase === 'delayed' || transfer.phase === 'stuck',
  )
  const bridgeable = assets.filter((asset) => asset.bridgeable)
  // Zero bridgeable rows unmount the whole zone — no empty shell card
  if (bridgeable.length === 0) return null
  // Credit family and uAsset family split into sections: uAsset first,
  // the Credit group carries a divider nameplate
  const uassetRows = bridgeable.filter((asset) => asset.kind === 'uasset')
  const creditRows = bridgeable.filter((asset) => asset.kind === 'credit')
  const rowProps = {
    locale,
    chains,
    psmByChain,
    reserveBalancesByChain,
    uAssetBalancesByChain,
    defaultChainId,
  }

  return (
    <section className="pf-assets" id="pf-assets" aria-labelledby="pf-assets-title">
      <SectionHeading id="pf-assets-title" title={copy.title} description={copy.sub} />
      <div className="pf-panel">
        <header className="pf-panel__bar">
          <span>{copy.balancesLabel}</span>
          <CrossChainStatusButton
            locale={locale}
            count={inFlight.length}
            tone={attention ? 'attention' : 'transit'}
            history={hasHistory}
          />
        </header>
        <ul className="pf-assets__list">
          {uassetRows.map((asset) => (
            <AssetRow key={asset.assetId} asset={asset} {...rowProps} />
          ))}
        </ul>
        {creditRows.length > 0 ? (
          <>
            <div className="pf-assets__group">{copy.creditGroup}</div>
            <ul className="pf-assets__list">
              {creditRows.map((asset) => (
                <AssetRow key={asset.assetId} asset={asset} {...rowProps} />
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </section>
  )
}
