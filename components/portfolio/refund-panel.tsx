'use client'

// Refund rows of the to-do zone: every Refund-stage verse where this wallet still has funds
// to claim back, one ledger row per (verse, chain). A refund may sit in the to-do (user
// ruling) — it is the zone's second kind, after the protection-window reminder — but it is a
// ledger, not an alert: it rides a Data-surface panel with the zone instead of a floating card.
// Purely presentational: the zone owns the claim flow, because the dialogs have to outlive the
// row, which the shared flow retires from the confirmed outcome (the ledger re-read follows as
// reconciliation).
import Link from 'next/link'

import type { Locale } from '@/lib/data/site-data'

import { Button } from '@/components/ui/button'

import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { getCopy } from '../global/copy'
import { verseHref } from '../global/routes'
import { formatAmount } from '../global/signal-ui'
import { refundLegLabel } from '../verse/refund-claim'
import type { RefundHolding } from './live-balances'
import { RowChainMark, rowChainParam } from './row-chain'

export function RefundPanel({
  locale,
  rows,
  claimable,
  busy,
  onClaim,
}: {
  locale: Locale
  /** Holdings with a known chain (the all-chain merge tags every row) */
  rows: RefundHolding[]
  /** A real wallet is connected: the claim button is offered */
  claimable: boolean
  /** A claim is resolving, signing or confirming */
  busy: boolean
  onClaim: (row: RefundHolding) => void
}) {
  const copy = getCopy(locale).portfolio.refund
  return (
    <div className="pf-panel pf-actions__panel">
      <header className="pf-panel__bar">
        <span>{copy.nameplate}</span>
        <span data-numeric>{rows.length}</span>
      </header>
      <ul className="pf-claim__list">
        {rows.map((row) => (
          <li key={`${row.chainId}:${row.verse.id}`} className="pf-claim-row">
            <div className="pf-claim-row__id">
              <Link
                className="pf-action__link"
                href={verseHref(locale, row.verse.id, undefined, undefined, rowChainParam(row.chainId))}
              >
                <strong className="ax-ticker">{row.verse.symbol}</strong>
              </Link>
              <span>
                <RowChainMark chainId={row.chainId} />{' '}
                {row.legs
                  .map((leg) => `${refundLegLabel(leg.kind, locale)} ${formatAmount(leg.amount, locale)}`)
                  .join(' · ')}
              </span>
            </div>
            <div className="pf-claim-row__amount">
              <strong data-numeric>{formatAmount(row.amount, locale)}</strong>
              <span className="ax-ticker">{row.raiseAsset}</span>
            </div>
            <div className="pf-claim-row__actions">
              {claimable ? (
                <Button
                  variant="outline"
                  size="xs"
                  {...ctaBusyProps(busy)}
                  // Busy keeps the button clickable (it stays lit); the claim in flight owns
                  // the review, and a click would be read as a re-entry.
                  onClick={() => {
                    if (!busy) onClaim(row)
                  }}
                >
                  {busy ? <CtaBusyLabel locale={locale} action={copy.cta} /> : copy.cta}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
