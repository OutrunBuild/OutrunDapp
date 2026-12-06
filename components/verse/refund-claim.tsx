'use client'

// Refund claim-all, shared by every surface that can claim a refund (the verse page's refund
// card and the portfolio's refund zone): one write path, one set of dialogs.
//
// Claim-all write (one send, up to three legs): launcher `refund` (standard funds) + launcher
// `refundPreorder` (preorder funds) + POLend `claimRefund` (leverage interest, real uAsset +
// GenesisCredit, POLendUpgradeable.sol:531). Single leg rides the direct route; multiple legs
// ride the Kernel batch / 5792 legs (participation-claim-dialog 同机制).
//
// Post-write refresh = client probes only (the `portfolio` write scope): a refund flips
// one-shot flags that every surface re-reads for itself, so the verse-scope server refresh
// (subgraph gate + prime + router.refresh) bought nothing visible behind a ~20 s round trip.
// The shared flow also retires the claimed legs locally on the confirmed outcome: the ledger
// probe's first read can hit a public RPC backend that has not synced the write yet, and the
// row must not wait for that retry.
import { useState } from 'react'
import type { Hex } from 'viem'

import type { Locale, Participation } from '@/lib/data/site-data'
import { encodeKernelExecute } from '@/lib/web3/kernel'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import { getClientChainConfig } from '@/lib/web3/chains'
import {
  claimRefundCall,
  refundCall,
  refundPreorderCall,
  type BatchExecution,
} from '@/lib/web3/session-actions'

import { getCopy } from '../global/copy'
import { retireRefundClaim } from '../global/refund-claim-retirement'
import { formatAmount } from '../global/signal-ui'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, type WriteOutcome } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'

export type RefundLeg = { kind: Participation['kind']; amount: number }

export function refundLegLabel(kind: Participation['kind'], locale: Locale): string {
  const copy = getCopy(locale)
  if (kind === 'normal') return copy.verse.standardFunds
  if (kind === 'leverage') return copy.verse.leverageInterest
  return copy.verse.preorderKind
}

/** One refund claim flow: session alignment, the batched write and the receipt. A surface that
 *  can claim several verses mounts ONE of these and points it at the clicked row — the dialogs
 *  must outlive the row, which the shared flow retires on the confirmed outcome (the ledger
 *  re-read follows as reconciliation). */
export function useRefundClaim(locale: Locale) {
  const center = useAccountCenter()
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  const ensureExecutionChain = useEnsureExecutionChain()
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  // Click-time batch (kinds + amounts): the dialogs' content. The caller's live legs retire
  // when the claim lands, so they cannot source the receipt rows.
  const [batchLegs, setBatchLegs] = useState<RefundLeg[]>([])

  async function startClaim(input: {
    /** The chain the funds sit on — the wallet silently aligns to it before any signature */
    chainId: number
    verseId: string
    legs: RefundLeg[]
  }): Promise<WriteOutcome | undefined> {
    if (center.source !== 'real' || !center.connected || resolving) {
      setResolveFailed(true)
      return undefined
    }
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || eoa == null || input.legs.length === 0) {
      setResolveFailed(true)
      return undefined
    }
    setResolving(true)
    setResolveFailed(false)
    try {
      if (!(await ensureExecutionChain(input.chainId))) {
        setResolveFailed(true)
        return undefined
      }
      // The claim needs only what the deployment table names for this chain — the launcher,
      // POLend and the kernel — so it reads nothing. A verse session would first resolve the
      // tuple and the uAsset decimals: two static rounds for a send that uses neither.
      const resolved = getClientChainConfig(input.chainId)
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        setResolveFailed(true)
        return undefined
      }
      const contracts = resolved.config.contracts.addresses
      const launcher = contracts.MemeverseLauncher as Hex | undefined
      if (launcher == null) {
        setResolveFailed(true)
        return undefined
      }
      const bigId = BigInt(input.verseId)
      // A confirmed claim is final per leg (one-shot): retire the claimed kinds from every
      // ledger surface now, so the receipt never sits over legs the lagging probe still
      // reports. Kinds, not the whole row: a leg omitted by an unreadable flag read must stay
      // claimable if a later probe can read it.
      const settlement = {
        account: eoa,
        chainId: input.chainId,
        verseId: String(input.verseId),
        kinds: input.legs.map((leg) => leg.kind),
      }
      const confirmOptions = {
        onOutcome: (outcome: WriteOutcome) => {
          if (outcome === 'confirmed') retireRefundClaim(settlement)
        },
      }
      const batch: BatchExecution[] = []
      for (const leg of input.legs) {
        if (leg.kind === 'normal') batch.push(refundCall(launcher, bigId))
        else if (leg.kind === 'leverage')
          batch.push(claimRefundCall(contracts.POLend as Hex, { verseId: bigId, to: eoa }))
        else batch.push(refundPreorderCall(launcher, bigId))
      }
      setBatchLegs(input.legs)
      const base = {
        account: eoa,
        quoteId: `refund-claim:${input.chainId}:${input.verseId}:${Date.now()}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
        writeScope: { kind: 'portfolio' as const, chainId: input.chainId },
      }
      if (batch.length === 1) {
        return await confirm.request(
          {
            expectedChainId: input.chainId,
            batchCallData: batch[0].callData,
            direct: { to: batch[0].target, data: batch[0].callData },
            ...base,
          },
          confirmOptions,
        )
      }
      // Multi-leg claims ride the kernel batch / 5792 legs: the legs span launcher + POLend,
      // so no single direct call covers them.
      return await confirm.request(
        {
          kernel: resolved.config.kernel7702Implementation as Hex,
          expectedChainId: input.chainId,
          batchCallData: encodeKernelExecute(batch),
          calls: batch,
          ...base,
        },
        confirmOptions,
      )
    } catch {
      setResolveFailed(true)
      return undefined
    } finally {
      setResolving(false)
    }
  }

  return {
    tx,
    confirm,
    startClaim,
    resolving,
    resolveFailed,
    batchLegs,
    successOpen,
    setSuccessOpen,
    receipt,
    busy: resolving || tx.running || confirm.preparing || confirm.open,
  }
}

export type RefundClaim = ReturnType<typeof useRefundClaim>

/** The flow's three dialogs: site-side confirmation (embedded wallets — an external wallet's
 *  own screen is the review), progress, and the receipt with the click-time legs. */
export function RefundClaimDialogs({
  locale,
  claim,
  raiseAsset,
}: {
  locale: Locale
  claim: RefundClaim
  /** Unit of the legs' amounts; null leaves the unit slot empty */
  raiseAsset: string | null
}) {
  const copy = getCopy(locale)
  const desk = getCopy(locale).verseDesk
  // Both surfaces key by kind label and set the unit (the raise uAsset being paid back —
  // never the verse's memocoin) in the site's misregistration ticker: the confirmation leg
  // carries it as its own span, the receipt row through TxSuccessRow's `symbol` slot.
  const dialogLegs = claim.batchLegs.map((leg) => ({
    label: refundLegLabel(leg.kind, locale),
    amountText: formatAmount(leg.amount, locale),
  }))
  const receiptRows = dialogLegs.map((leg) => ({
    label: leg.label,
    value: leg.amountText,
    symbol: raiseAsset ?? undefined,
  }))
  return (
    <>
      <TxConfirmDialog
        locale={locale}
        confirm={claim.confirm}
        title={desk.claimDialogTitle}
        confirmLabel={copy.verse.claimAllCta}
        reviseLabel={copy.common.back}
        review={{
          kind: 'ledger',
          legs: dialogLegs.map((leg) => ({
            label: leg.label,
            amount: (
              <>
                {leg.amountText}
                {raiseAsset ? (
                  <span className="ax-ticker claim-confirm__unit">{raiseAsset}</span>
                ) : null}
              </>
            ),
          })),
        }}
      />
      <TxProgressDialog
        locale={locale}
        title={desk.claimDialogTitle}
        state={claim.tx.display}
        txHash={claim.tx.context.txHash}
        txChainId={claim.tx.context.chainId}
        errorKind={claim.tx.context.errorKind}
        submitted={claim.tx.context.submitted}
        open={claim.tx.active && !claim.successOpen}
        onDismiss={claim.tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={desk.claimDoneTitle}
        lead={desk.claimDoneLead}
        accent={desk.claimDoneAccent}
        rows={receiptRows}
        txHash={claim.receipt?.hash}
        txChainId={claim.receipt?.chainId}
        receiptLogs={claim.receipt?.logs ?? null}
        open={claim.successOpen}
        onOpenChange={claim.setSuccessOpen}
      />
    </>
  )
}
