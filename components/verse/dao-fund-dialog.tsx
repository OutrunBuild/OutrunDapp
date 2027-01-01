import type { Locale, GovernanceAsset } from '@/lib/data/site-data'

import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogTrigger } from '@/components/ui/dialog'

import { getCopy } from '../global/copy'
import { ActionDialogShell } from '../global/action-dialogs'
import { TokenIconMark, hasTokenIcon } from '../global/token-icons'
import { formatAmount, formatPercent } from '../global/signal-ui'

/** >>> animated glyph (cyan functional-signal badge; three-chevron flowing animation — marks
 *  tappable fund details). Single SVG with three paths: spacing is defined by path coordinate
 *  geometry (advance 9, glyph width 6 → stroke gap 3 units ≈2.1px = 3 × 19.25/28), viewBox hugging the stroke bounds,
 *  rendered 19.25×11 (actual chevron height ~8.25px); cap/join=butt/miter sharp facets,
 *  stroke 2; color=--or-cyan (tappable details = functional signal) */
export function DaoDots() {
  return (
    <svg className="dao-dots" viewBox="7 4 28 16" fill="none" aria-hidden="true" focusable="false">
      {[0, 1, 2].map((index) => (
        <path
          key={index}
          d="m9 18 6-6-6-6"
          transform={`translate(${index * 9} 0)`}
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="butt"
          strokeLinejoin="miter"
        />
      ))}
    </svg>
  )
}

/**
 * DAO fund breakdown dialog: shows Total Value + multi-asset rows for the current/prior
 * treasury. Trigger = tappable data card with the >>> animated glyph; composition =
 * governance treasury assets + on-chain balances, totals anchored to treasuryUAsset.
 * The trigger renders as the original chip div (DialogTrigger render pattern); layout
 * by breakpoint: >640px=KPI chip grid, ≤640px=hairline rows (globals.css).
 */
export function DaoFundDialog({
  locale,
  title,
  totalUsd,
  assets,
  actionLabel,
  onAction,
  showRegisteredNote = true,
  children,
}: {
  locale: Locale
  title: string
  totalUsd: number
  assets: GovernanceAsset[]
  /** Claimable variant: bottom CTA inside the dialog (closes the dialog then runs the action) */
  actionLabel?: string
  onAction?: () => void
  /** Claimable variant omits the treasury registered-token whitelist note */
  showRegisteredNote?: boolean
  children?: React.ReactNode
}) {
  const copy = getCopy(locale).verseDesk
  const common = getCopy(locale).common
  return (
    <Dialog>
      {/* className must go through the prop channel: when the wrapper carries its own
           className, base-ui merging drops the className on the render element
           (cycle-card__hit silently failing = desktop hover glow/cyan outline and the mobile
           full-row press feedback all dead) */}
      <DialogTrigger nativeButton={false} render={<div />} className="cycle-card__hit">
        {children}
      </DialogTrigger>
      <ActionDialogShell
        contentClass="dao-fund-pop"
        glow={false}
        title={title}
        closeLabel={common.close}
      >
          <div className="dao-fund-pop__hero" data-numeric>
            <div className="dao-fund-pop__hero-main">
              <span>{copy.totalValue}</span>
              <strong>${formatAmount(totalUsd, locale)}</strong>
            </div>
            <span className="dao-fund-pop__hero-meta">
              {formatAmount(assets.length, locale)} {copy.assetsLabel}
            </span>
          </div>
          <ul className="dao-fund-pop__list" data-numeric>
            {assets.map((asset) => {
              const share = totalUsd > 0 ? asset.usdValue / totalUsd : 0
              return (
                <li key={asset.symbol}>
                  <div className="dao-fund-pop__row">
                    {hasTokenIcon(asset.symbol) ? (
                      <TokenIconMark symbol={asset.symbol} size={28} aria-hidden="true" />
                    ) : (
                      <span className="dao-fund-pop__glyph" aria-hidden="true">
                        {asset.symbol.slice(0, 1)}
                      </span>
                    )}
                    <span className="dao-fund-pop__token">
                      <strong>{asset.symbol}</strong>
                      <em>{asset.name}</em>
                    </span>
                    <span className="dao-fund-pop__qty">
                      <strong>{formatAmount(asset.amount, locale)}</strong>
                      <em>${formatAmount(asset.usdValue, locale)}</em>
                    </span>
                  </div>
                  <div className="dao-fund-pop__share" aria-hidden="true">
                    <span className="dao-fund-pop__track">
                      <span style={{ inlineSize: `${Math.min(share * 100, 100)}%` }} />
                    </span>
                    <em>{formatPercent(share * 100, locale)}%</em>
                  </div>
                </li>
              )
            })}
          </ul>
          {actionLabel ? (
            <DialogClose
              render={<Button className="swap-panel__cta" type="button" />}
              onClick={onAction}
            >
              {actionLabel}
            </DialogClose>
          ) : null}
          {/* Whitelist-scope footnote: the breakdown only
              covers the governance-registered token registry —
              treasury balances read treasuryTokenList; unregistered tokens held
              by the Governor stay off the ledger and are not shown. */}
          {showRegisteredNote ? (
            <p className="dao-fund-pop__note">{copy.registeredAssetsNote}</p>
          ) : null}
      </ActionDialogShell>
    </Dialog>
  )
}
