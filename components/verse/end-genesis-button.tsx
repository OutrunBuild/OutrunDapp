'use client'

/**
 * Genesis-stage stage-advance CTA (CurrentAction 卡): anyone may call the launcher's
 * changeStage(verseId) once triggerable — Fast Genesis the moment either threshold is met,
 * and any verse (Fast or not, thresholds met or not) once the deadline has passed
 * (lifecycle.md:51-55; met→Locked, missed→Refund, so the
 * trigger always ends Genesis). §29 direct write (faucet precedent): no allowance, no
 * amount, no review panel — the click's only round trip is the eth_chainId gate, then the
 * wallet popup. Confirming carries a stage-only writeScope, so the central refresh (served-
 * stage gate + router.refresh — no subgraph wait: changeStage moves no graph-aggregated
 * value) flips the whole page out of the genesis workbench in one refresh round trip.
 * Signed-out opens the login selector instead (faucet gate); a non-live account source (the
 * `source: 'harness'` seam unit tests inject) keeps the inert disabled look those tests render.
 */
import { useEffect, useMemo, useState } from 'react'
import type { Hex } from 'viem'

import type { Locale } from '@/lib/data/site-data'
import { executionChainId, getClientChainConfig } from '@/lib/web3/chains'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import { changeStageCall } from '@/lib/web3/session-actions'

import { getCopy } from '../global/copy'
import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { deadlineTone, formatCountdown } from '../global/signal-ui'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { useVerseThresholdMet } from './genesis-live'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'

export function EndGenesisButton({
  locale,
  verseIdParam,
  fastGenesis,
  thresholdMet,
  threshold,
  endsAt,
  initialNow,
  viewChain,
}: {
  locale: Locale
  /** Numeric on-chain verse id (URL segment, already normalized by the page) */
  verseIdParam: string
  fastGenesis: boolean
  /** Either threshold independently ≥ the minimum success amount — the server (canonical
   *  chain) verdict; the live label re-derives it from the view-chain sources (see
   *  `threshold`) and keeps this value when no chain-specific row applies */
  thresholdMet: boolean
  /** Min success threshold in uAsset units — the live verdict denominator over the
   *  view-chain funds (meters' threshold is the same number); null = unread: a chain-scoped
   *  verdict is false — the server thresholdMet stands only with no chain-specific source */
  threshold: number | null
  /** ISO timestamp; the non-Fast gate is wall clock against it. null = unrepresentable
   *  source timestamp (dirty row): no countdown, the on-chain gate still decides */
  endsAt: string | null
  /** Server render clock (RSC-supplied): the first client render reuses it verbatim, so the
   *  countdown text hydrated from the server HTML never disagrees with it. The tick adopts
   *  the client's own clock right after mount. */
  initialNow: number
  /** Chain the page rendered (verse.chainId): the advance executes here, the same chain the
   *  meters and the live verdict describe. */
  viewChain: number
}) {
  const copy = getCopy(locale)
  const common = copy.common
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  const activeProvider = useActiveEip1193Provider()
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  // Deadline tick: the button unlocks the second the wall clock passes endsAt — a
  // display-only tick, no network read (faucet countdown semantics). Only runs while the
  // button is still gated (a Fast verse already met thresholds needs no countdown).
  const [now, setNow] = useState(initialNow)
  const endsAtMs = useMemo(() => (endsAt != null ? Date.parse(endsAt) : Number.NaN), [endsAt])
  const deadlinePending = Number.isFinite(endsAtMs) && now < endsAtMs
  // Live met verdict over the rendered page chain's funds (probe > view-chain SSR row > the
  // server canonical verdict): genesis settles per chain, and the advance tx runs on that
  // same rendered chain — the label must name the stage THAT chain will enter, not another
  // chain's outcome (a governance-chain unmet row mislabeled a met spoke as "Enter Refund").
  const liveThresholdMet = useVerseThresholdMet(threshold, thresholdMet)
  // Triggerable = Fast with either threshold met (early), or the deadline passed — after the
  // deadline anyone triggers regardless of the thresholds (met→Locked, missed→Refund,
  // lifecycle.md:51-55); non-Fast waits for the deadline even when met early.
  const canTrigger = !deadlinePending || (fastGenesis && liveThresholdMet)
  useEffect(() => {
    // Adopt the browser's clock once mounted, before the gate is read again: the server value
    // may be seconds old, and a client clock running behind it must be able to flip the button
    // back to gated (the tick below only starts while gated, so it cannot correct this itself).
    setNow(Date.now())
    if (canTrigger) return
    const deadlineTimer = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, endsAtMs - Date.now()),
    )
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      clearTimeout(deadlineTimer)
      clearInterval(id)
    }
  }, [canTrigger, endsAtMs])
  // Countdown label runs only while the button is actually GATED — a Fast verse that met
  // a threshold is triggerable before the deadline and shows the action text, not a
  // countdown. The date just left the stats card, so the gated button is the only place
  // the deadline still surfaces. Urgency follows the shared <72h warning / <24h danger
  // bands; tone is data (the date is near), never glow.
  const remainingMs = canTrigger ? null : endsAtMs - now
  const urgencyTone = deadlineTone(remainingMs)
  const deadlineToneAttr = urgencyTone === 'normal' ? null : urgencyTone
  // Whenever the button is triggerable the outcome is determined (met→Locked, missed→
  // Refund), so the plain label — and the dialog title — name the stage being entered;
  // while gated the outcome is still open, so the hover title stays generic.
  const actionLabel = !canTrigger
    ? copy.verse.advanceGatedTitle
    : liveThresholdMet
      ? copy.verse.advanceToLocked
      : copy.verse.advanceToRefund
  // The click's chain reads up to the review card: the button says it is preparing meanwhile.
  const advanceBusy = resolving || confirm.preparing

  // The advance targets the chain the page rendered — the same chain the meters and the
  // verdict describe. The wallet is silently aligned to it at submission (the page chain is
  // the only chain concept; the wallet's prior location is irrelevant).
  const targetChain = executionChainId(viewChain)
  const ensureExecutionChain = useEnsureExecutionChain()

  async function startAdvance(): Promise<void> {
    if (center.source !== 'real' || !connected || resolving) {
      setResolveFailed(true)
      return
    }
    const provider = activeProvider ?? getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || eoa == null) {
      setResolveFailed(true)
      return
    }
    setResolving(true)
    setResolveFailed(false)
    try {
      // Submission-time alignment: the wallet silently moves to the page's chain first;
      // a failed alignment surfaces the wrong-network error like any other failure.
      if (!(await ensureExecutionChain(targetChain))) {
        setResolveFailed(true)
        return
      }
      const resolved = getClientChainConfig(targetChain)
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        setResolveFailed(true)
        return
      }
      const launcher = resolved.config.contracts.addresses.MemeverseLauncher as Hex | undefined
      if (launcher == null) {
        setResolveFailed(true)
        return
      }
      const { target, callData } = changeStageCall(launcher, BigInt(verseIdParam))
      // The review object is a state-machine anchor only (never rendered — §29).
      const spec: WriteSpec = {
        review: {
          chainId: targetChain,
          account: eoa,
          targetContract: launcher,
          functionName: 'changeStage',
          inputs: `verse ${verseIdParam}`,
          minOutput: '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        expectedChainId: targetChain,
        batchCallData: callData,
        direct: { to: target, data: callData },
        quoteId: `changeStage:${targetChain}:${verseIdParam}:${Date.now()}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
        writeScope: {
          kind: 'verse',
          chainId: targetChain,
          verseId: verseIdParam,
          // changeStage moves only the launcher's head reads (stage + settlement) — the
          // central refresh gates on the served stage, so the page flips in one refresh
          // round trip instead of waiting out the subgraph index. The expectation is the
          // same verdict that names the button's label (met→Locked, missed→Refund); a
          // deadline-race misprediction only costs the bounded gate, never a wrong render.
          stageOnly: liveThresholdMet ? 'locked' : 'refund',
        },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  // No site-side review rows for a stage advance: the title already names the stage the
  // wallet's chain enters, so the body repeats nothing and carries only the Network fee.
  const confirmReview: ConfirmReview = { kind: 'custom', content: null }

  return (
    <>
      {center.source === 'real' && connected ? (
        <Button
          variant="outline"
          className="advance-countdown"
          data-tone={deadlineToneAttr ?? undefined}
          {...ctaBusyProps(advanceBusy)}
          disabled={!advanceBusy && (!canTrigger || tx.running || confirm.open)}
          // Busy keeps the button clickable (it stays lit), so the click is ignored here:
          // startAdvance would read it as a re-entry and raise the failure line.
          onClick={() => {
            if (!advanceBusy) void startAdvance()
          }}
          title={actionLabel}
        >
          {advanceBusy ? (
            <CtaBusyLabel locale={locale} action={actionLabel} />
          ) : remainingMs != null ? (
            <span data-numeric>
              {copy.verse.advanceCountdown.replace('{t}', formatCountdown(remainingMs, locale))}
            </span>
          ) : (
            actionLabel
          )}
        </Button>
      ) : (
        <Button
          variant="outline"
          className="advance-countdown"
          data-tone={deadlineToneAttr ?? undefined}
          disabled={center.source !== 'real'}
          onClick={center.source === 'real' ? toggle : undefined}
          title={actionLabel}
        >
          {remainingMs != null ? (
            <span data-numeric>
              {copy.verse.advanceCountdown.replace('{t}', formatCountdown(remainingMs, locale))}
            </span>
          ) : (
            actionLabel
          )}
        </Button>
      )}
      {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={actionLabel}
        confirmLabel={actionLabel}
        // Single CTA (actions slot): a stage advance has nothing to revise — the head ✕
        // and Esc already close. The shell hands over its own Confirm lock, so this button
        // can never be looser than the default one (the network fee still calculating included).
        actions={(lock) => (
          <Button
            className="ax-ghost-cta w-full"
            disabled={lock.disabled}
            onClick={() => void confirm.execute()}
          >
            {actionLabel}
          </Button>
        )}
        review={confirmReview}
      />
      {/* Feedback pair: progress = its own button-less dialog
          (always second-to-last); confirmed yields to the generic receipt dialog, the last
          one. A stage advance has no receipt legs — the receipt carries the ✓ and hash. */}
      <TxProgressDialog
        locale={locale}
        title={actionLabel}
        state={tx.display}
        txHash={tx.context.txHash}
        txChainId={tx.context.chainId}
        errorKind={tx.context.errorKind}
        submitted={tx.context.submitted}
        open={tx.active && !successOpen}
        onDismiss={tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={copy.verse.advanceDoneTitle}
        lead={copy.verse.advanceDoneLead}
        accent={copy.verse.advanceDoneAccent}
        rows={[]}
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        receiptLogs={receipt?.logs ?? null}
        open={successOpen}
        onOpenChange={setSuccessOpen}
      />
    </>
  )
}
