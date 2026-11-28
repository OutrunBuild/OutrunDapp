'use client'

import { Check, LoaderCircle } from 'lucide-react'

import type { Locale } from '@/lib/data/site-data'
import type { RevertKind } from '@/lib/web3/kernel'
import type { TxErrorKind } from '@/lib/web3/tx-center'

import { getCopy } from './copy'
import { txErrorText } from './tx-copy'
import { TxHashLink } from './tx-hash-link'

export type TxState =
  | 'idle'
  | 'signing'
  | 'confirming'
  | 'confirmed'
  | 'cancelled'
  | 'cancelled-after-send'
  | 'reverted'

const TX_ORDER = ['signing', 'confirming', 'confirmed'] as const

/**
 * Transaction-signing status strip with three steps:
 * awaiting signature → confirming on-chain → confirmed.
 * The prototype has no wallet: signature/on-chain progress is simulated by the caller
 * on timers; no hash/gas, key-facts row omitted.
 * aria: transaction state is critical information; the container is assertive.
 */
export function TxStatus({
  locale,
  state,
  txHash,
  txChainId,
  errorKind,
  submitted,
}: {
  locale: Locale
  state: TxState
  /** On-chain hash of the failed write; null when it never reached the chain. */
  txHash?: string | null
  txChainId?: number | null
  /** Shared failure class from the executor; the dialog names the concrete reason. */
  errorKind?: TxErrorKind | RevertKind | null
  /** The transaction/bundle was handed to the chain. Defaults to hash presence for
   *  callers that only carry a receipt. */
  submitted?: boolean
}) {
  const copy = getCopy(locale)
  const labels = [copy.verse.txSign, copy.verse.txSubmit, copy.verse.txDone]

  // Terminal states: rejected signature = Cancelled with a non-failure tone;
  // revert = Reverted with a failure tone. A cancel that lands after broadcast is still
  // Cancelled, but the write WAS sent — its note says so.
  const cancelled = state === 'cancelled' || state === 'cancelled-after-send'
  // Gas gates and unsupported wallets set the kind without advancing to a terminal display
  // state (the machine deliberately stays non-terminal), so the kind itself is the failure
  // signal while the strip is still in progress.
  const blocked =
    errorKind != null && !cancelled && (state === 'signing' || state === 'confirming')
  const failed = state === 'reverted' || blocked

  if (cancelled || failed) {
    // Either signal proves the write left the device: the explicit submitted flag, or a
    // hash a caller carried from its own receipt. Do not use `??` — `submitted` is a
    // required boolean on the flow and false would mask a present hash.
    const sent = submitted === true || txHash != null
    const title = cancelled
      ? copy.verse.txCancelled
      : errorKind === 'replaced'
        ? copy.verse.txReplaced
        : sent
          ? copy.verse.txReverted
          : copy.verse.txNotSent
    const note = cancelled
      ? state === 'cancelled-after-send'
        ? copy.verse.txCancelledAfterSendNote
        : copy.verse.txCancelledNote
      : errorKind
        ? txErrorText(locale, errorKind)
        : sent
          ? copy.verse.txRevertedNote
          : copy.verse.txNotSentNote
    return (
      <div
        className="tx-status__outcome"
        data-outcome={cancelled ? 'cancelled' : 'reverted'}
        role={cancelled ? 'status' : 'alert'}
      >
        <strong>{title}</strong>
        <p>{note}</p>
        {/* A failed write that reached the chain still has a receipt: link it exactly
            like the success dialog, and stay silent for pre-broadcast failures. */}
        {failed && sent ? (
          <TxHashLink locale={locale} txHash={txHash} txChainId={txChainId} />
        ) : null}
      </div>
    )
  }

  // Terminal confirmed renders all steps done: the spinner is progress-only and
  // must never spin on a settled state (a stuck spinner reads as "hung").
  const current = state === 'confirmed' ? TX_ORDER.length : TX_ORDER.indexOf(state as 'signing' | 'confirming')

  return (
    <ol className="tx-status" aria-live="assertive">
      {labels.map((label, index) => (
        <li
          key={label}
          className="tx-status__step"
          data-state={index < current ? 'done' : index === current ? 'active' : 'pending'}
        >
          {index < current ? (
            <Check aria-hidden="true" />
          ) : index === current ? (
            <LoaderCircle className="tx-status__spinner" aria-hidden="true" />
          ) : (
            <span className="tx-status__dot" aria-hidden="true" />
          )}
          {label}
        </li>
      ))}
    </ol>
  )
}
