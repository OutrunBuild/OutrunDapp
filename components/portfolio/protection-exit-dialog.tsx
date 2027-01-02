'use client'

import { useEffect, useState } from 'react'

import type { PolPosition, Verse, Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useAccountCenter } from '../global/use-account-center'
import { usePageChain } from '../global/page-chain-provider'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, type ConfirmReview } from '../global/tx-confirm-dialog'
import type { TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { protectionExitChain } from './protection-exit-key'
import { getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOn } from '../global/use-verse-session-prefetch'
import { parseVerseIdParam } from '../global/routes'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import { buildSessionWrite } from '@/lib/web3/session-actions'
import { useParams } from 'next/navigation'
import { formatUnits, type Hex } from 'viem'
import { ActionDialogShell, DetailRows, DialogCta } from '../global/action-dialogs'
import {
  slippageToNumber,
  getSlippageIssue,
  slippageErrorCopyKey,
  isDeadlineValid,
  deadlineSeconds,
} from '../global/slippage-input'
import { formatAmount } from '../global/signal-ui'
import { SwapSettings } from '../global/swap-settings'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field'
import { TxFeedbackDialogs } from './tx-feedback-dialogs'
import {
  buildProtectionExitPlan,
  prefetchProtectionExitStatics,
} from './protection-exit-plan'

/** Protection-window card Exit context (portfolio-page prefetches per protection row; missing
 *  row = the card falls back to jumping to the verse page) */
export type ProtectionExitContext = {
  verse: Verse
  pol: PolPosition
  /** The chain this protection card lives on (the portfolio is all-chain): the exit quote and
   *  execution target it; absent = the page chain. */
  chainId?: number | null
  /** Main pool price (uAsset per memecoin, last candles close semantics); null = the memecoin
   *  leg renders as 0.00 */
  price: number | null
  /** uAsset USD price (assets usdPrice); null = the USD echo row is not rendered */
  uAssetUsd: number | null
}

/**
 * Protection-window Exit dialog: one atomic transaction completes the full unwind.
 *
 * MemeverseExitHelper (stateless periphery) pulls the caller's auxiliary-pool LP shares, PT and
 * POL, removes the three auxiliary pools, redeems PT and POL, and forwards the resulting uAsset
 * and memecoin only after the caller's end-to-end minimums hold. The launcher-keyed claim legs
 * (claimNormalYT / claimNormalFees / redeemAuxiliaryLiquidity) and redeemYT still run from the
 * user's own account in the same batch before the helper call.
 */
export function ProtectionExitDialog({
  locale,
  context,
  triggerLabel,
}: {
  locale: Locale
  context: ProtectionExitContext
  triggerLabel: string
}) {
  const action = getCopy(locale).portfolio.action
  const common = getCopy(locale).common
  const verseDesk = getCopy(locale).verseDesk
  const center = useAccountCenter()
  const { pageChainId } = usePageChain()
  const ensureExecutionChain = useEnsureExecutionChain()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click.
  const [exitRows, setExitRows] = useState<TxSuccessRow[]>([])
  const [review, setReview] = useState<ConfirmReview>({
    kind: 'ledger',
    nameplate: { title: action.exitTitle },
    legs: [],
  })
  const params = useParams()
  const rawVerseId = params?.verseId
  // Numeric verse id: route segment on verse pages, verse-NNN row id on /portfolio.
  const legacy = /^verse-(\d+)$/i.exec(context.verse.id)
  // verse-NNN ids may carry leading zeros (verse-021 → 021); strip before BigInt use.
  const legacyId = legacy ? legacy[1].replace(/^0+(?=\d)/, '') : null
  const verseId = parseVerseIdParam(rawVerseId) ?? legacyId
  const { verse } = context
  // The card carries its own chain (same verse may have cards on several chains); the page
  // chain is only a fallback for contexts built without one.
  const exitChainId = protectionExitChain(context.chainId, pageChainId)

  const [open, setOpen] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState<'empty' | 'failed' | null>(null)
  const [slippageText, setSlippageText] = useState('0.5')
  const [deadlineText, setDeadlineText] = useState('10')
  // Opening the dialog is the use that warms the write's session static half; the card's own
  // chain keys it (the same verse may have cards on several chains).
  useVerseSessionPrefetchOn(
    open,
    exitChainId != null
      ? { chainId: exitChainId, verseId: verseId != null ? BigInt(verseId) : null }
      : null,
  )
  useEffect(() => {
    setResolveError(null)
  }, [open])
  // Warm the deployment-constant exit addresses (PT/YT + three LP tokens) and memecoin
  // decimals while the dialog is open, keeping them off the click path.
  useEffect(() => {
    if (!open || center.address == null || exitChainId == null || verseId == null) return
    const provider = getActiveEip1193Provider()
    if (!provider) return
    let cancelled = false
    const id = BigInt(verseId)
    void getVerseSession({ provider, chains: [exitChainId], eoa: center.address as Hex, verseId: id })
      .then((session) => {
        if (!cancelled) return prefetchProtectionExitStatics(session, id)
        return undefined
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, center.address, exitChainId, verseId])

  const executionReady =
    center.source === 'real' && connected && center.address != null && verseId != null
  const slippage = slippageToNumber(slippageText)
  const slippageIssue = getSlippageIssue(slippage)
  const deadlineValid = isDeadlineValid(deadlineText)
  const settingsBlocked = slippageIssue != null || !deadlineValid
  const settingsError =
    slippageIssue != null
      ? verseDesk[slippageErrorCopyKey(slippageIssue)]
      : !deadlineValid
        ? verseDesk.deadlineWholeMinutes
        : null

  const fmt = (value: bigint, decimals: number): string =>
    formatAmount(Number(formatUnits(value, decimals)), locale)

  async function startExitReview(): Promise<void> {
    if (!executionReady || resolving || settingsBlocked) return
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = exitChainId
    if (!provider || !eoa || chainId == null || verseId == null) return
    setResolving(true)
    setResolveError(null)
    try {
      if (!(await ensureExecutionChain(chainId))) {
        setResolveError('failed')
        return
      }
      const session = await getVerseSession({
        provider,
        chains: [chainId],
        eoa,
        verseId: BigInt(verseId),
      })
      const slippageBps = Math.round(slippage * 100)
      const deadline = deadlineSeconds(deadlineText)
      const plan = await buildProtectionExitPlan({
        session,
        verseId: BigInt(verseId),
        eoa,
        slippageBps,
        deadline,
      })
      if (plan == null) {
        setResolveError('empty')
        return
      }
      const { calls, calldata: batch } = buildSessionWrite({
        hook: session.hook,
        approvals: plan.approvals,
        preActions: plan.preActions,
        action: plan.action,
      })

      const uAssetSymbol = verse.raiseAsset ?? ''
      const uAssetOutText = fmt(plan.expected.uAssetOut, plan.decimals.uAsset)
      const memecoinOutText = fmt(plan.expected.memecoinOut, plan.decimals.memecoin)
      const minText = [
        plan.minUAssetOut > 0n ? `${fmt(plan.minUAssetOut, plan.decimals.uAsset)} ${uAssetSymbol}` : null,
        plan.minMemecoinOut > 0n
          ? `${fmt(plan.minMemecoinOut, plan.decimals.memecoin)} ${verse.symbol}`
          : null,
      ]
        .filter((part): part is string => part != null)
        .join(' + ')

      const rows: Array<TxSuccessRow | null> = [
        plan.expected.uAssetOut > 0n
          ? {
              label: common.txReceived,
              value: uAssetOutText,
              symbol: uAssetSymbol,
              echo: {
                eoa,
                token: plan.tokens.uAsset,
                side: 'in' as const,
                decimals: plan.decimals.uAsset,
              },
            }
          : null,
        plan.expected.memecoinOut > 0n
          ? {
              label: common.txReceived,
              value: memecoinOutText,
              symbol: verse.symbol,
              echo: {
                eoa,
                token: plan.tokens.memecoin,
                side: 'in' as const,
                decimals: plan.decimals.memecoin,
              },
            }
          : null,
      ]
      const successRows = rows.filter((row): row is TxSuccessRow => row != null)
      setExitRows(successRows)
      setReview({
        kind: 'ledger',
        nameplate: { title: action.exitTitle },
        legs: [
          ...(plan.expected.uAssetOut > 0n
            ? [{ symbol: uAssetSymbol, amount: uAssetOutText }]
            : []),
          ...(plan.expected.memecoinOut > 0n
            ? [{ symbol: verse.symbol, amount: memecoinOutText }]
            : []),
        ],
        ...(minText
          ? { rows: [{ label: action.exitMinReceived, value: <span data-numeric>{minText}</span> }] }
          : {}),
      })

      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: plan.action.target,
          functionName: plan.actionName,
          inputs: plan.actionName === 'exitProtection' ? `POL-${verse.symbol}` : verse.symbol,
          minOutput: minText || '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        account: eoa,
        kernel: session.kernel,
        expectedChainId: chainId,
        batchCallData: batch,
        calls,
        quoteId: `exit:${verseId}:${Date.now()}`,
        minOutput: minText || '—',
        slippageBps,
        deadline: Number(deadline),
        manifestVersion: session.manifestVersion,
        crossChain: false,
        writeScope: { kind: 'portfolio', chainId },
      }
      await confirm.request(spec)
    } catch {
      setResolveError('failed')
    } finally {
      setResolving(false)
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* data-slot pinned back to button: the theme bridge matches the skin by
            [data-slot='button']; the card-bottom CTA uses the same style */}
        <DialogTrigger data-slot="button" render={<Button variant="outline" />}>
          {triggerLabel}
        </DialogTrigger>
        <ActionDialogShell
          title={action.exitTitle}
          closeLabel={common.close}
          toolbar={
            <SwapSettings
              locale={locale}
              settingsLabel={action.exitSettingsTitle}
              slippageTip={action.exitSlippageTip}
              slippageValue={slippageText}
              onSlippageValue={setSlippageText}
              deadline={{
                tip: action.exitDeadlineTip,
                value: deadlineText,
                onValue: setDeadlineText,
              }}
            />
          }
        >
          <p className="text-sm text-muted-foreground">{action.exitBody}</p>
          <p className="text-sm text-muted-foreground">{action.exitWarning}</p>
          <DetailRows
            rows={[
              [
                action.exitMaxSlippage,
                <span key="slip" data-numeric>
                  {slippageIssue == null ? `${slippage}%` : '--'}
                </span>,
              ],
            ]}
          />
          <DialogCta
            locale={locale}
            connected={connected}
            onConnect={toggle}
            onAction={() => void startExitReview()}
            label={action.exitCta}
            busy={resolving || confirm.preparing}
            disabled={
              !executionReady ||
              resolving ||
              tx.running ||
              confirm.preparing ||
              confirm.open ||
              settingsBlocked
            }
          />
          {settingsError != null ? (
            <FieldError>{settingsError}</FieldError>
          ) : resolveError === 'empty' ? (
            <FieldError>{action.exitNothingToExit}</FieldError>
          ) : resolveError === 'failed' ? (
            <FieldError>{action.exitPrepareFailed}</FieldError>
          ) : null}
        </ActionDialogShell>
      </Dialog>
      <TxFeedbackDialogs
        locale={locale}
        confirm={confirm}
        title={action.exitTitle}
        confirmLabel={action.exitCta}
        reviseLabel={common.back}
        review={review}
        tx={tx}
        successOpen={successOpen}
        setSuccessOpen={setSuccessOpen}
        receipt={receipt}
        successTitle={action.exitDoneTitle}
        successLead={action.exitDoneLead}
        successAccent={action.exitDoneAccent}
        rows={exitRows}
        onSuccessClose={() => confirm.reset()}
      />
    </>
  )
}
