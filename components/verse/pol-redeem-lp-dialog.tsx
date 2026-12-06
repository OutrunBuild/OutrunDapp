'use client'

import { useEffect, useRef, useState } from 'react'

import type { Locale, PolPosition, Verse } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { ActionDialogShell, DialogCta } from '../global/action-dialogs'
import { useVerseBalances } from './trade-balances'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { readAllowances, readStaticCall, resolvePoolTokens } from '@/lib/web3/execution-reads'
import { getTokenDecimals, getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOn } from '../global/use-verse-session-prefetch'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import {
  approvalCall,
  buildSessionWrite,
  redeemMemecoinLiquidityCall,
} from '@/lib/web3/session-actions'
import { swapRouterAbi } from '@/lib/web3/abis'
import { useParams } from 'next/navigation'
import { parseVerseIdParam } from '../global/routes'
import { useVerseExecChain } from './view-exec-chain'
import { formatUnits, type Hex } from 'viem'
import { toBaseUnits } from '@/lib/web3/base-units'
import { AMOUNT_MAX_CHARS, amountToInputString, sanitizeAmount, trimFractionZeros, typedAmountPositive } from '../global/amount-input'
import { fmtTokenAmountExact } from '../global/amount-format'
import { formatAmount } from '../global/signal-ui'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { FieldError } from '@/components/ui/field'

/**
 * Redeem POL action dialog (the POL asset card's Redeem button).
 * Mechanism: burning POL returns main-pool (memecoin/uAsset)
 * LP tokens 1:1 by main-pool construction
 * (amountInLP=amountInPOL). The unwrap=false direct LP transfer path is not price
 * sensitive → the contract has no slippage/deadline parameters → no settings gear
 * (the unwrap=true split into memecoin+uAsset 6-parameter slippage entry does not belong in
 * this dialog). Gate is unlocked only (locked/unsettled states revert with NotUnlockedStage).
 * The You receive row stays: 1:1 identity, but the input POL and the output LP token are
 * different identities (unlike the Split/Merge dialog, which drops the
 * output area — this is not a restatement of the input); LP display symbol=main-pool pair
 * scope {MEME}/{uAsset} LP (repository main pool pair; consistent with the two pool dialogs'
 * lpSymbol convention — on-chain the ERC20 of every pool statically shares symbol "MLP"/name
 * "Memeverse LP", so pools can only be told apart by the pair scope);
 * opens with empty input; the CTA arms the real pipeline (disconnected=Connect Wallet
 * clickable; connected=Redeem runs prepare → Type-4 / wallet_sendCalls).
 */
export function PolRedeemLpDialog({
  locale,
  verse,
  pol,
}: {
  locale: Locale
  verse: Verse
  pol: PolPosition
}) {
  const copy = getCopy(locale).verseDesk
  const common = getCopy(locale).common
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const { execChain } = useVerseExecChain(verse.chainId)
  const ensureExecutionChain = useEnsureExecutionChain()
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click (the amount clears on landing).
  const [redeemRows, setRedeemRows] = useState<TxSuccessRow[]>([])
  const params = useParams()
  const rawVerseId = params?.verseId
  const verseId = parseVerseIdParam(rawVerseId)
  // Opening the dialog is the use that warms the write's session static half (never page
  // mount: a reader-only visit costs no read); the click then lands on a warm cache.
  const [open, setOpen] = useState(false)
  useVerseSessionPrefetchOn(open, {
    chainId: execChain,
    verseId: verseId != null ? BigInt(verseId) : null,
  })
  // Opens with empty input (amount input defaults to empty 0.00, not prefilled with balance)
  const [amount, setAmount] = useState('')
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  useClearOnConfirmed(tx.display, () => setAmount(''))

  // Wallet-provider POL balance (onchain builds); re-reads when a redeem confirms here.
  const [settleTick, setSettleTick] = useState(0)
  const prevDisplayRef = useRef<string | null>(null)
  useEffect(() => {
    if (tx.display === 'confirmed' && prevDisplayRef.current !== 'confirmed') {
      setSettleTick((tick) => tick + 1)
    }
    prevDisplayRef.current = tx.display
  }, [tx.display])
  const live = useVerseBalances({
    verseId,
    chainId: verse.chainId,
    refreshKey: settleTick,
  })
  const myPolLive = live?.pol ?? pol.myPol
  // Exact wallet read wins over the float alias whenever the probe landed (float64 can
  // round a real balance upward — a Max prefill re-parsed from it would trip the gate)
  const polExact = live?.exact.pol ?? null

  const polSymbol = `POL-${verse.symbol}`
  // Main-pool LP pair scope (repository main pool pair [verse.symbol, verse.raiseAsset]); an
  // unresolved raise asset renders the meme side alone — no "X/ LP" wreckage
  const lpSymbol = verse.raiseAsset ? `${verse.symbol}/${verse.raiseAsset} LP` : `${verse.symbol} LP`
  const clean = (raw: string) => setAmount(sanitizeAmount(raw))

  const parsed = Number(amount)
  const valid = typedAmountPositive(amount, polExact)
  // A null balance (accountless slot) never triggers the over error row — the chain enforces
  // real holdings at execution. The submit gate is separately fail-closed: both reads missing
  // on the POL leg (probe not landed/failed, no sample) leaves the amount unverifiable, and
  // the early-exit/CTA below stay closed — submitting would only revert on-chain for gas.
  const overBalance =
    polExact != null
      ? Number.isFinite(parsed) && toBaseUnits(amount, polExact.decimals) > polExact.base
      : myPolLive != null && parsed > myPolLive
  const balanceUnknown = polExact == null && myPolLive == null
  // 1:1 identity by main-pool construction (amountInLP=amountInPOL), no sample/slot branch
  const lpOut = valid ? parsed : null
  // POL burn by the launcher proxy spends the holder's allowance (MemePol.burn third-party
  // path), so the approval leg rides along when allowance is short.
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    verseId != null

  async function startRedeemReview(): Promise<void> {
    if (!executionReady || !valid || overBalance || balanceUnknown || resolving) return
    const polDisplay = formatAmount(Number(amount), locale)
    const lpDisplay = lpOut != null ? formatAmount(lpOut, locale) : '—'
    // Receipt rows for the redeem echo: `streams` enriches legs once the session resolves
    // (null on the early click call — the confirm stage paints quotes only).
    const redeemRows = (
      streams: null | {
        eoa: Hex
        polToken: Hex
        polDecimals: number
        lpToken: Hex | null
        lpDecimals: number | null
      },
    ): TxSuccessRow[] => [
      {
        label: common.txYouRedeemed,
        value: polDisplay,
        symbol: polSymbol,
        ...(streams
          ? {
              echo: {
                eoa: streams.eoa,
                token: streams.polToken,
                side: 'out' as const,
                decimals: streams.polDecimals,
              },
            }
          : {}),
      },
      {
        label: common.txReceived,
        value: lpDisplay,
        symbol: 'LP',
        ...(streams && streams.lpToken != null && streams.lpDecimals != null
          ? {
              echo: {
                eoa: streams.eoa,
                token: streams.lpToken,
                side: 'in' as const,
                decimals: streams.lpDecimals,
              },
            }
          : {}),
      },
    ]
    setRedeemRows(redeemRows(null))
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = execChain
    if (!provider || !eoa || chainId == null || verseId == null) return
    setResolving(true)
    setResolveFailed(false)
    try {
      // The session static half was warmed when this dialog opened; the alignment above hands
      // its chain to the resolve, so the session costs no probe and no read.
      // One executable chain: a provider answering another chain is refused (VerseChainError),
      // never silently read — these dialogs' figures are loaded for this chain only.
      // Submission-time alignment: the wallet silently moves to the view chain before
      // anything is read or signed.
      if (!(await ensureExecutionChain(execChain))) {
        setResolveFailed(true)
        return
      }
      const session = await getVerseSession({
        provider,
        chains: [chainId],
        eoa,
        verseId: BigInt(verseId),
      })
      const launcher = session.launcher
      // Click-path budget (performance.md · 点击链路 RPC 预算): the write needs only the POL
      // decimals (chain+token cache) and the allowance — one parallel round, nothing serial.
      const [decimals, allowances] = await Promise.all([
        getTokenDecimals(session.reader, chainId, session.verse.pol),
        readAllowances(session.reader, eoa, [{ token: session.verse.pol, spender: launcher }]),
      ])
      const router = session.contracts.MemeverseSwapRouter as Hex | undefined
      // The LP leg's echo needs the LP token contract + its decimals (deployment constants).
      // The receipt only shows once the write lands seconds later, so this lookup never holds
      // the click; a missing router/token only drops that echo, never the flow.
      void (async () => {
        const poolTokens = router
          ? await resolvePoolTokens(session.reader, session, 'main', BigInt(verseId))
          : null
        const lpToken =
          router != null && poolTokens != null
            ? await readStaticCall<Hex>(session.reader, chainId, {
                address: router,
                abi: swapRouterAbi,
                functionName: 'lpToken',
                args: [poolTokens.base, poolTokens.quote],
              })
            : null
        const lpDecimals =
          lpToken != null ? await getTokenDecimals(session.reader, chainId, lpToken) : null
        setRedeemRows(
          redeemRows({ eoa, polToken: session.verse.pol, polDecimals: decimals, lpToken, lpDecimals }),
        )
      })().catch(() => undefined)
      const amountBase = toBaseUnits(amount, decimals)
      if (amountBase === 0n) throw new Error('typed amount below one base unit')
      const allowance = allowances[0] ?? 0n
      const approval =
        allowance < amountBase
          ? approvalCall(session.verse.pol, launcher, amountBase)
          : undefined
      const action = redeemMemecoinLiquidityCall(launcher, { verseId: BigInt(verseId), amountInPOL: amountBase })
      const { calls, calldata: batch } = buildSessionWrite({ hook: session.hook, action, approval })
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: launcher,
          functionName: 'redeemMemecoinLiquidity',
          inputs: `${formatUnits(amountBase, decimals)} ${polSymbol}`,
          minOutput: `${formatUnits(amountBase, decimals)} ${lpSymbol}`,
          fee: '—',
          gasPayer: eoa,
          authorizationChange: approval
              ? `${formatUnits(amountBase, decimals)} ${polSymbol}`
              : '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel: session.kernel,
        expectedChainId: chainId,
        batchCallData: batch,
        calls,
        quoteId: `redeem-lp:${verseId}:${amountBase}`,
        minOutput: amountBase.toString(),
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: session.manifestVersion,
        crossChain: false,
        writeScope: { kind: 'verse', chainId, verseId },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [{ label: copy.redeemPol, amount: formatAmount(parsed, locale), symbol: polSymbol }],
    output: [
      {
        label: copy.youReceive,
        amount: lpOut != null ? formatAmount(lpOut, locale) : '0.00',
        symbol: lpSymbol,
      },
    ],
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
      {/* data-slot pinned back to button: same as PolMintDialog — the theme bridge matches skins on [data-slot='button'] */}
      <DialogTrigger data-slot="button" render={<Button variant="outline" size="sm" />}>
        {copy.redeemPol}
      </DialogTrigger>
      <ActionDialogShell title={copy.redeemPolDialogTitle} closeLabel={common.close}>

          <div className="swap-panel__field">
            <div className="swap-panel__field-head">
              <span>POL</span>
              <span className="swap-panel__balance">
                {copy.balance}:{' '}
                {polExact != null ? (
                  <span data-numeric>{fmtTokenAmountExact(polExact.base, polExact.decimals, locale)}</span>
                ) : myPolLive != null ? (
                  <span data-numeric>{formatAmount(myPolLive, locale)}</span>
                ) : (
                  '--'
                )}
                <button
                  type="button"
                  className="swap-panel__max"
                  disabled={polExact != null ? polExact.base === 0n : myPolLive == null || myPolLive <= 0}
                  onClick={() =>
                    clean(
                      polExact != null
                        ? trimFractionZeros(formatUnits(polExact.base, polExact.decimals))
                        : amountToInputString(myPolLive ?? 0),
                    )
                  }
                >
                  {copy.max}
                </button>
              </span>
            </div>
            <div className="swap-panel__field-row">
              <Input
                className="numeric-input"
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                maxLength={AMOUNT_MAX_CHARS}
                onChange={(event) => clean(event.target.value)}
                aria-label={`${copy.redeemPol} ${polSymbol}`}
                aria-invalid={overBalance || undefined}
              />
              <div className="swap-panel__token">
                <strong>{polSymbol}</strong>
              </div>
            </div>
          </div>

          <dl className="swap-panel__details">
            <div>
              <dt>{copy.youReceive}</dt>
              <dd data-numeric>
                {lpOut != null ? formatAmount(lpOut, locale) : '0.00'} {lpSymbol}
              </dd>
            </div>
          </dl>

          <DialogCta
            locale={locale}
            connected={connected}
            onConnect={toggle}
            onAction={() => void startRedeemReview()}
            // The blocking reason rides the CTA's text (unified swap-panel convention).
            label={overBalance ? common.insufficientBalanceCta : copy.redeemPol}
            connectLabel={copy.swapCta}
            busy={resolving || confirm.preparing}
            disabled={!valid || overBalance || balanceUnknown || !executionReady || resolving || tx.running || confirm.preparing || confirm.open}
          />
          {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.redeemPolDialogTitle}
        confirmLabel={copy.redeemPol}
        review={confirmReview}
      />
      {/* Feedback pair (2026-10-26 弹窗序列纪律): progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={copy.redeemPolDialogTitle}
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
        title={copy.redeemPolDoneTitle}
        lead={copy.redeemPolDoneLead}
        accent={copy.redeemPolDoneAccent}
        rows={redeemRows}
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        receiptLogs={receipt?.logs ?? null}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) confirm.reset()
        }}
      />
    </>
  )
}
