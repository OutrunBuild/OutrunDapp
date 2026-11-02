'use client'

/**
 * Shared pre-signature confirmation for embedded wallets.
 *
 * Privy's embedded wallet signs raw (`showWalletUIs: false`), so the product must own the
 * review surface: one shell, one Network Fee control, per-flow content. External wallets
 * already show a full confirmation in their own UI — `request()` executes those directly
 * and never opens this dialog.
 *
 * The hook never creates a tx center: it receives the caller's `WriteFlow`, because the
 * progress/success dialogs and the post-write clearing hang off that same instance.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowDown, ChevronLeft } from 'lucide-react'
import type { Hex } from 'viem'

import type { Locale } from '@/lib/data/site-data'
import { getActiveEip1193Provider, isWeb3Configured } from '@/lib/web3/active-provider'

import { ActionDialogShell } from './action-dialogs'
import { getCopy } from './copy'
import { GasEditor, GasSummaryRow } from './gas-setting'
import { useAccountCenter } from './use-account-center'
import { useGasQuote, type GasOverride, type GasQuote } from './use-gas-quote'
import type { WriteFlow, WriteOutcome, WriteSpec } from './use-tx-center'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field'

/** One leg of an exchange review; the label keeps the flow's voice ("You pay", "You supply"). */
export type ConfirmLeg = { label: string; amount: string; symbol: string }

export type ConfirmRow = { label: string; value: ReactNode }

/** Per-flow review content. The shell, Network Fee row and actions are shared. */
export type ConfirmReview =
  | {
      kind: 'exchange'
      /** Paid/supplied side (one or more legs). */
      input: ConfirmLeg[]
      /** Received side (one or more legs). */
      output: ConfirmLeg[]
      /** Protective minimum line (min received / min LP). */
      min?: { label: string; value: string }
      rows?: ConfirmRow[]
      note?: string
    }
  | {
      kind: 'ledger'
      nameplate?: { title: string; groupLabel?: string }
      legs: Array<{ symbol: string; amount: ReactNode }>
      rows?: ConfirmRow[]
      note?: string
    }
  | {
      kind: 'custom'
      content: ReactNode
      rows?: ConfirmRow[]
      note?: string
      /** Rendered after the gas row (source refs, unwired notes, …). */
      footer?: ReactNode
    }

export type TxConfirmOptions = {
  /** Runs once at the moment Confirm is released (or immediately for external wallets). */
  onBeforeExecute?: (spec: WriteSpec) => void
  onOutcome?: (outcome: WriteOutcome) => void
}

export type TxConfirmFlow = {
  /** The dialog is painted (embedded only). */
  open: boolean
  /** The write is staged but the gas quote is still landing. */
  preparing: boolean
  pendingSpec: WriteSpec | null
  gasQuote: GasQuote
  gasEditing: boolean
  /** Stage a prepared write. Embedded wallets open the review; external wallets execute. */
  request: (
    spec: WriteSpec,
    options?: TxConfirmOptions,
  ) => Promise<WriteOutcome | undefined>
  enterGas: () => void
  leaveGas: () => void
  execute: () => Promise<WriteOutcome | undefined>
  reset: () => void
  running: boolean
  invalid: boolean
  /** The prepared write could not be sized (rejected estimate / would revert). */
  gasFailed: boolean
}

/** Wallet routing at request time. `unknown` (address known, wallet list not ready) keeps
 *  the pre-refactor embedded default so a slow wallet list cannot misroute a Privy write. */
export function confirmRoute(
  walletKind: 'embedded' | 'external' | 'unknown',
): 'confirm' | 'direct' {
  return walletKind === 'external' ? 'direct' : 'confirm'
}

export function useTxConfirm(locale: Locale, tx: WriteFlow): TxConfirmFlow {
  const center = useAccountCenter()
  const [pendingSpec, setPendingSpec] = useState<WriteSpec | null>(null)
  const [opened, setOpened] = useState(false)
  const [gasOverride, setGasOverride] = useState<GasOverride | null>(null)
  const [gasEditing, setGasEditing] = useState(false)
  const optionsRef = useRef<TxConfirmOptions | null>(null)
  // Latched at request time: a wallet list that resolves later must not turn an open
  // confirmation into a silent direct send (or vice versa).
  const kindRef = useRef<'embedded' | 'external' | null>(null)

  const gasQuote = useGasQuote({
    locale,
    chainId: pendingSpec?.expectedChainId ?? null,
    eoa: (pendingSpec?.account ?? pendingSpec?.review?.account ?? null) as Hex | null,
    kernel: (pendingSpec?.kernel as Hex | undefined) ?? null,
    data: pendingSpec?.batchCallData ?? null,
    direct: pendingSpec?.direct ?? null,
    active: pendingSpec != null && tx.display === 'idle',
    resetToken: pendingSpec,
    // Direct writes never carry a 7702 authorization, so there is nothing to preview.
    previewAuthorization: pendingSpec?.direct ? undefined : tx.previewAuthorization,
    onResolved: setGasOverride,
  })

  // Paint once, complete: for embedded wallets the fee row must be in hand (or the 4s
  // fallback spent) before the card appears, otherwise the row pops in after render.
  useEffect(() => {
    if (!pendingSpec || opened) return
    if (kindRef.current === 'external' || gasQuote.settled) {
      setOpened(true)
      return
    }
    const id = setTimeout(() => setOpened(true), 4000)
    return () => clearTimeout(id)
  }, [pendingSpec, opened, gasQuote.settled])

  // A confirmed write closes the confirmation for good: the receipt dialog is the last
  // surface. Reverted/cancelled keep the staged spec so the same window can retry.
  useEffect(() => {
    if (tx.display !== 'confirmed') return
    setPendingSpec(null)
    setOpened(false)
    setGasOverride(null)
    setGasEditing(false)
    optionsRef.current = null
  }, [tx.display])

  const reset = useCallback(() => {
    // An in-flight wallet request cannot be cancelled: resetting would bump the run
    // generation and skip the central post-write refresh for a transaction that lands.
    if (tx.running) return
    tx.reset()
    setPendingSpec(null)
    setOpened(false)
    setGasOverride(null)
    setGasEditing(false)
    optionsRef.current = null
    kindRef.current = null
  }, [tx.reset, tx.running])

  // A wallet-side chain switch makes the prepared write unexecutable. The cached
  // `center.chainId` is exactly what lags, so probe the provider directly; a running
  // broadcast is left alone (see reset).
  useEffect(() => {
    if (!opened || pendingSpec == null) return
    const expected = pendingSpec.expectedChainId
    let cancelled = false
    const check = async () => {
      const provider = getActiveEip1193Provider()
      if (!provider) return
      try {
        const live = Number(await provider.request({ method: 'eth_chainId' }))
        if (!cancelled && live !== expected) reset()
      } catch {
        // Provider probe failed: keep the dialog rather than guess a chain change.
      }
    }
    void check()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [opened, pendingSpec, reset])

  const run = useCallback(
    async (spec: WriteSpec, options: TxConfirmOptions | null): Promise<WriteOutcome> => {
      options?.onBeforeExecute?.(spec)
      const outcome = spec.direct ? await tx.executeDirect(spec) : await tx.executeSession(spec)
      options?.onOutcome?.(outcome)
      return outcome
    },
    [tx],
  )

  const request = useCallback(
    async (
      spec: WriteSpec,
      options?: TxConfirmOptions,
    ): Promise<WriteOutcome | undefined> => {
      // No connection / no Privy app id = no executable write. Harness and e2e builds stop
      // here instead of opening a confirmation that cannot run.
      if (!center.connected || !isWeb3Configured() || center.address == null) return undefined
      // Re-evaluate per request (the latch protects only the open window: a later request
      // after a wallet switch must not keep the previous kind).
      const kind = tx.walletKind === 'external' ? 'external' : 'embedded'
      kindRef.current = kind
      optionsRef.current = options ?? null
      if (confirmRoute(kind) === 'direct') {
        return run(spec, options ?? null)
      }
      setGasOverride(null)
      setGasEditing(false)
      setOpened(false)
      setPendingSpec(spec)
      return undefined
    },
    [center.address, center.connected, run, tx.walletKind],
  )

  const execute = useCallback(async (): Promise<WriteOutcome | undefined> => {
    if (!pendingSpec) return undefined
    const spec: WriteSpec = gasOverride ? { ...pendingSpec, ...gasOverride } : pendingSpec
    return run(spec, optionsRef.current)
  }, [gasOverride, pendingSpec, run])

  const leaveGas = useCallback(() => {
    // Leaving the fee view never strands an invalid custom price behind the summary row.
    if (gasQuote.invalid) gasQuote.select('market')
    setGasEditing(false)
  }, [gasQuote])

  return {
    open: pendingSpec != null && opened,
    preparing: pendingSpec != null && !opened,
    pendingSpec,
    gasQuote,
    gasEditing,
    request,
    enterGas: () => setGasEditing(true),
    leaveGas,
    execute,
    reset,
    running: tx.running,
    invalid: gasQuote.ready && gasQuote.invalid,
    gasFailed: gasQuote.failed,
  }
}

function ExchangeLeg({ leg, tone }: { leg: ConfirmLeg; tone: 'pay' | 'receive' }) {
  return (
    <div className="swap-review__leg">
      <span className="swap-review__label">{leg.label}</span>
      <span className="swap-review__amount">
        <span
          data-numeric
          className={tone === 'pay' ? 'swap-review__pay' : 'swap-review__receive'}
        >
          {leg.amount}
        </span>{' '}
        <span className="ax-ticker">{leg.symbol}</span>
      </span>
    </div>
  )
}

function ReviewRows({ rows }: { rows: ConfirmRow[] }) {
  if (rows.length === 0) return null
  return (
    <dl className="swap-review__extra">
      {rows.map((row, index) => (
        <div key={`${row.label}-${index}`} className="swap-review__meta-row">
          <dt>{row.label}</dt>
          <dd data-numeric>{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function ReviewBody({ review, rows }: { review: ConfirmReview; rows: ConfirmRow[] }) {
  if (review.kind === 'custom') return <>{review.content}</>
  if (review.kind === 'ledger') {
    return (
      <div className="claim-confirm tx-confirm__plate">
        <div className="claim-confirm__ledger">
          {review.nameplate ? (
            <div className="claim-confirm__nameplate">
              <p className="claim-confirm__kind">{review.nameplate.title}</p>
              {review.nameplate.groupLabel ? (
                <p className="claim-confirm__group-label">{review.nameplate.groupLabel}</p>
              ) : null}
            </div>
          ) : null}
          <dl className="claim-confirm__legs">
            {review.legs.map((leg, index) => (
              <div key={`${leg.symbol}-${index}`} className="claim-confirm__leg">
                <dt className="claim-confirm__symbol ax-ticker">{leg.symbol}</dt>
                <dd className="claim-confirm__amount" data-numeric>
                  {leg.amount}
                </dd>
              </div>
            ))}
          </dl>
          <ReviewRows rows={rows} />
        </div>
        {review.note ? <p className="claim-confirm__note">{review.note}</p> : null}
      </div>
    )
  }
  return (
    <div className="swap-review">
      {review.input.length > 0 ? (
        <div className="swap-review__group">
          {review.input.map((leg, index) => (
            <ExchangeLeg key={`in-${leg.label}-${leg.symbol}-${index}`} leg={leg} tone="pay" />
          ))}
        </div>
      ) : null}
      {review.input.length > 0 && review.output.length > 0 ? (
        <span className="pol-mint__arrow" aria-hidden="true">
          <ArrowDown size={16} />
        </span>
      ) : null}
      {review.output.length > 0 || review.min || rows.length > 0 ? (
        <div className="swap-review__group">
          {review.output.map((leg, index) => (
            <ExchangeLeg key={`out-${leg.label}-${leg.symbol}-${index}`} leg={leg} tone="receive" />
          ))}
          {review.min ? (
            <span className="swap-review__min">
              {review.min.label}
              <span data-numeric className="swap-review__min-value">
                {review.min.value}
              </span>
            </span>
          ) : null}
          <ReviewRows rows={rows} />
        </div>
      ) : null}
      {review.note ? <p className="claim-confirm__note">{review.note}</p> : null}
    </div>
  )
}

/** Shared confirmation shell: per-flow body + Network Fee row/editor + Revise/Confirm. */
export function TxConfirmDialog({
  locale,
  confirm,
  title,
  confirmLabel,
  review,
  footer,
  actions,
  open,
  onClose,
}: {
  locale: Locale
  confirm: TxConfirmFlow
  title: string
  confirmLabel: string
  review: ConfirmReview
  /** Extra content after the gas row (source refs, cross-chain notes, …). */
  footer?: ReactNode
  /** Full action-row override (flows whose actions are not the default Revise/Confirm pair). */
  actions?: ReactNode
  /** Open before the write is staged (host dialog whose prepare runs after opening). */
  open?: boolean
  /** Host-side close hook (clear its own row state, refresh data). */
  onClose?: () => void
}) {
  const copy = getCopy(locale)
  const gas = confirm.gasQuote
  const gasReady = gas.ready
  const rows = review.rows ?? []
  // Business rows belong inside the receipt plates; only custom bodies (which own their
  // layout) keep them in the outer band, and Network fee always stays outside the plates.
  const plateRows = review.kind === 'custom' ? [] : rows
  const bandRows = review.kind === 'custom' ? rows : []
  const summary = (
    <>
      <ReviewBody review={review} rows={plateRows} />
      {bandRows.length > 0 || gasReady ? (
        <dl className="swap-review__meta tx-confirm__meta">
          {bandRows.map((row, index) => (
            <div key={`${row.label}-${index}`} className="swap-review__meta-row">
              <dt>{row.label}</dt>
              <dd data-numeric>{row.value}</dd>
            </div>
          ))}
          {gasReady ? (
            <div className="swap-review__meta-row">
              <GasSummaryRow
                label={copy.verse.gasNetworkFee}
                value={gas.rowValue}
                usd={gas.rowUsd}
                onEdit={confirm.enterGas}
              />
            </div>
          ) : null}
        </dl>
      ) : null}
    </>
  )
  return (
    <Dialog
      open={open ?? confirm.open}
      onOpenChange={(next) => {
        if (!next) {
          confirm.reset()
          onClose?.()
        }
      }}
    >
      <ActionDialogShell
        title={confirm.gasEditing ? copy.verse.gasNetworkFee : title}
        closeLabel={copy.common.close}
        toolbar={
          confirm.gasEditing ? (
            <button
              type="button"
              className="pol-mint__back"
              aria-label={copy.common.back}
              onClick={confirm.leaveGas}
            >
              <ChevronLeft aria-hidden="true" size={16} />
            </button>
          ) : undefined
        }
      >
        <div aria-live="polite">
          {confirm.gasEditing && gasReady ? (
            <GasEditor quote={gas} title={copy.verse.gasTitle} onDone={confirm.leaveGas} />
          ) : (
            <>
              {summary}
              {gasReady && gas.invalid ? <FieldError>{copy.verse.gasInvalid}</FieldError> : null}
              {!gasReady && confirm.gasFailed ? (
                <FieldError>{copy.verse.gasQuoteFailed}</FieldError>
              ) : null}
              {footer}
              {review.kind === 'custom' ? review.footer : null}
              <div className="tx-confirm__actions">
                {actions ?? (
                  <div className="swap-review__actions">
                    <Button variant="outline" onClick={confirm.reset}>
                      {copy.verse.revise}
                    </Button>
                    <Button
                      className="ax-ghost-cta"
                      // The review stays mounted under the progress dialog while the write
                      // runs, so `running` must lock Confirm against re-entry.
                      disabled={
                        confirm.pendingSpec == null ||
                        confirm.running ||
                        confirm.gasFailed ||
                        (gasReady && gas.invalid)
                      }
                      onClick={() => void confirm.execute()}
                    >
                      {confirmLabel}
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </ActionDialogShell>
    </Dialog>
  )
}
