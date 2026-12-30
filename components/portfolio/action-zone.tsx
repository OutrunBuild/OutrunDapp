'use client'

/**
 * (1) To-do zone — two kinds of content, nothing else:
 *
 * - The protection-window reminder, first. It is the one item on this page where missing the
 *   deadline has consequences — once the 24-hour window after unlock closes, price and
 *   liquidity risk are the user's. Shape = floating alert cards on the canvas (urgent content
 *   sits off containers): kind nameplate / countdown hero / verse + chain / window-remaining
 *   meter / principal KV + Exit. One button style on every card — two cards side by side must
 *   not read as different ranks.
 * - Refunds, when there are any: a refund may sit in the to-do, but it is a ledger, not an
 *   alert — it rides a Data-surface panel under the cards and is claimed in place.
 *
 * Matured vault withdrawals live in the vault table's redeem column and cycle incentives on
 * the verse page's claim center; neither is a to-do.
 *
 * All-chain (brief portfolio.md §3): rows arrive from every landed chain, each carrying its
 * chain, and the verse links carry `?chain=` so the verse page opens where the funds are.
 *
 * The zone hides entirely when it has nothing to show.
 */
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'

import type { PortfolioAction, Locale } from '@/lib/data/site-data'
import { PROTECTION_WINDOW_MS } from '@/lib/data/types'

import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'

import { getCopy } from '../global/copy'
import { verseHref } from '../global/routes'
import { RowChainMark, rowChainParam } from './row-chain'
import { deadlineTone, formatAmount, SectionHeading } from '../global/signal-ui'
import { useAccountCenter } from '../global/use-account-center'
import { RefundClaimDialogs, useRefundClaim } from '../verse/refund-claim'
import type { RefundHolding } from './live-balances'
import { ProtectionExitDialog, type ProtectionExitContext } from './protection-exit-dialog'
import { protectionExitKey } from './protection-exit-key'
import { RefundPanel } from './refund-panel'

const HOUR_MS = 3_600_000

/** Per-second countdown (for <24h cases): the timeline origin freezes exactly once (deadline −
 *  snapshot remaining at first render), so a post-write refresh delivering a freshly dated
 *  remainingMs cannot move a countdown already on screen (performance.md: display countdowns
 *  store the deadline, not "remaining + probe time") */
function DeadlineClock({
  deadline,
  remainingMs,
  template,
}: {
  /** Absolute window end (ISO); rows without one fall back to the snapshot-relative tick */
  deadline: string | null
  remainingMs: number
  template: string
}) {
  const deadlineMs = deadline == null ? null : Date.parse(deadline)
  const originRef = useRef(
    deadlineMs != null && Number.isFinite(deadlineMs) ? deadlineMs - remainingMs : null,
  )
  const [elapsed, setElapsed] = useState(0)
  const origin = originRef.current
  const left =
    origin == null || deadlineMs == null
      ? Math.max(0, remainingMs - elapsed)
      : Math.max(0, deadlineMs - origin - elapsed)
  const done = left <= 0
  useEffect(() => {
    if (done) return
    const start = Date.now()
    let id: ReturnType<typeof setInterval> | null = null
    const startTicking = () => {
      if (id == null) id = setInterval(() => setElapsed(Date.now() - start), 1000)
    }
    const stopTicking = () => {
      if (id != null) {
        clearInterval(id)
        id = null
      }
    }
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') startTicking()
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopTicking()
      } else {
        setElapsed(Date.now() - start)
        startTicking()
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      stopTicking()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [done])
  const pad = (n: number) => String(n).padStart(2, '0')
  const time = `${pad(Math.floor(left / HOUR_MS))}:${pad(Math.floor((left % HOUR_MS) / 60_000))}:${pad(Math.floor((left % 60_000) / 1000))}`
  return <span data-numeric>{template.replace('{t}', time)}</span>
}

/** Badge duration for ≥24h: day/hour tier of the shared countdown template */
function staticDuration(remainingMs: number, locale: Locale) {
  const days = Math.floor(remainingMs / (24 * HOUR_MS))
  const hours = Math.floor((remainingMs % (24 * HOUR_MS)) / HOUR_MS)
  return getCopy(locale)
    .common.countdownDh.replace('{days}', String(days))
    .replace('{hours}', String(hours))
}

export function ActionZone({
  locale,
  actions,
  refunds = [],
  protectionExits,
}: {
  locale: Locale
  actions: PortfolioAction[]
  /** Refund-stage holdings from the ledger (SSR carries none: personal data never rides the server path) */
  refunds?: RefundHolding[]
  /** Protection-window card Exit context (keyed by verseId; missing row = Exit falls back to
   *  jumping to the verse page) */
  protectionExits?: Record<string, ProtectionExitContext>
}) {
  const copy = getCopy(locale)
  const center = useAccountCenter()
  // One claim flow for the whole zone. It lives HERE, above the section's empty return: the
  // shared flow retires the claimed row on the confirmed outcome (the ledger re-read follows
  // as reconciliation), and a flow owned by the row (or the section) would unmount its own
  // receipt the moment the claim landed.
  const claim = useRefundClaim(locale)
  const [claimed, setClaimed] = useState<RefundHolding | null>(null)
  const cards = actions.filter((action) => action.kind === 'protection')
  const rows = refunds.filter((row) => row.chainId != null)
  const actionCopy = copy.portfolio.action

  async function startClaim(row: RefundHolding): Promise<void> {
    if (row.chainId == null) return
    setClaimed(row)
    await claim.startClaim({ chainId: row.chainId, verseId: row.verse.id, legs: row.legs })
  }

  const body =
    cards.length === 0 && rows.length === 0 ? null : (
      <section className="pf-actions" id="pf-actions" aria-labelledby="pf-actions-title">
        <SectionHeading
          id="pf-actions-title"
          title={actionCopy.title}
          description={actionCopy.sub}
        />
        {cards.length > 0 ? (
          <ul className="pf-actions__list">
            {cards.map((action) => {
              // Protection-window card: countdown hero + window-remaining bar + genesis principal KV
              const tone = deadlineTone(action.remainingMs)
              const exitContext = action.verse
                ? protectionExits?.[protectionExitKey(action.verse.id, action.chainId)]
                : undefined
              const remainingMs = action.remainingMs ?? 0
              const windowLeft = Math.min(100, Math.round((remainingMs / PROTECTION_WINDOW_MS) * 100))
              const clock =
                remainingMs < PROTECTION_WINDOW_MS ? (
                  <DeadlineClock
                    deadline={action.deadline}
                    remainingMs={remainingMs}
                    template={actionCopy.deadlineWithin}
                  />
                ) : (
                  <span data-numeric>
                    {actionCopy.deadlineWithin.replace('{t}', staticDuration(remainingMs, locale))}
                  </span>
                )
              // The card speaks for a standard Genesis participant who has not yet claimed at
              // unlock: the exit starts on the verse page's claim center, on the card's chain.
              const verseLink = verseHref(
                locale,
                action.verse?.id ?? '',
                'claim',
                undefined,
                rowChainParam(action.chainId),
              )
              return (
                <li key={`protection:${action.chainId}:${action.verse?.id}`}>
                  <article className="pf-action" data-tone={tone}>
                    <div className="pf-action__head">
                      <h3 className="pf-action__kind">{actionCopy.protectionTitle}</h3>
                      <span className="pf-action__clock">{clock}</span>
                    </div>
                    <p className="pf-action__who">
                      <Link href={verseLink}>
                        <strong className="ax-ticker">{action.verse?.symbol}</strong>
                      </Link>
                      <span>
                        <RowChainMark chainId={action.chainId} /> {action.verse?.name}
                      </span>
                    </p>
                    <div className="pf-action__meter" aria-hidden="true">
                      <span style={{ inlineSize: `${windowLeft}%` }} />
                    </div>
                    <div className="pf-action__foot">
                      {action.amount != null ? (
                        <div className="pf-action__kv">
                          <span className="pf-action__kv-label">{actionCopy.principalLabel}</span>
                          <strong className="pf-action__kv-value" data-numeric>
                            {formatAmount(action.amount, locale)}
                            <em className="ax-ticker"> {action.verse?.raiseAsset}</em>
                          </strong>
                        </div>
                      ) : null}
                      {/* Exit button: with a POL position sample = in-page dialog (LP direct
                          conversion / splitting into two tokens on the spot, the two
                          redeemMemecoinLiquidity overloads); sample row missing = keep jumping to
                          the verse page */}
                      {protectionExits && exitContext ? (
                        <ProtectionExitDialog
                          locale={locale}
                          context={exitContext}
                          triggerLabel={actionCopy.ctaProtection}
                        />
                      ) : (
                        <Button
                          variant="outline"
                          nativeButton={false}
                          render={<Link href={verseLink} />}
                        >
                          {actionCopy.ctaProtection}
                        </Button>
                      )}
                    </div>
                  </article>
                </li>
              )
            })}
          </ul>
        ) : null}
        {rows.length > 0 ? (
          <RefundPanel
            locale={locale}
            rows={rows}
            claimable={center.source === 'real'}
            busy={claim.busy}
            onClaim={(row) => void startClaim(row)}
          />
        ) : null}
      </section>
    )

  return (
    <>
      {body}
      {claim.resolveFailed ? <FieldError>{copy.common.degrade.errorBody}</FieldError> : null}
      <RefundClaimDialogs
        locale={locale}
        claim={claim}
        raiseAsset={claimed?.raiseAsset ?? null}
      />
    </>
  )
}
