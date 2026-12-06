'use client'
/**
 * Inline claim dialog for the participation card: opened by a claimable tile's Claim
 * button, it resolves the claim session at open (getVerseSession → call builders →
 * click-time LP-fee lane previews) and arms confirm.request — the wallet's confirm
 * screen is the review, the tx-center carries progress → success. Claims execute on the
 * CURRENT page; success bumps the caller's refresh callback so the scan re-prices.
 */
import { useEffect, useState } from 'react'
import { encodeFunctionData, type Hex } from 'viem'

import { encodeKernelExecute } from '@/lib/web3/kernel'
import { polendAbi, splitterAbi, swapRouterAbi } from '@/lib/web3/abis'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import {
  claimLpFeesCall,
  claimNormalFeesCall,
  claimNormalYTCall,
  claimPreorderCall,
  type BatchExecution,
  type PoolKey,
} from '@/lib/web3/session-actions'

import { useTxCenter, useClearOnConfirmed } from '../global/use-tx-center'
import { useTxConfirm } from '../global/tx-confirm-dialog'
import { TxConfirmDialog } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { readStaticCall } from '@/lib/web3/execution-reads'
import { getVerseSession } from '../global/write-session'
import { useAccountCenter } from '../global/use-account-center'
import { getCopy } from '../global/copy'
import type { Locale } from '@/lib/data/site-data'

export type ParticipationClaimKind =
  | 'yt'
  | 'initial-yt'
  | 'fees'
  | 'fees-all'
  | 'leveraged-yt'
  | 'preorder'
  | 'lp-fees'

export type ParticipationClaimIntent = {
  chainId: number
  verseId: string
  kind: ParticipationClaimKind
  /** Ledger nameplate (the tile label, e.g. 待领初始 YT) */
  label: string
  /** Ledger legs: the tokens this claim pays out (amount strings preformatted) */
  legs: Array<{ symbol: string; amount: string }>
  /** Merged claims: which sub-claims have a live amount (each becomes one batch leg) */
  subkinds?: Array<'initial-yt' | 'leveraged-yt' | 'normal-fees'>
}

export function ParticipationClaimDialog({
  locale,
  open,
  intent,
  onSuccess,
  onDismiss,
}: {
  locale: Locale
  open: boolean
  intent: ParticipationClaimIntent | null
  /** Fired once the claim write has been SENT (confirmed by the wallet) */
  onSuccess: () => void
  onDismiss: () => void
}) {
  const copy = getCopy(locale).portfolio.participations
  const common = getCopy(locale).common
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const center = useAccountCenter()
  const account = center.address as Hex | null
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const [armed, setArmed] = useState(false)

  useClearOnConfirmed(tx.display, () => setSuccessOpen(false))

  useEffect(() => {
    if (!open || intent == null) return
    let cancelled = false
    void (async () => {
      const provider = getActiveEip1193Provider()
      if (provider == null || account == null) {
        setResolveFailed(true)
        return
      }
      setResolving(true)
      try {
        const verseId = BigInt(intent.verseId)
        // This dialog aligns nothing of its own, so it never trusts a hand-off another entry
        // left behind: it probes for itself (the wrong-chain gate).
        const session = await getVerseSession(
          {
            provider,
            chains: [intent.chainId],
            eoa: account,
            verseId,
          },
          undefined,
          { useAlignedHandOff: false },
        )
        const base = {
          // The review's Network Fee row quotes against this account: the single-leg
          // (direct) request below carries no other account field, and without it the gas
          // hook gets eoa=null — no quote, no fee row, no failure text.
          account,
          quoteId: `claim:${intent.kind}:${session.chainId}:${intent.verseId}:${Date.now()}`,
          minOutput: '—',
          slippageBps: 0,
          deadline: Math.floor(Date.now() / 1000) + 3600,
          manifestVersion: session.manifestVersion,
          crossChain: false,
          writeScope: { kind: 'verse' as const, chainId: session.chainId, verseId: intent.verseId },
        }
        let legs: BatchExecution[] = []
        if (intent.kind === 'yt') {
          legs = []
          if (intent.subkinds?.includes('initial-yt'))
            legs.push(claimNormalYTCall(session.launcher, verseId))
          if (intent.subkinds?.includes('leveraged-yt'))
            legs.push({
              target: session.contracts.POLend as Hex,
              value: 0n,
              callData: encodeFunctionData({
                abi: polendAbi,
                functionName: 'claimLeveragedYT',
                args: [verseId, account],
              }),
            })
        } else if (intent.kind === 'initial-yt') {
          const call = claimNormalYTCall(session.launcher, verseId)
          legs = [call]
        } else if (intent.kind === 'fees') {
          const call = claimNormalFeesCall(session.launcher, verseId)
          legs = [call]
        } else if (intent.kind === 'preorder') {
          legs = [claimPreorderCall(session.launcher, verseId)]
        } else if (intent.kind === 'leveraged-yt') {
          legs = [
            {
              target: session.contracts.POLend as Hex,
              value: 0n,
              callData: encodeFunctionData({
                abi: polendAbi,
                functionName: 'claimLeveragedYT',
                args: [verseId, account],
              }),
            },
          ]
        } else if (intent.kind === 'lp-fees' || intent.kind === 'fees-all') {
          // fees-all (user ruling): genesis-share fees + own-LP maker fees in one send —
          // the normal leg rides only when the scan saw genesis-share fees; the lp lanes
          // below are click-time resolved (pool keys + pending preview), one claimFeesCore
          // leg per lane with pending fees — claim-center 同机制
          legs = []
          if (intent.kind === 'fees-all' && intent.subkinds?.includes('normal-fees'))
            legs.push(claimNormalFeesCall(session.launcher, verseId))
          // The PT address is a deployment constant: read once per chain, then reused by every
          // later open. A failed read (null) and the zero address (no PT deployed yet) each only
          // drop the PT lanes, and neither is cached — the next open reads again.
          const pt = await readStaticCall<Hex>(
            session.reader,
            session.chainId,
            {
              address: session.contracts.POLSplitter as Hex,
              abi: splitterAbi,
              functionName: 'getPT',
              args: [verseId],
            },
          ).catch(() => null)
          const pairs: Array<[Hex, Hex]> = []
          const lane = (a: string | null, b: string | null) => {
            if (a == null || b == null) return
            if (a.toLowerCase() === b.toLowerCase()) return
            pairs.push([a as Hex, b as Hex])
          }
          lane(session.verse.memecoin, session.verse.uAsset)
          lane(session.verse.pol, session.verse.uAsset)
          if (pt != null) {
            lane(pt, session.verse.uAsset)
            lane(pt, session.verse.pol)
          }
          const decoded = (await session.client.multicall({
            contracts: pairs.flatMap(([a, b]) => [
              { address: session.contracts.MemeverseSwapRouter as Hex, abi: swapRouterAbi, functionName: 'getHookPoolKey', args: [a, b] },
              { address: session.contracts.MemeverseSwapRouter as Hex, abi: swapRouterAbi, functionName: 'previewClaimableFees', args: [a, b, account] },
            ]),
            allowFailure: true,
          })) as Array<{ status: string; result?: unknown } | null>
          for (let i = 0; i < pairs.length; i++) {
            const keyRaw = decoded[i * 2]
            const previewRaw = decoded[i * 2 + 1]
            if (keyRaw?.status !== 'success' || previewRaw?.status !== 'success') continue
            const keyTuple = Array.isArray(keyRaw.result)
              ? keyRaw.result
              : Object.values(keyRaw.result as Record<string, unknown>)
            const feeTuple = Array.isArray(previewRaw.result)
              ? previewRaw.result
              : Object.values(previewRaw.result as Record<string, unknown>)
            if (BigInt(String(feeTuple[0])) > 0n || BigInt(String(feeTuple[1])) > 0n) {
              const key: PoolKey = {
                currency0: keyTuple[0] as Hex,
                currency1: keyTuple[1] as Hex,
                fee: Number(keyTuple[2]),
                tickSpacing: Number(keyTuple[3]),
                hooks: keyTuple[4] as Hex,
              }
              legs.push(claimLpFeesCall(session.hook, key, account))
            }
          }
        }
        if (cancelled) return
        if (legs.length === 0) {
          setResolveFailed(true)
          return
        }
        setResolving(false)
        setArmed(true)
        if (legs.length === 1) {
          await confirm.request({
            expectedChainId: session.chainId,
            batchCallData: legs[0].callData,
            direct: { to: legs[0].target, data: legs[0].callData },
            ...base,
          })
        } else {
          // Multi-lane LP-fee claims ride the kernel batch (hook-only legs, no Router
          // session guards — claim-center 同机制)
          await confirm.request({
            kernel: session.kernel,
            expectedChainId: session.chainId,
            batchCallData: encodeKernelExecute(legs),
            calls: legs,
            ...base,
          })
        }
        if (!cancelled) onSuccess()
      } catch {
        if (!cancelled) setResolveFailed(true)
      } finally {
        if (!cancelled) setResolving(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, intent])

  const ledgerReview = intent
    ? {
        kind: 'ledger' as const,
        nameplate: { title: intent.label },
        legs: intent.legs.map((leg) => ({ symbol: leg.symbol, amount: leg.amount })),
      }
    : { kind: 'custom' as const, content: null }

  return (
    <>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.claimDialogTitle}
        confirmLabel={copy.claimTile}
        reviseLabel={common.back}
        review={ledgerReview}
        onClose={() => {
          onDismiss()
        }}
        footer={resolveFailed ? <p role="alert">{common.degrade.errorBody}</p> : null}
      />
      <TxProgressDialog
        locale={locale}
        title={copy.claimDialogTitle}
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
        title={copy.claimDoneTitle}
        lead={copy.claimDoneLead}
        accent={copy.claimTile}
        rows={intent?.legs.map((leg) => ({ label: leg.symbol, value: leg.amount })) ?? []}
        txHash={tx.context.txHash}
        txChainId={tx.context.chainId}
        receiptLogs={receipt?.logs ?? null}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) {
            confirm.reset()
            onDismiss()
          }
        }}
      />
      {resolving && !armed ? <p role="status">{copy.claimResolving}</p> : null}
    </>
  )
}
