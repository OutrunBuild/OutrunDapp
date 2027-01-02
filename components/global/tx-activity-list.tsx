'use client'

import { AlertCircle, Check, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { Locale } from '@/lib/data/site-data'
import { getClientChainConfig } from '@/lib/web3/chains'
import type { TxActivityRecord } from '@/lib/web3/tx-activity-journal'

import { ChainLogoMark } from './chain-icons'
import { getCopy } from './copy'
import { clearTxActivity, useTxActivity } from './tx-activity'
import { txErrorText } from './tx-copy'
import { TxHashChip } from './tx-hash-link'

/** Compact relative elapsed time ("Just now" / "2m ago" / "3h ago" / "2d ago"). */
export function formatActivityAge(timestamp: number, now: number, locale: Locale): string {
  const copy = getCopy(locale).wallet.activity
  const elapsedMs = Math.max(0, now - timestamp)
  const minutes = Math.floor(elapsedMs / 60_000)
  if (minutes < 1) return copy.justNow
  if (minutes < 60) return copy.agoMinutes.replace('{n}', String(minutes))
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return copy.agoHours.replace('{n}', String(hours))
  const days = Math.floor(hours / 24)
  return copy.agoDays.replace('{n}', String(days))
}

function activityChainName(chainId: number): string {
  const resolved = getClientChainConfig(chainId)
  return resolved.status === 'ok' ? resolved.config.viemChain.name : String(chainId)
}

function statusLabelFor(record: TxActivityRecord, locale: Locale): string {
  const copy = getCopy(locale).wallet.activity
  if (record.status === 'pending') return copy.statusPending
  if (record.status === 'confirmed') return copy.statusConfirmed
  if (record.errorKind === 'replaced') return copy.statusReplaced
  return copy.statusFailed
}

/**
 * Lightweight recent transaction ledger embedded inside `AccountDialog`.
 *
 * Shows only user-meaningful information: action semantic, optional compact summary,
 * chain badge + name, three-state outcome (Pending / Confirmed / Failed + one-line decoded
 * error), relative timestamp, and block explorer link when a real tx hash exists.
 */
export function TxActivityList({
  locale,
  address,
  recordsOverride,
  onClearOverride,
}: {
  locale: Locale
  address: string
  /** Optional controlled list for showcase/testing; production reads from `useTxActivity`. */
  recordsOverride?: readonly TxActivityRecord[]
  onClearOverride?: () => void
}) {
  const liveRecords = useTxActivity(recordsOverride ? null : address)
  const records = recordsOverride ?? liveRecords
  const copy = getCopy(locale).wallet.activity
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (records.length === 0) return
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [records.length])

  const hasClearable = records.some((entry) => entry.status !== 'pending')
  const handleClear = (): void => {
    if (onClearOverride) {
      onClearOverride()
    } else {
      clearTxActivity(address)
    }
  }

  return (
    <section
      className="account-dialog__group tx-activity"
      data-testid="account-dialog-group"
      data-group="activity"
    >
      <div className="tx-activity__head">
        <h3 className="account-dialog__label">{copy.heading}</h3>
        {hasClearable ? (
          <button
            type="button"
            className="tx-activity__clear"
            aria-label={copy.clearAria}
            onClick={handleClear}
          >
            {copy.clear}
          </button>
        ) : null}
      </div>
      {records.length === 0 ? (
        <div className="tx-activity__empty" data-testid="tx-activity-empty">
          <p className="tx-activity__empty-title">{copy.emptyTitle}</p>
          <p className="tx-activity__empty-body">{copy.emptyBody}</p>
        </div>
      ) : (
        <ol
          className="tx-activity__list"
          role="list"
          tabIndex={0}
          aria-label={copy.heading}
          aria-live="polite"
        >
          {records.map((record) => {
            const actionTitle = copy.actions[record.action] ?? copy.actions.transaction
            const statusLabel = statusLabelFor(record, locale)
            const chainName = activityChainName(record.chainId)
            const timestamp = record.updatedAt || record.createdAt
            const age = formatActivityAge(timestamp, now, locale)
            const errorLine =
              record.status === 'failed'
                ? txErrorText(locale, record.errorKind ?? 'reverted')
                : null
            return (
              <li
                key={record.id}
                className="tx-activity__item"
                data-status={record.status}
              >
                <span
                  className="tx-activity__icon"
                  data-status={record.status}
                  aria-hidden="true"
                >
                  {record.status === 'pending' ? (
                    <LoaderCircle className="tx-activity__spinner size-4" />
                  ) : record.status === 'confirmed' ? (
                    <Check className="size-4" />
                  ) : (
                    <AlertCircle className="size-4" />
                  )}
                </span>
                <div className="tx-activity__top">
                  <span className="tx-activity__action">{actionTitle}</span>
                  <span className="tx-activity__status" data-status={record.status}>
                    {statusLabel}
                  </span>
                </div>
                {record.summary ? (
                  <p className="tx-activity__summary" data-numeric>
                    {record.summary}
                  </p>
                ) : null}
                {errorLine ? <p className="tx-activity__error">{errorLine}</p> : null}
                <div className="tx-activity__meta">
                  <span className="tx-activity__origin">
                    <ChainLogoMark chainId={record.chainId} size={14} aria-hidden="true" />
                    <span className="tx-activity__chain">{chainName}</span>
                    <span aria-hidden="true">·</span>
                    <time dateTime={new Date(timestamp).toISOString()} data-numeric>
                      {age}
                    </time>
                  </span>
                  {record.txHash ? (
                    <TxHashChip
                      locale={locale}
                      txHash={record.txHash}
                      txChainId={record.chainId}
                      label={copy.viewExplorer}
                    />
                  ) : null}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
