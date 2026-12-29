'use client'

/**
 * (3) OutStake three sections (positions/savings/yield vault are separate sections, not
 * mixed): staked positions = OutrunStakingPositionUpgradeable
 * (stakeForGenesis atomic open + redeem); savings = OutrunUSRVaultUpgradeable (deposit/withdraw
 * + usrRate/accrualIndex); yield vault = Memeverse MemecoinYieldVault (requestRedeem →
 * REDEEM_DELAY → redeem/withdraw to claim back; **no incentive feature on the vault** — periodic
 * incentives belong to GovernanceCycleIncentivizerUpgradeable.claimReward and appear only in the
 * (1) to-do aggregation card). Vault row actions deep-link to the verse vault tab (Memeverse
 * domain actions live on the verse page).
 *
 * All-chain (brief portfolio.md §3): rows arrive from every landed
 * chain. Savings cards and CDP rows already carry their chain; a chain-bound action (CDP
 * redeem, USR deposit/withdraw) executes on ITS row's chain — the dialog takes the row's chain
 * and the wallet follows silently — and a row's uAsset balance leg reads that same chain.
 * Vault rows carry the chain mark and their links open the verse page on it.
 */
import Link from 'next/link'
import { Fragment, useState } from 'react'

import type {
  CdpPosition,
  UsrSavings,
  VaultRow,
  Locale,
} from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { ChainLogoMark } from '../global/chain-icons'
import { hasSourceIcon, SourceIconMark, TokenIconMark } from '../global/token-icons'
import { verseHref } from '../global/routes'
import { RowChainMark, rowChainParam } from './row-chain'
import { formatAmount, formatMarketCap, formatPercent, SectionHeading } from '../global/signal-ui'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { CdpRedeemDialog, UsrSavingsDialog } from './portfolio-dialogs'

/** Balance maps a zone reads a row's uAsset leg from: the flat SSR map, plus the live
 *  all-chain face's per-chain maps (dialog balance legs are chain-local). */
type BalanceMaps = {
  uAssetBalances: Record<string, number>
  uAssetBalancesByChain?: Readonly<Record<number, Record<string, number>>>
}

/** A row's uAsset balance on ITS chain; the flat map only serves SSR sample rows. */
function balanceOn(maps: BalanceMaps, chainId: number, symbol: string): number | null {
  return maps.uAssetBalancesByChain?.[chainId]?.[symbol] ?? maps.uAssetBalances[symbol] ?? null
}

/**
 * (3) Staked positions (panel + table layout): position fact sets
 * are homogeneous (chain / collateral / debt / yield source / single action), row count grows
 * linearly with genesis participation — homogeneous many-row single-action uses a table (the
 * contract's redeem(positionId) operates per position, no batching).
 * Chain filter = in-component client state (URL ?chain navigation would cause a full page
 * refresh; the filter swaps only the table content); the nameplate row = count + debt total per
 * uAsset family (the uAsset is each family's anchor).
 */
export function StakedPositionsZone({
  locale,
  cdpPositions,
  uAssetBalances,
  uAssetBalancesByChain,
}: BalanceMaps & {
  locale: Locale
  cdpPositions: CdpPosition[]
}) {
  const copy = getCopy(locale).portfolio.positions
  const [chainFilter, setChainFilter] = useState<number | null>(null)
  const [selectedPosition, setSelectedPosition] = useState<CdpPosition | null>(null)
  const [redeemOpen, setRedeemOpen] = useState(false)
  const openRedeem = (position: CdpPosition): void => {
    setSelectedPosition(position)
    setRedeemOpen(true)
  }
  if (cdpPositions.length === 0) return null

  const chainList = [...new Map(cdpPositions.map((p) => [p.chainId, p.chainName]))]
  const filterActive = chainFilter != null && chainList.some(([id]) => id === chainFilter)
  const visible = filterActive
    ? cdpPositions.filter((p) => p.chainId === chainFilter)
    : cdpPositions
  // Largest exposure first (the contract's Position has no timestamp, "most recent" is
  // unobtainable)
  const rows = visible.toSorted((a, b) => b.debt - a.debt)

  const owed = new Map<string, number>()
  for (const position of visible) {
    owed.set(position.uAssetSymbol, (owed.get(position.uAssetSymbol) ?? 0) + position.debt)
  }
  // Family order = totals descending (deterministic order, does not drift with filtering)
  const owedRows = [...owed].sort((a, b) => b[1] - a[1])

  const filterChips =
    chainList.length >= 2 && (
      <nav className="pf-positions__filter" aria-label={copy.filterLabel}>
        <button
          type="button"
          aria-pressed={!filterActive}
          data-selected={!filterActive || undefined}
          onClick={() => setChainFilter(null)}
        >
          {copy.filterAll}
        </button>
        {chainList.map(([chainId, chainName]) => {
          const selected = filterActive && chainFilter === chainId
          return (
            <button
              key={chainId}
              type="button"
              aria-pressed={selected}
              data-selected={selected || undefined}
              onClick={() => setChainFilter(chainId)}
            >
              {chainName}
            </button>
          )
        })}
      </nav>
    )

  return (
    <section className="pf-positions" id="pf-positions" aria-labelledby="pf-positions-title">
      <SectionHeading
        id="pf-positions-title"
        title={copy.title}
        description={copy.sub}
        aside={filterChips}
      />
      <div className="pf-panel">
        <header className="pf-panel__bar">
          <span>
            {copy.cdpBadge} · <span data-numeric>{rows.length}</span>
          </span>
          <span className="pf-positions__owed">
            {copy.owed}
            {owedRows.map(([symbol, total], index) => (
              <Fragment key={symbol}>
                {/* Separator sits between chips as its own element: the chips are inline-flex,
                    so a whitespace-only text node would be swallowed, not rendered */}
                {index > 0 ? <span aria-hidden="true">·</span> : null}
                <span data-numeric className="pf-positions__token">
                  {formatAmount(total, locale)}
                  <TokenIconMark symbol={symbol} size={20} aria-hidden="true" />
                  <span className="ax-ticker">{symbol}</span>
                </span>
              </Fragment>
            ))}
          </span>
        </header>
        <div className="pf-table-wrap">
          <table className="pf-table">
            <caption className="sr-only">{copy.title}</caption>
            <colgroup>
              {/* Column widths = header ink width + shared gap (solved in globals.css): equal
                  visual whitespace between adjacent headers, content left-aligned */}
              <col className="pf-positions__col-chain" />
              <col className="pf-positions__col-src" />
              <col className="pf-positions__col-coll" />
              <col className="pf-positions__col-borr" />
              <col className="pf-positions__col-act" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">{copy.colChain}</th>
                <th scope="col">{copy.colSource}</th>
                <th scope="col" data-numeric>
                  {copy.cdpCollateral}
                </th>
                <th scope="col" data-numeric>
                  {copy.cdpBorrowed}
                </th>
                <th scope="col" aria-label={copy.cdpRedeem} />
              </tr>
            </thead>
            <tbody>
              {rows.map((position) => {
                return (
                  <tr key={position.id}>
                    <th scope="row">
                      {/*
                        Chain column = icon + hover bubble: the chain
                        icons are officially recognizable; chain names demote to tooltip; the SR
                        name goes through the Trigger aria-label (img alt="" is silent).
                      */}
                      <Tooltip>
                        <TooltipTrigger
                          aria-label={position.chainName}
                          className="pf-positions__chain"
                        >
                          <ChainLogoMark chainId={position.chainId} size={20} />
                        </TooltipTrigger>
                        <TooltipContent>{position.chainName}</TooltipContent>
                      </Tooltip>
                    </th>
                    <td>
                      {/* Source = protocol identity: mapped sources render the icon+wordmark
                          logo alone (alt names it); unmapped ones keep the symbol text */}
                      {hasSourceIcon(position.yieldSource) ? (
                        <SourceIconMark symbol={position.yieldSource} size={20} alt={position.yieldSource} />
                      ) : (
                        <span className="ax-ticker">{position.yieldSource}</span>
                      )}
                    </td>
                    <td data-numeric>
                      <span className="pf-positions__token">
                        {formatAmount(position.collateralAmount, locale)}
                        <TokenIconMark symbol={position.collateralSymbol} size={20} aria-hidden="true" />
                        <span className="ax-ticker">{position.collateralSymbol}</span>
                      </span>
                    </td>
                    <td data-numeric>
                      <span className="pf-positions__token">
                        {formatAmount(position.debt, locale)}
                        <TokenIconMark symbol={position.uAssetSymbol} size={20} aria-hidden="true" />
                        <span className="ax-ticker">{position.uAssetSymbol}</span>
                      </span>
                    </td>
                    <td>
                      <div className="pf-positions__act">
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => openRedeem(position)}
                        >
                          {copy.cdpRedeem}
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {/* Mobile stacked ledger rows: ≤54rem hides the table and this list takes
            over — identity row (chain mark + source + redeem) + two fact columns (collateral/
            borrowed, reusing the column header copy); display:none on desktop */}
        <ul className="pf-mrows">
          {rows.map((position) => (
            <li key={position.id} className="pf-mrow">
              <div className="pf-mrow__head">
                <span className="pf-mrow__id">
                  <ChainLogoMark chainId={position.chainId} size={20} />
                  {hasSourceIcon(position.yieldSource) ? (
                    <SourceIconMark symbol={position.yieldSource} size={20} alt={position.yieldSource} />
                  ) : (
                    <strong className="ax-ticker">{position.yieldSource}</strong>
                  )}
                </span>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => openRedeem(position)}
                >
                  {copy.cdpRedeem}
                </Button>
              </div>
              <dl className="pf-mrow__facts">
                <div>
                  <dt>{copy.cdpCollateral}</dt>
                  <dd data-numeric className="pf-positions__token">
                    {formatAmount(position.collateralAmount, locale)}
                    <TokenIconMark symbol={position.collateralSymbol} size={20} aria-hidden="true" />
                    <span className="ax-ticker">{position.collateralSymbol}</span>
                  </dd>
                </div>
                <div>
                  <dt>{copy.cdpBorrowed}</dt>
                  <dd data-numeric className="pf-positions__token">
                    {formatAmount(position.debt, locale)}
                    <TokenIconMark symbol={position.uAssetSymbol} size={20} aria-hidden="true" />
                    <span className="ax-ticker">{position.uAssetSymbol}</span>
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      </div>
      {selectedPosition ? (
        <CdpRedeemDialog
          key={selectedPosition.id}
          open={redeemOpen}
          onOpenChange={setRedeemOpen}
          locale={locale}
          uAssetSymbol={selectedPosition.uAssetSymbol}
          collateralSymbol={selectedPosition.collateralSymbol}
          collateralAmount={selectedPosition.collateralAmount}
          debt={selectedPosition.debt}
          uAssetBalance={balanceOn(
            { uAssetBalances, uAssetBalancesByChain },
            selectedPosition.chainId,
            selectedPosition.uAssetSymbol,
          )}
          positionId={selectedPosition.positionId}
          spAddress={selectedPosition.spAddress}
          chainId={selectedPosition.chainId}
        />
      ) : null}
    </section>
  )
}

/**
 * (3) Savings card: main number = deposit value (same 22px data
 * step as the asset row's right edge), shares demoted to a subline credential marker; rate row =
 * APY label + % value only — no status words, no semantic sentences;
 * inactive renders 0% and no separate capped state; active/inactive form a pure numeric
 * two-state.
 */
export function SavingsZone({
  locale,
  usrSavings,
  uAssetBalances,
  uAssetBalancesByChain,
}: BalanceMaps & {
  locale: Locale
  usrSavings: UsrSavings[]
}) {
  const copy = getCopy(locale).portfolio.savings
  if (usrSavings.length === 0) return null

  return (
    <section className="pf-savings" id="pf-savings" aria-labelledby="pf-savings-title">
      <SectionHeading id="pf-savings-title" title={copy.title} description={copy.sub} />
      <div className="pf-holdings">
        {usrSavings.map((vault) => (
          <article key={vault.id} className="pf-card" data-type="usr">
            <div className="pf-card__bar">
              <span>{copy.badge}</span>
              <span className="pf-card__chain">
                <ChainLogoMark chainId={vault.chainId} size={20} aria-hidden="true" />
                {vault.chainName}
              </span>
            </div>
            <div className="pf-card__holding">
              <span className="pf-card__hero" data-numeric>
                {formatAmount(vault.myAssets, locale)}{' '}
                <span className="ax-ticker">{vault.uAssetSymbol}</span>
              </span>
              {vault.usdPrice != null ? (
                <span className="pf-card__sub" data-numeric>
                  ≈ ${formatMarketCap(vault.myAssets * vault.usdPrice)}
                </span>
              ) : null}
            </div>
            <dl className="pf-card__facts">
              <div>
                <dt>{copy.apy}</dt>
                <dd>
                  <span data-numeric data-state={vault.rateActive ? 'active' : 'inactive'}>
                    {formatPercent(vault.rate * 100, locale)}%
                  </span>
                </dd>
              </div>
              <div>
                <dt>{copy.sharesLabel}</dt>
                <dd data-numeric>
                  {formatAmount(vault.myShares, locale)}{' '}
                  <span className="ax-ticker">{vault.shareSymbol}</span>
                </dd>
              </div>
            </dl>
            <div className="pf-card__actions">
              <UsrSavingsDialog
                locale={locale}
                triggerLabel={copy.depositCta}
                mode="deposit"
                vault={vault}
                uAssetBalance={balanceOn(
                  { uAssetBalances, uAssetBalancesByChain },
                  vault.chainId,
                  vault.uAssetSymbol,
                )}
                chainId={vault.chainId}
              />
              <UsrSavingsDialog
                locale={locale}
                triggerLabel={copy.withdrawCta}
                mode="withdraw"
                vault={vault}
                uAssetBalance={balanceOn(
                  { uAssetBalances, uAssetBalancesByChain },
                  vault.chainId,
                  vault.uAssetSymbol,
                )}
                chainId={vault.chainId}
              />
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

export function VaultZone({ locale, vaultRows }: { locale: Locale; vaultRows: VaultRow[] }) {
  const copy = getCopy(locale).portfolio.vault
  if (vaultRows.length === 0) return null

  return (
    <section className="pf-vault" id="pf-vault" aria-labelledby="pf-vault-title">
      <SectionHeading id="pf-vault-title" title={copy.title} description={copy.sub} />
      <div className="pf-panel">
        <header className="pf-panel__bar">
          <span>{copy.shares}</span>
          <span data-numeric>{vaultRows.length}</span>
        </header>
        <div className="pf-table-wrap">
          <table className="pf-table">
            <caption className="sr-only">{copy.title}</caption>
            <colgroup>
              {/* Column widths = header ink width + shared gap (solved in globals.css): equal
                  visual whitespace between adjacent headers, content left-aligned */}
              <col className="pf-vault__col-verse" />
              <col className="pf-vault__col-shares" />
              <col className="pf-vault__col-apr" />
              <col className="pf-vault__col-redeems" />
              <col className="pf-vault__col-act" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">{copy.colVerse}</th>
                <th scope="col" data-numeric>
                  {copy.shares}
                </th>
                <th scope="col" data-numeric>
                  {copy.apr}
                </th>
                <th scope="col" data-numeric>
                  {copy.redeems}
                </th>
                <th scope="col" aria-label={copy.withdrawCta} />
              </tr>
            </thead>
            <tbody>
              {vaultRows.map((row) => (
                <tr key={`${row.chainId}:${row.verse.id}`}>
                  <th scope="row">
                    {/* Stage badges stay out of the holdings table: the row identity = the
                        chain mark + verse symbol (the same verse's vault is a different
                        contract per chain) */}
                    <RowChainMark chainId={row.chainId} />{' '}
                    <Link
                      href={verseHref(
                        locale,
                        row.verse.id,
                        undefined,
                        undefined,
                        rowChainParam(row.chainId),
                      )}
                    >
                      <strong className="ax-ticker">{row.verse.symbol}</strong>
                    </Link>
                  </th>
                  <td data-numeric>
                    <span className="pf-vault__pair">
                      {formatAmount(row.myShares, locale, true)}
                      <span className="ax-ticker">{row.shareSymbol}</span>
                    </span>
                  </td>
                  <td data-numeric>
                    {row.apr7d == null ? '--' : `${formatPercent(row.apr7d, locale)}%`}
                  </td>
                  <td data-numeric>
                    {row.readyTotal > 0 ? (
                      <span className="pf-claimable">
                        <span data-numeric className="pf-vault__pair">
                          {formatAmount(row.readyTotal, locale, true)}
                          <span className="ax-ticker">{row.verse.symbol}</span>
                        </span>
                        <small>{copy.ready}</small>
                      </span>
                    ) : row.waitingTotal > 0 ? (
                      <span className="pf-claimable" data-kind="waiting">
                        <span data-numeric className="pf-vault__pair">
                          {formatAmount(row.waitingTotal, locale, true)}
                          <span className="ax-ticker">{row.verse.symbol}</span>
                        </span>
                        <small>{copy.waiting}</small>
                      </span>
                    ) : (
                      <span aria-hidden="true">--</span>
                    )}
                  </td>
                  <td>
                    {/* Stake is permanent (deep-links the vault tab, where the Stake card is the
                        first screen); Withdraw appears only when mature redeems exist, deep-linking
                        the vault tab and landing directly on the Withdraw sub-tab */}
                    <div className="pf-vault__act">
                      {row.readyTotal > 0 ? (
                        <Link
                          href={verseHref(locale, row.verse.id, 'vault', 'withdraw', rowChainParam(row.chainId))}
                          className="pf-table__link"
                        >
                          {copy.withdrawCta}
                        </Link>
                      ) : null}
                      <Link href={verseHref(locale, row.verse.id, 'vault', undefined, rowChainParam(row.chainId))} className="pf-table__link">
                        {copy.stakeCta}
                      </Link>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {/* Mobile stacked ledger rows: verse identity + Stake/Withdraw deep links +
            fact columns (shares / 7-day APR / redeem status, green = withdrawable); display:none
            on desktop */}
        <ul className="pf-mrows">
          {vaultRows.map((row) => (
            <li key={`${row.chainId}:${row.verse.id}`} className="pf-mrow">
              <div className="pf-mrow__head">
                <RowChainMark chainId={row.chainId} />{' '}
                <Link
                  href={verseHref(
                    locale,
                    row.verse.id,
                    undefined,
                    undefined,
                    rowChainParam(row.chainId),
                  )}
                  className="pf-mrow__verse"
                >
                  <strong className="ax-ticker">{row.verse.symbol}</strong>
                </Link>
                <span className="pf-mrow__act">
                  {row.readyTotal > 0 ? (
                    <Link
                      href={verseHref(locale, row.verse.id, 'vault', 'withdraw', rowChainParam(row.chainId))}
                      className="pf-table__link"
                    >
                      {copy.withdrawCta}
                    </Link>
                  ) : null}
                  <Link href={verseHref(locale, row.verse.id, 'vault', undefined, rowChainParam(row.chainId))} className="pf-table__link">
                    {copy.stakeCta}
                  </Link>
                </span>
              </div>
              <dl className="pf-mrow__facts">
                <div>
                  <dt>{copy.shares}</dt>
                  <dd data-numeric>
                    <span className="pf-vault__pair">
                      {formatAmount(row.myShares, locale, true)}
                      <span className="ax-ticker">{row.shareSymbol}</span>
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>{copy.apr}</dt>
                  <dd data-numeric>
                    {row.apr7d == null ? '--' : `${formatPercent(row.apr7d, locale)}%`}
                  </dd>
                </div>
                <div>
                  <dt>{copy.redeems}</dt>
                  <dd>
                    {row.readyTotal > 0 ? (
                      <span className="pf-claimable">
                        <span data-numeric className="pf-vault__pair">
                          {formatAmount(row.readyTotal, locale, true)}
                          <span className="ax-ticker">{row.verse.symbol}</span>
                        </span>
                        <small>{copy.ready}</small>
                      </span>
                    ) : row.waitingTotal > 0 ? (
                      <span className="pf-claimable" data-kind="waiting">
                        <span data-numeric className="pf-vault__pair">
                          {formatAmount(row.waitingTotal, locale, true)}
                          <span className="ax-ticker">{row.verse.symbol}</span>
                        </span>
                        <small>{copy.waiting}</small>
                      </span>
                    ) : (
                      <span className="pf-participation-row__none" aria-hidden="true">
                        --
                      </span>
                    )}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
