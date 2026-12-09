'use client'
// Cross-chain status window: what is on its way, drawn as the route it is on.
//
// One block per transfer: amount and age, the route (source badge — wire — destination badge)
// with the asset gliding along it, both chain names, and the source transaction. The same dialog
// is opened by the card-header button and, by itself, right after a send; the only difference is
// the closing hint, which exists to tell a first-time sender the list is still reachable.
//
// The host decides which surface is showing: the list while transfers are on their way, nothing
// when the list empties. A landing is announced by the arrival notice, never by this window.
import { ArrowRight, Check } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import type { Locale } from '@/lib/data/site-data'
import { getClientChainConfig } from '@/lib/web3/chains'
import { layerZeroScanTxUrl } from '@/lib/web3/cross-chain-transfer-journal'

import { ActionDialogShell } from './action-dialogs'
import { fmtTokenAmountExact } from './amount-format'
import { ChainLogoMark } from './chain-icons'
import { getCopy } from './copy'
import {
  closeTransferWindow,
  useBridgeTransfers,
  useTransferWindow,
  type BridgeTransferView,
} from './cross-chain-transfers'
import { formatCountdown } from './signal-ui'
import { TokenIconMark } from './token-icons'
import { TxConfirmDialog, type ConfirmReview } from './tx-confirm-dialog'
import { TxHashChip } from './tx-hash-link'
import { TxProgressDialog } from './tx-progress-dialog'
import { TxSuccessDialog } from './tx-success-dialog'
import { useTransferRetry, type RetryOutcome, type TransferRetry } from './use-transfer-retry'
import { Dialog } from '@/components/ui/dialog'

/** Chain display name, the same one the asset rows' chain badges show. */
export function transferChainName(chainId: number): string {
  const resolved = getClientChainConfig(chainId)
  return resolved.status === 'ok' ? resolved.config.viemChain.name : String(chainId)
}

/** Transfers still on their way, newest first. */
export function inFlightTransfers(transfers: readonly BridgeTransferView[]): BridgeTransferView[] {
  return transfers
    .filter((transfer) => transfer.phase !== 'arrived')
    .sort((a, b) => b.broadcastAt - a.broadcastAt)
}

/** Arrivals shown before the user asks for the full history; the journal keeps 24h. */
export const RECENT_ARRIVED_PREVIEW = 5

/** Landed transfers, newest arrival first. The journal's cap (`TRANSFER_JOURNAL_CAP`, 20
 *  records) bounds the full list. */
export function recentArrivedTransfers(
  transfers: readonly BridgeTransferView[],
): BridgeTransferView[] {
  return transfers
    .filter((transfer) => transfer.phase === 'arrived')
    .sort((a, b) => (b.arrivedAt ?? b.broadcastAt) - (a.arrivedAt ?? a.broadcastAt))
}

/** The "how long ago" line, prefixed with the reason once there is one. */
export function transferNote(locale: Locale, transfer: BridgeTransferView): string {
  const copy = getCopy(locale).portfolio.assets
  const elapsed = formatCountdown(transfer.sentAgoMs, locale)
  if (transfer.phase === 'arrived') {
    const arrivedAgo = Math.max(0, Date.now() - (transfer.arrivedAt ?? transfer.confirmedAt))
    return copy.transferArrivedAgo.replace('{t}', formatCountdown(arrivedAgo, locale))
  }
  if (transfer.phase === 'delayed') return `${copy.transitSlower} · ${elapsed}`
  if (transfer.phase === 'stuck') return `${copy.transitStuck} · ${elapsed}`
  if (transfer.phase === 'untracked') return copy.transitUntracked
  return copy.transitSentAgo.replace('{t}', elapsed)
}

function layerZeroEnvironment(srcChainId: number): 'mainnet' | 'testnet' {
  const resolved = getClientChainConfig(srcChainId)
  return resolved.status === 'ok' ? resolved.config.environment : 'testnet'
}

/** One transfer's block: amount + age, the route, both chain names, the receipt links. */
export function TransferRoute({
  locale,
  transfer,
  onRetry,
  retryBusy = false,
  retryOutcome = null,
}: {
  locale: Locale
  transfer: BridgeTransferView
  /** Absent when no wallet is connected: the retry signs from the user's own account. */
  onRetry?: (transfer: BridgeTransferView) => void
  retryBusy?: boolean
  retryOutcome?: RetryOutcome | null
}) {
  const copy = getCopy(locale).portfolio.assets
  const srcName = transferChainName(transfer.srcChainId)
  const dstName = transferChainName(transfer.dstChainId)
  const moving = transfer.phase !== 'untracked' && transfer.phase !== 'arrived'
  // The button appears when the last poll observed the destination still holding the message
  // and the executor has had its own attempts (see bridgeRetryReady); the click re-reads the slot.
  const retryable = transfer.retryReady === true
  return (
    <section className="cc-status__item" data-state={transfer.phase}>
      <div className="cc-status__head">
        <span className="cc-status__amount" data-numeric>
          {fmtTokenAmountExact(BigInt(transfer.amountLD), transfer.decimals, locale)}{' '}
          <span className="ax-ticker">{transfer.symbol}</span>
          {transfer.tokenKind === 'credit' ? (
            <span className="registration-spread__tag">{copy.creditGroup}</span>
          ) : null}
        </span>
        <span className="cc-status__when">{transferNote(locale, transfer)}</span>
      </div>
      <div className="cc-status__route">
        <span className="cc-status__badge">
          <ChainLogoMark chainId={transfer.srcChainId} size={24} />
        </span>
        <span className="cc-status__wire" aria-hidden="true">
          {/* Every moving token drags the lit line, late ones included: a transfer that is slow
              keeps the in-flight route, only the note above changes. */}
          {moving ? <span className="cc-status__trail" /> : null}
          {moving ? (
            <span className="cc-status__mover">
              <TokenIconMark symbol={transfer.symbol} size={18} />
            </span>
          ) : null}
        </span>
        <span className="cc-status__badge cc-status__badge--dst">
          <ChainLogoMark chainId={transfer.dstChainId} size={24} />
        </span>
      </div>
      <div className="cc-status__names">
        <span>{srcName}</span>
        <span>{dstName}</span>
      </div>
      <div className="cc-status__links">
        <TxHashChip
          locale={locale}
          txHash={transfer.id}
          txChainId={transfer.srcChainId}
          label={copy.transferSourceTx}
        />
        <span className="cc-status__actions">
          {/* Late or stuck: the message is verified on the destination and nobody executed it.
              The retry re-sends that execution from the user's own wallet — the same permissionless
              call the executor makes, not a relayer. */}
          {retryable && onRetry ? (
            <button
              type="button"
              className="cc-status__retry"
              aria-busy={retryBusy || undefined}
              aria-disabled={retryBusy || undefined}
              onClick={() => {
                if (!retryBusy) onRetry(transfer)
              }}
            >
              {retryBusy ? copy.transferRetryChecking : copy.transferRetry}
            </button>
          ) : null}
          {transfer.phase !== 'transit' && transfer.phase !== 'arrived' ? (
            <a
              className="cc-status__lz"
              href={layerZeroScanTxUrl(layerZeroEnvironment(transfer.srcChainId), transfer.id)}
              target="_blank"
              rel="noreferrer"
            >
              {copy.transferViewChain}
            </a>
          ) : null}
        </span>
      </div>
      {retryOutcome ? (
        <p className="cc-status__retry-note" role="alert">
          {retryOutcome === 'already'
            ? copy.transferRetryAlready
            : retryOutcome === 'no-packet'
              ? copy.transferRetryNoPacket
              : copy.transferRetryFailed}
        </p>
      ) : null}
    </section>
  )
}

/** One history receipt: compact enough that five fit without turning the window into a list of
 *  full routes. The live route stays in the in-flight group above. */
export function ArrivedTransferRow({
  locale,
  transfer,
}: {
  locale: Locale
  transfer: BridgeTransferView
}) {
  const copy = getCopy(locale).portfolio.assets
  const srcName = transferChainName(transfer.srcChainId)
  const dstName = transferChainName(transfer.dstChainId)
  return (
    <div className="cc-history">
      <div className="cc-history__head">
        <span className="cc-status__amount" data-numeric>
          {fmtTokenAmountExact(BigInt(transfer.amountLD), transfer.decimals, locale)}{' '}
          <span className="ax-ticker">{transfer.symbol}</span>
          {transfer.tokenKind === 'credit' ? (
            <span className="registration-spread__tag">{copy.creditGroup}</span>
          ) : null}
        </span>
        <span className="cc-history__when">
          <Check className="cc-history__check" aria-hidden="true" size={12} />
          {transferNote(locale, transfer)}
        </span>
      </div>
      {/* Each receipt sits right behind the chain it belongs to: the source transaction after the
          source chain, the delivery transaction after the destination chain. */}
      <div className="cc-history__meta">
        <span className="cc-history__leg">
          <span className="cc-history__chain" role="img" aria-label={srcName} title={srcName}>
            <ChainLogoMark chainId={transfer.srcChainId} size={14} />
          </span>
          <TxHashChip
            locale={locale}
            txHash={transfer.id}
            txChainId={transfer.srcChainId}
            label={copy.transferSourceTx}
          />
        </span>
        {/* A real arrow: a hairline that stretches to whatever is left and ends in an arrowhead, so
            the source leg sits flush left and the destination leg flush right — the same two edges
            as the line above. */}
        <span className="cc-history__arrow" aria-hidden="true">
          <svg className="cc-history__arrow-line" stroke="currentColor">
            <line x1="0" y1="7.5" x2="100%" y2="7.5" strokeWidth="1.0625" />
          </svg>
          <ArrowRight className="cc-history__arrow-head" size={15} />
        </span>
        <span className="cc-history__leg">
          <span className="cc-history__chain" role="img" aria-label={dstName} title={dstName}>
            <ChainLogoMark chainId={transfer.dstChainId} size={14} />
          </span>
          {transfer.deliveredTxHash ? (
            <TxHashChip
              locale={locale}
              txHash={transfer.deliveredTxHash}
              txChainId={transfer.dstChainId}
              label={copy.transferDestTx}
            />
          ) : null}
        </span>
      </div>
    </div>
  )
}

export function TransferStatusDialog({
  locale,
  inFlight,
  recent,
  showHint,
  onClose,
  onRetry,
  retryBusyId,
  retryOutcome,
}: {
  locale: Locale
  inFlight: readonly BridgeTransferView[]
  recent: readonly BridgeTransferView[]
  showHint: boolean
  onClose: () => void
  /** Absent when no wallet is connected: the retry is signed by the user's own account. */
  onRetry?: (transfer: BridgeTransferView) => void
  retryBusyId?: string | null
  retryOutcome?: { id: string; kind: RetryOutcome } | null
}) {
  const copy = getCopy(locale).portfolio.assets
  const [showAllRecent, setShowAllRecent] = useState(false)
  const visibleRecent = showAllRecent
    ? recent
    : recent.slice(0, RECENT_ARRIVED_PREVIEW)
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <ActionDialogShell title={copy.transferStatusTitle} closeLabel={getCopy(locale).common.close}>
        <div className="cc-status">
          {inFlight.length > 0 ? (
            <section className="cc-status__group" aria-label={copy.transferInFlightGroup}>
              {recent.length > 0 ? (
                <h3 className="cc-status__group-label">{copy.transferInFlightGroup}</h3>
              ) : null}
              {inFlight.map((transfer) => (
                <TransferRoute
                  key={transfer.id}
                  locale={locale}
                  transfer={transfer}
                  {...(onRetry ? { onRetry } : {})}
                  retryBusy={retryBusyId === transfer.id}
                  retryOutcome={retryOutcome?.id === transfer.id ? retryOutcome.kind : null}
                />
              ))}
            </section>
          ) : null}
          {recent.length > 0 ? (
            <section className="cc-status__group" aria-label={copy.transferRecentGroup}>
              <h3 className="cc-status__group-label">{copy.transferRecentGroup}</h3>
              {visibleRecent.map((transfer) => (
                <ArrivedTransferRow key={transfer.id} locale={locale} transfer={transfer} />
              ))}
              {recent.length > RECENT_ARRIVED_PREVIEW ? (
                <button
                  type="button"
                  className="cc-history__more"
                  aria-expanded={showAllRecent}
                  onClick={() => setShowAllRecent((current) => !current)}
                >
                  {showAllRecent
                    ? copy.transferShowLess
                    : copy.transferShowAll.replace('{n}', String(recent.length))}
                </button>
              ) : null}
            </section>
          ) : null}
          {showHint ? <p className="cc-status__hint">{copy.transferCloseHint}</p> : null}
        </div>
      </ActionDialogShell>
    </Dialog>
  )
}

/** A dialog needs a review shape even before a spec exists; it paints nothing until one does. */
const EMPTY_REVIEW: ConfirmReview = { kind: 'exchange', input: [], output: [] }

/** The retry's own confirmation, progress and receipt, mounted next to the list so they survive
 *  the window being closed mid-flight. */
function TransferRetryDialogs({ locale, retry }: { locale: Locale; retry: TransferRetry }) {
  const copy = getCopy(locale).portfolio.assets
  return (
    <>
      <TxConfirmDialog
        locale={locale}
        confirm={retry.confirm}
        title={copy.transferRetryTitle}
        confirmLabel={copy.transferRetry}
        review={retry.review ?? EMPTY_REVIEW}
      />
      <TxProgressDialog
        locale={locale}
        title={copy.transferRetryTitle}
        state={retry.tx.display}
        txHash={retry.tx.context.txHash}
        txChainId={retry.tx.context.chainId}
        errorKind={retry.tx.context.errorKind}
        submitted={retry.tx.context.submitted}
        open={retry.tx.active && !retry.successOpen}
        onDismiss={retry.tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={copy.transferRetryDoneTitle}
        lead={copy.transferRetryDoneLead}
        accent={copy.transferRetryAccent}
        rows={retry.rows}
        txHash={retry.receipt?.hash}
        txChainId={retry.receipt?.chainId}
        receiptLogs={retry.receipt?.logs ?? null}
        open={retry.successOpen}
        onOpenChange={(next) => {
          retry.setSuccessOpen(next)
          if (!next) retry.confirm.reset()
        }}
      />
    </>
  )
}

/**
 * The window's list, without any wallet machinery: the retry arrives as an optional piece so the
 * list can render (and be tested) on its own. `TransferWindow` is the mounted entry.
 */
export function TransferWindowHost({
  locale,
  retry,
}: {
  locale: Locale
  retry?: TransferRetry
}) {
  const { open, source } = useTransferWindow()
  const transfers = useBridgeTransfers()
  const inFlight = useMemo(() => inFlightTransfers(transfers), [transfers])
  const recent = useMemo(() => recentArrivedTransfers(transfers), [transfers])
  const relevant = inFlight.length + recent.length
  useEffect(() => {
    if (open && relevant === 0) closeTransferWindow()
  }, [open, relevant])
  if (!open || relevant === 0) return null
  return (
    <TransferStatusDialog
      locale={locale}
      inFlight={inFlight}
      recent={recent}
      showHint={source === 'send'}
      onClose={closeTransferWindow}
      {...(retry?.connected ? { onRetry: retry.startRetry } : {})}
      retryBusyId={retry?.busyId ?? null}
      retryOutcome={retry?.outcome ?? null}
    />
  )
}

/** Page entry: the list plus the retry it offers on late transfers. */
export function TransferWindow({ locale }: { locale: Locale }) {
  const retry = useTransferRetry(locale)
  return (
    <>
      <TransferWindowHost locale={locale} retry={retry} />
      <TransferRetryDialogs locale={locale} retry={retry} />
    </>
  )
}
