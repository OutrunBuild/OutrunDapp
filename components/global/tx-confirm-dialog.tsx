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
import { gasQuoteFailureText } from './tx-copy'
import { markTxFee, markTxOpen } from './tx-timing'
import { GasEditor, GasSummaryRow } from './gas-setting'
import { useAccountCenter } from './use-account-center'
import { useGasQuote, prewarmGasQuote, type GasOverride, type GasQuote } from './use-gas-quote'
import type { WriteFlow, WriteOutcome, WriteSpec } from './use-tx-center'
import { useComplianceGate } from '@/components/compliance/compliance-gate-provider'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field'

/** One leg of an exchange review; the label keeps the flow's voice ("You pay", "You supply"). */
export type ConfirmLeg = { label: string; amount: string; symbol: string }

/** A ledger row keys by exactly one of two voices: a token symbol (ticker) or a kind label
 *  (body copy — refund legs). The union makes a row with neither or both a compile error. */
export type LedgerLeg = { amount: ReactNode } & (
  | { symbol: string; label?: never }
  | { label: string; symbol?: never }
)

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
    }
  | {
      kind: 'ledger'
      nameplate?: { title: string }
      legs: LedgerLeg[]
      rows?: ConfirmRow[]
    }
  | {
      kind: 'custom'
      content: ReactNode
      rows?: ConfirmRow[]
      /** Flush the Network-fee band to the body rail (custom bodies that lay out their own
       *  unframed ledger use this; framed/plated bodies keep the band's 12px gutter). */
      flush?: boolean
    }

/** How long Confirm waits for a network fee that has not landed before it lets the send go
 *  without one (the send prices itself): a stalled RPC must not trap the window. */
export const TX_FEE_FALLBACK_MS = 6000

export type TxConfirmOptions = {
  /** Runs once at the moment Confirm is released (or immediately for external wallets). */
  onBeforeExecute?: (spec: WriteSpec) => void
  /**
   * Market re-check at Confirm (never sign a quote fetched before the click). Resolve null
   * when the fresh market still meets the staged spec; resolve a replacement spec when it
   * moved (the host has already refreshed its own rows); throw when it cannot be checked —
   * the window then keeps the old spec and asks for a retry instead of signing blind.
   */
  revalidate?: () => Promise<WriteSpec | null>
  onOutcome?: (outcome: WriteOutcome) => void
}

export type TxConfirmFlow = {
  /** The dialog is painted (embedded only). */
  open: boolean
  /** The write is staged and the card is about to paint — one frame at most, never a wait. */
  preparing: boolean
  pendingSpec: WriteSpec | null
  gasQuote: GasQuote
  gasEditing: boolean
  /** The market is being re-checked before signing (Confirm is held meanwhile). */
  checkingPrice: boolean
  /** 'refreshed' = the staged spec was replaced by a fresher one; 'unavailable' = the
   *  re-check failed. Null while nothing moved. */
  priceNote: 'refreshed' | 'unavailable' | null
  /** Stage a prepared write. Embedded wallets open the review; external wallets execute. */
  request: (
    spec: WriteSpec,
    options?: TxConfirmOptions,
  ) => Promise<WriteOutcome | undefined>
  /** Measure the fee for a write the user has not submitted yet (Layer 2). Best-effort. */
  prewarm: (spec: WriteSpec) => void
  enterGas: () => void
  leaveGas: () => void
  execute: () => Promise<WriteOutcome | undefined>
  reset: () => void
  running: boolean
  invalid: boolean
  /** The prepared write could not be sized (rejected estimate / would revert). */
  gasFailed: boolean
}

/** What a host that draws its own action row (`actions`) needs to lock its Confirm exactly
 *  like the shell's default one — the gate lives in one place, so it cannot drift per host. */
export type ConfirmLock = {
  /** True while the shell's own Confirm would be disabled. */
  disabled: boolean
  /** The network fee has landed neither as a number nor as a failure: the row is still saying
   *  it is calculating. */
  feePending: boolean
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
  const compliance = useComplianceGate()
  const [pendingSpec, setPendingSpec] = useState<WriteSpec | null>(null)
  const [opened, setOpened] = useState(false)
  const [gasOverride, setGasOverride] = useState<GasOverride | null>(null)
  const [gasEditing, setGasEditing] = useState(false)
  const [checkingPrice, setCheckingPrice] = useState(false)
  const [priceNote, setPriceNote] = useState<'refreshed' | 'unavailable' | null>(null)
  const optionsRef = useRef<TxConfirmOptions | null>(null)
  const liveConnectionRef = useRef({
    connected: center.connected,
    address: center.address,
    walletKind: tx.walletKind,
  })
  liveConnectionRef.current = {
    connected: center.connected,
    address: center.address,
    walletKind: tx.walletKind,
  }
  const unmountedRef = useRef(false)
  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
    }
  }, [])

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

  // Paint once, complete — without holding the card hostage to the fee. Every review row is
  // known the moment the write is staged, so the card opens at once; the one value still
  // landing (the network fee) holds its own row from the first paint (TxConfirmDialog draws it
  // as pending) and takes its place when it arrives, so nothing shifts. Waiting for the quote
  // before opening — with a four-second fallback — left the form greyed-out and motionless
  // for seconds on a slow link.
  useEffect(() => {
    if (pendingSpec && !opened) {
      // Click → open is the first of the two waits the user feels (dev-only timing mark).
      markTxOpen()
      setOpened(true)
    }
  }, [pendingSpec, opened])

  // Open → network fee landed is the second wait; the mark lands once per window.
  useEffect(() => {
    if (opened && gasQuote.ready) markTxFee()
  }, [opened, gasQuote.ready])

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
    setPriceNote(null)
    optionsRef.current = null
  }, [tx.reset, tx.running])

  // A wallet-side chain switch makes the prepared write unexecutable. The wagmi cache is
  // exactly what lags, so probe the provider directly; a running broadcast is left alone
  // (see reset).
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

  // A spec is priced only up to its own deadline: swap legs revert on-chain past theirs, and
  // every other leg was quoted (amounts, fees, allowance) against a chain state that has moved.
  // Once the deadline passes the window must not send — it closes like a wallet chain switch,
  // so the host re-quotes instead of signing a batch that can only revert. A deadline of 0 is
  // a flow that declared no validity (direct claims) and is left alone.
  const expired = useCallback(
    (spec: WriteSpec): boolean => spec.deadline > 0 && Date.now() / 1000 > spec.deadline,
    [],
  )
  useEffect(() => {
    if (!opened || pendingSpec == null || pendingSpec.deadline <= 0) return
    const msLeft = pendingSpec.deadline * 1000 - Date.now()
    const timer = setTimeout(() => reset(), Math.max(0, msLeft))
    return () => clearTimeout(timer)
  }, [opened, pendingSpec, reset])

  const runRef = useRef(run)
  runRef.current = run
  const gatingRef = useRef(false)

  const request = useCallback(
    async (
      spec: WriteSpec,
      options?: TxConfirmOptions,
    ): Promise<WriteOutcome | undefined> => {
      // No connection / no Privy app id = no executable write: stop here instead of opening a
      // confirmation that cannot run.
      if (!center.connected || !isWeb3Configured() || center.address == null) return undefined
      if (gatingRef.current) return undefined
      const initialAddress = center.address.toLowerCase()
      gatingRef.current = true
      let accepted: boolean
      try {
        accepted = await compliance.ensureAccepted()
      } finally {
        gatingRef.current = false
      }
      if (!accepted) return 'cancelled'
      const live = liveConnectionRef.current
      if (
        unmountedRef.current ||
        !live.connected ||
        !isWeb3Configured() ||
        live.address == null ||
        live.address.toLowerCase() !== initialAddress ||
        expired(spec)
      ) {
        return 'cancelled'
      }
      // Read per request: a later request after a wallet switch must not keep the previous kind.
      optionsRef.current = options ?? null
      if (confirmRoute(live.walletKind) === 'direct') {
        return runRef.current(spec, options ?? null)
      }
      setGasOverride(null)
      setGasEditing(false)
      setOpened(false)
      setPriceNote(null)
      setPendingSpec(spec)
      return undefined
    },
    [center.address, center.connected, compliance, expired],
  )

  const execute = useCallback(async (): Promise<WriteOutcome | undefined> => {
    if (!pendingSpec) return undefined
    // The timer above covers an idle window; this covers a Confirm that lands after the
    // deadline but before the timer's turn — never send a quote the chain has outlived.
    if (expired(pendingSpec)) {
      reset()
      return undefined
    }
    // Never sign a quote fetched before the click: re-check the market now. A replacement
    // spec is staged and the user confirms again on the refreshed numbers.
    const revalidate = optionsRef.current?.revalidate
    if (revalidate) {
      setCheckingPrice(true)
      try {
        const next = await revalidate()
        if (next != null) {
          setPendingSpec(next)
          setGasOverride(null)
          setGasEditing(false)
          setPriceNote('refreshed')
          return undefined
        }
        setPriceNote(null)
      } catch {
        setPriceNote('unavailable')
        return undefined
      } finally {
        setCheckingPrice(false)
      }
    }
    const spec: WriteSpec = gasOverride ? { ...pendingSpec, ...gasOverride } : pendingSpec
    return run(spec, optionsRef.current)
  }, [expired, gasOverride, pendingSpec, reset, run])

  const leaveGas = useCallback(() => {
    // Leaving the fee view never strands an invalid custom price behind the summary row.
    if (gasQuote.invalid) gasQuote.select('market')
    setGasEditing(false)
  }, [gasQuote])

  // Layer 2: measure this write's fee while the user is still typing, so the window opens
  // with its fee row final. Best-effort — a miss or a stale product just means the window
  // quotes on open, exactly as before.
  const prewarm = useCallback(
    (spec: WriteSpec): void => {
      // External wallets confirm inside their own prompt: there is no window to prepare.
      // Also skip prewarming before compliance acceptance so plain EOAs never silently
      // trigger an EIP-7702 previewAuthorization signature prior to acknowledgement.
      if (tx.walletKind === 'external' || compliance.status !== 'accepted') return
      const provider = getActiveEip1193Provider()
      const eoa = (spec.account ?? spec.review?.account ?? null) as Hex | null
      if (!provider || !eoa) return
      void prewarmGasQuote({
        provider,
        chainId: spec.expectedChainId,
        eoa,
        kernel: (spec.kernel as Hex | undefined) ?? null,
        data: spec.batchCallData ?? null,
        direct: spec.direct ?? null,
        ...(spec.direct ? {} : { previewAuthorization: tx.previewAuthorization }),
      })
    },
    [compliance.status, tx],
  )

  return {
    open: pendingSpec != null && opened,
    preparing: pendingSpec != null && !opened,
    pendingSpec,
    gasQuote,
    gasEditing,
    request,
    prewarm,
    enterGas: () => setGasEditing(true),
    leaveGas,
    execute,
    reset,
    running: tx.running,
    invalid: gasQuote.ready && gasQuote.invalid,
    gasFailed: gasQuote.failed,
    checkingPrice,
    priceNote,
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
      <div className="claim-confirm">
        <div className="claim-confirm__ledger">
          {review.nameplate ? (
            <div className="claim-confirm__nameplate">
              <p className="claim-confirm__kind">{review.nameplate.title}</p>
            </div>
          ) : null}
          <dl className="claim-confirm__legs">
            {review.legs.map((leg, index) => {
              const key = leg.label ?? leg.symbol
              const ticker = leg.label == null
              return (
                <div key={`${key}-${index}`} className="claim-confirm__leg">
                  <dt className={ticker ? 'claim-confirm__symbol ax-ticker' : 'claim-confirm__key'}>
                    {key}
                  </dt>
                  <dd className="claim-confirm__amount" data-numeric>
                    {leg.amount}
                  </dd>
                </div>
              )
            })}
          </dl>
          <ReviewRows rows={rows} />
        </div>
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
    </div>
  )
}

/** Shared confirmation shell: per-flow body + Network Fee row/editor + Revise/Confirm. */
export function TxConfirmDialog({
  locale,
  confirm,
  title,
  confirmLabel,
  reviseLabel,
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
  /** Flow-voice escape label; flows with no "amount" concept name their own (Launch = Revise). */
  reviseLabel?: string
  review: ConfirmReview
  /** Extra content after the gas row (source refs, cross-chain notes, …). */
  footer?: ReactNode
  /** Full action-row override (flows whose actions are not the default Revise/Confirm pair).
   *  A function receives the shell's own Confirm lock — `ConfirmLock` — so a host's Confirm
   *  can never be looser than the default one. */
  actions?: ReactNode | ((lock: ConfirmLock) => ReactNode)
  /** Open before the write is staged (host dialog whose prepare runs after opening). */
  open?: boolean
  /** Host-side close hook (clear its own row state, refresh data). */
  onClose?: () => void
}) {
  const copy = getCopy(locale)
  const gas = confirm.gasQuote
  const gasReady = gas.ready
  // The fee is on its way (a quote that failed draws its error line instead). Its row is on
  // the card from the first paint, so the number landing later moves nothing. Only a staged
  // write has a quote coming: a window opened without one (a prepare that failed) has no fee
  // row at all, as before — nothing there would ever stop calculating.
  const feePending = confirm.pendingSpec != null && !gasReady && !confirm.gasFailed
  // Confirm waits for the fee it is about to spend — but not forever: past the fallback the
  // send may go without a quote, as it always could once the old four-second wait ran out.
  const [feeStalled, setFeeStalled] = useState(false)
  useEffect(() => {
    setFeeStalled(false)
    if (!feePending) return
    const id = window.setTimeout(() => setFeeStalled(true), TX_FEE_FALLBACK_MS)
    return () => window.clearTimeout(id)
  }, [feePending, confirm.pendingSpec])
  // One lock for every Confirm on this shell, the default button and host-drawn rows alike.
  const confirmLocked =
    confirm.checkingPrice ||
    confirm.pendingSpec == null ||
    confirm.running ||
    confirm.gasFailed ||
    (gasReady && gas.invalid) ||
    (feePending && !feeStalled)
  const rows = review.rows ?? []
  // Business rows belong inside the receipt plates; only custom bodies (which own their
  // layout) keep them in the outer band, and Network fee always stays outside the plates.
  const plateRows = review.kind === 'custom' ? [] : rows
  const bandRows = review.kind === 'custom' ? rows : []
  // Fee-only bodies (custom flow that paints nothing above the band): the band's top
  // margin is tuned for content above it and reads as a hole under the title without one.
  const feeOnly = review.kind === 'custom' && review.content == null && bandRows.length === 0
  // Ledger bodies draw no plate, so the fee strip aligns flush with the summary instead of
  // to a plate gutter that is not there. Custom bodies opt in via `flush` when they lay out
  // their own unframed ledger (the fee-settlement flow table).
  const unframed =
    review.kind === 'ledger' || (review.kind === 'custom' && review.flush === true)
  const summary = (
    <>
      <ReviewBody review={review} rows={plateRows} />
      {bandRows.length > 0 || gasReady || feePending ? (
        <dl
          className={`swap-review__meta tx-confirm__meta${feeOnly ? ' tx-confirm__meta--solo' : ''}${unframed ? ' tx-confirm__meta--flush' : ''}`}
        >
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
          ) : feePending ? (
            <div className="swap-review__meta-row">
              {/* The fee row's exact box (label, value cell, chevron width), not yet a control. */}
              <div className="gas-row gas-row--pending">
                <span className="gas-row__label">{copy.verse.gasNetworkFee}</span>
                <span className="gas-row__value">
                  <span className="gas-row__pending" role="status" aria-live="polite">
                    <span className="swap-panel__pending-spinner" aria-hidden="true" />
                    {copy.verse.gasPending}
                  </span>
                </span>
                <span className="gas-row__chevron" aria-hidden="true" />
              </div>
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
                <FieldError>{gasQuoteFailureText(locale, gas.failureKind)}</FieldError>
              ) : null}
              {confirm.priceNote != null ? (
                <p className="panel-note" role="status">
                  {confirm.priceNote === 'refreshed'
                    ? copy.common.txPriceRefreshed
                    : copy.common.txPriceUnavailable}
                </p>
              ) : null}
              {footer}
              <div className="tx-confirm__actions">
                {typeof actions === 'function' ? (
                  actions({ disabled: confirmLocked, feePending })
                ) : (
                  actions ?? (
                    <div className="swap-review__actions">
                      <Button variant="outline" onClick={confirm.reset}>
                        {reviseLabel ?? copy.verse.revise}
                      </Button>
                      <Button
                        className="ax-ghost-cta"
                        // The review stays mounted under the progress dialog while the write
                        // runs, so `running` must lock Confirm against re-entry.
                        disabled={confirmLocked}
                        onClick={() => void confirm.execute()}
                      >
                        {confirmLabel}
                      </Button>
                    </div>
                  )
                )}
              </div>
            </>
          )}
        </div>
      </ActionDialogShell>
    </Dialog>
  )
}
