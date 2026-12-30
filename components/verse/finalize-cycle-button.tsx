'use client'

/**
 * DAO settlement banner's Finalize CTA: anyone may call the governance-chain
 * incentivizer's `finalizeCurrentCycle()` once the cycle end time has passed — no amount,
 * no allowance, no receiver argument. §29 direct write (End Genesis precedent): the click
 * aligns the wallet to the governance chain and stages a direct WriteSpec through the
 * shared confirmation; contract reverts (cycle not ended / already finalized) land in the
 * shared transaction progress error bucket.
 */
import { useId, useState } from 'react'
import { Info } from 'lucide-react'
import { isAddress, type Hex } from 'viem'

import type { Locale, Verse } from '@/lib/data/site-data'
import { getClientChainConfig } from '@/lib/web3/chains'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import { finalizeCurrentCycleCall } from '@/lib/web3/session-actions'

import { getCopy } from '../global/copy'
import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function FinalizeCycleButton({
  locale,
  verse,
  incentivizerAddress,
  cycleEndsAt,
}: {
  locale: Locale
  verse: Verse
  /** GovernanceCycleIncentivizer deployment on the governance chain (null = unreadable
   *  governance snapshot: the control stays disabled) */
  incentivizerAddress: string | null
  /** ISO timestamp; the non-finalizable guard is wall clock against it (the banner already
   *  only renders once the cycle ended, so this is a click-time double check) */
  cycleEndsAt: string | null
}) {
  const copy = getCopy(locale)
  const desk = copy.verseDesk
  const common = copy.common
  const noteId = useId()
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  const activeProvider = useActiveEip1193Provider()
  const ensureExecutionChain = useEnsureExecutionChain()
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)

  const incentivizer =
    incentivizerAddress != null && isAddress(incentivizerAddress)
      ? (incentivizerAddress as Hex)
      : null
  const targetChain = verse.governanceChain
  const canFinalize = cycleEndsAt != null && Date.parse(cycleEndsAt) <= Date.now()
  const finalizeBusy = resolving || confirm.preparing

  async function startFinalize(): Promise<void> {
    if (center.source !== 'real' || !connected) {
      setResolveFailed(true)
      return
    }
    if (incentivizer == null || !canFinalize) {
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
      // Submission-time alignment: the incentivizer lives on the governance chain, so the
      // wallet silently moves there before the direct call is staged.
      if (!(await ensureExecutionChain(targetChain))) {
        setResolveFailed(true)
        return
      }
      const resolved = getClientChainConfig(targetChain)
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        setResolveFailed(true)
        return
      }
      const { target, callData } = finalizeCurrentCycleCall(incentivizer)
      // The review object is a state-machine anchor only (never rendered — §29).
      const spec: WriteSpec = {
        review: {
          chainId: targetChain,
          account: eoa,
          targetContract: target,
          functionName: 'finalizeCurrentCycle',
          inputs: `verse ${verse.id}`,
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
        quoteId: `finalizeCurrentCycle:${targetChain}:${verse.id}:${Date.now()}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
        writeScope: { kind: 'verse', chainId: targetChain, verseId: verse.id },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  // No site-side review rows: the action already names itself, so the body carries only the
  // Network fee.
  const confirmReview: ConfirmReview = { kind: 'custom', content: null }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="cycle-card__settle-trigger"
        aria-describedby={noteId}
        {...ctaBusyProps(finalizeBusy)}
        disabled={
          !finalizeBusy &&
          (center.source !== 'real' ||
            tx.running ||
            confirm.open ||
            incentivizer == null ||
            !canFinalize)
        }
        onClick={() => {
          if (finalizeBusy) return
          if (center.source === 'real' && !connected) {
            toggle()
            return
          }
          void startFinalize()
        }}
      >
        {finalizeBusy ? (
          <CtaBusyLabel locale={locale} action={desk.finalize} />
        ) : center.source === 'real' && !connected ? (
          desk.swapCta
        ) : (
          desk.finalize
        )}
        <Tooltip>
          <TooltipTrigger render={<span className="create-info" aria-hidden="true" />}>
            <Info aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent className="cycle-card__settle-tip">{desk.finalizeNote}</TooltipContent>
        </Tooltip>
      </Button>
      {/* sr-only placed outside the button: inside, it would be merged into the button's
          accessible name; the explanation should be announced separately via describedby */}
      <span id={noteId} className="sr-only">
        {desk.finalizeNote}
      </span>
      {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={desk.finalize}
        confirmLabel={desk.finalize}
        // Single CTA (actions slot): finalize has nothing to revise — the head ✕ and Esc
        // already close. The shell hands over its own Confirm lock.
        actions={(lock) => (
          <Button
            className="ax-ghost-cta w-full"
            disabled={lock.disabled}
            onClick={() => void confirm.execute()}
          >
            {desk.finalize}
          </Button>
        )}
        review={confirmReview}
      />
      <TxProgressDialog
        locale={locale}
        title={desk.finalize}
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
        title={desk.finalize}
        lead={desk.finalize}
        accent=""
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
