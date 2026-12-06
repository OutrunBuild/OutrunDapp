'use client'

import { useEffect, useId, useRef, useState } from 'react'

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
import {
  readAllowances,
  readStaticCall,
  type ContractReader,
} from '@/lib/web3/execution-reads'
import { getTokenDecimals, getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOn } from '../global/use-verse-session-prefetch'
import { splitterAbi } from '@/lib/web3/abis'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import {
  approvalCall,
  buildSessionWrite,
  redeemPtCall,
  redeemYtCall,
} from '@/lib/web3/session-actions'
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
 * Redeem PT/YT action dialog (in the unlocked state the PT/YT card's action bar shows the
 * two Redeem buttons; each triggers this dialog).
 * Mechanism: redeemPT=burn PT and redeem uAsset at the fixed ratio registered once at genesis
 * lock (ratio=mainPoolUAssetUsed/mainPoolPOLRawAmount,
 * i.e. the sample uAssetPerPol scope, not 1:1); redeemYT=burn YT to claim the settlement's
 * remaining pool pro rata
 * (uAsset+memecoin, two tokens; per-unit rate=pool×share/circulating YT).
 * Gate is unlocked only (unlockFromLocked settles automatically;
 * the locked state does not render the redeem buttons, the bar keeps Flash Swap/Split/Merge).
 * The contract has no
 * slippage/deadline → no settings gear;
 * output is not a 1:1 identity (unlike the Split/Merge dialog, whose output is a 1:1 identity
 * and needs no output area) → dual boxes:
 * input box (label=burnLabel) + separate Receive box (same dual-box language as swap: read-only
 * `output` + token chip) — PT=single box (uAsset chip), YT=dual boxes (memecoin main leg box +
 * uAsset box, same order as the well readout); no separate You receive detail row (would
 * duplicate info); rate missing sample → Receive box degrades to placeholder 0.00.
 * CTA discipline same as Split/Merge: the CTA arms the real pipeline (disconnected=Connect
 * Wallet clickable; connected=Redeem PT / Redeem YT runs prepare → Type-4 /
 * wallet_sendCalls).
 * Max disabled at zero (same as the Split/Merge dialog): when the burn
 * token balance is ≤0 Max is disabled — amountToInputString(0) filling an empty string reads
 * as a dead button.
 */
export function PolRedeemPtYtDialog({
  locale,
  verse,
  pol,
  mode,
  price,
  uAssetUsd,
}: {
  locale: Locale
  verse: Verse
  pol: PolPosition
  mode: 'pt' | 'yt'
  /** Main-pool price (trade.tokenStats.price): for converting the YT memecoin leg to USD; null=USD row not rendered */
  price: number | null
  /** uAsset USD price (assets usdPrice): for each leg's USD row; null=USD row not rendered */
  uAssetUsd: number | null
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
  const [open, setOpen] = useState(false)
  // Opening the dialog is the use that warms the write's session static half (never page
  // mount: a reader-only visit costs no read); the click then lands on a warm cache.
  useVerseSessionPrefetchOn(open, {
    chainId: execChain,
    verseId: verseId != null ? BigInt(verseId) : null,
  })
  // Opens with empty input (amount input defaults to empty 0.00, not prefilled with balance);
  // recalculates as usual after clearing/changing the number
  const [amount, setAmount] = useState('')
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const receiveLabelId = useId()
  useClearOnConfirmed(tx.display, () => setAmount(''))

  // Wallet-provider PT/YT balances (onchain builds); re-reads when a redeem confirms here.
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

  const ptSymbol = `PT-${verse.symbol}`
  const ytSymbol = `YT-${verse.symbol}`
  const clean = (raw: string) => setAmount(sanitizeAmount(raw))

  const parsed = Number(amount)
  const balance = mode === 'pt' ? (live?.pt ?? pol.myPt) : (live?.yt ?? pol.myYt)
  // Exact wallet read wins over the float alias whenever the probe landed (float64 can
  // round a real balance upward — a Max prefill re-parsed from it would trip the gate);
  // absent PT/YT legs read as the zero exact balance (same fail-closed as the float 0)
  const exactBalance =
    mode === 'pt' ? (live?.exact.pt ?? null) : (live?.exact.yt ?? null)
  const valid = typedAmountPositive(amount, exactBalance)
  const ptOut = valid ? parsed * pol.uAssetPerPol : null
  const ytUAssetOut = valid && pol.ytRedeemUAssetPerUnit != null ? parsed * pol.ytRedeemUAssetPerUnit : null
  const ytMemeOut = valid && pol.ytRedeemMemecoinPerUnit != null ? parsed * pol.ytRedeemMemecoinPerUnit : null
  // USD echo: an ≈$ row under each Receive box, converted
  // from the same source as the card well readout —
  // uAsset leg×uAssetUsd, memecoin leg×main-pool price×uAssetUsd; missing sample → not rendered
  const ptUsd = ptOut != null && uAssetUsd != null ? ptOut * uAssetUsd : null
  const ytUAssetUsd = ytUAssetOut != null && uAssetUsd != null ? ytUAssetOut * uAssetUsd : null
  const ytMemeUsd =
    ytMemeOut != null && price != null && uAssetUsd != null ? ytMemeOut * price * uAssetUsd : null

  const tokenSymbol = mode === 'pt' ? ptSymbol : ytSymbol
  // A null balance (accountless slot) never triggers the over error row — the chain enforces
  // real holdings at execution. The submit gate is separately fail-closed: both reads missing
  // on the mode leg (probe not landed/failed, no sample) leaves the amount unverifiable, and
  // the early-exit/CTA below stay closed — submitting would only revert on-chain for gas.
  const overBalance =
    exactBalance != null
      ? Number.isFinite(parsed) && toBaseUnits(amount, exactBalance.decimals) > exactBalance.base
      : balance != null && parsed > balance
  const balanceUnknown = exactBalance == null && balance == null
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    verseId != null

  async function startRedeemReview(): Promise<void> {
    if (!executionReady || !valid || overBalance || balanceUnknown || resolving) return
    const redeemedDisplay = formatAmount(parsed, locale)
    const redeemedSymbol = mode === 'pt' ? ptSymbol : ytSymbol
    const uAssetDisplay =
      mode === 'pt'
        ? ptOut != null
          ? `≈ ${formatAmount(ptOut, locale)}`
          : null
        : ytUAssetOut != null
          ? `≈ ${formatAmount(ytUAssetOut, locale)}`
          : null
    const memeDisplay = mode === 'yt' && ytMemeOut != null ? `≈ ${formatAmount(ytMemeOut, locale)}` : null
    // Receipt rows for the redeem echo: `streams` enriches legs once the session resolves
    // (null on the early click call — the confirm stage paints quotes only).
    const redeemRows = (
      streams: null | {
        eoa: Hex
        burnToken: Hex
        burnDecimals: number
        uAsset: Hex
        uAssetDecimals: number
        meme: Hex
        memeDecimals: number
      },
    ): TxSuccessRow[] => [
      {
        label: common.txYouRedeemed,
        value: redeemedDisplay,
        symbol: redeemedSymbol,
        ...(streams
          ? {
              echo: {
                eoa: streams.eoa,
                token: streams.burnToken,
                side: 'out' as const,
                decimals: streams.burnDecimals,
              },
            }
          : {}),
      },
      ...(uAssetDisplay != null
        ? [
            {
              label: common.txReceived,
              value: uAssetDisplay,
              symbol: verse.raiseAsset ?? undefined,
              ...(streams
                ? {
                    echo: {
                      eoa: streams.eoa,
                      token: streams.uAsset,
                      side: 'in' as const,
                      decimals: streams.uAssetDecimals,
                    },
                  }
                : {}),
            },
          ]
        : []),
      ...(memeDisplay != null
        ? [
            {
              label: common.txReceived,
              value: memeDisplay,
              symbol: verse.symbol,
              ...(streams
                ? {
                    echo: {
                      eoa: streams.eoa,
                      token: streams.meme,
                      side: 'in' as const,
                      decimals: streams.memeDecimals,
                    },
                  }
                : {}),
            },
          ]
        : []),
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
      const splitter = session.contracts.POLSplitter as Hex | undefined
      if (!splitter) throw new Error('outrun: POLSplitter missing')
      const reader: ContractReader = session.reader
      // PT/YT deploy once per verse: deployment constants, read once per chain.
      const burnToken = await readStaticCall<Hex>(reader, chainId, {
        address: splitter,
        abi: splitterAbi,
        functionName: mode === 'pt' ? 'getPT' : 'getYT',
        args: [BigInt(verseId)],
      })
      // Click-path budget (performance.md · 点击链路 RPC 预算): the burn token's decimals, the
      // receipt's other decimals and the allowance do not depend on each other — one round.
      const [decimals, allowances, echoDecimals] = await Promise.all([
        getTokenDecimals(reader, chainId, burnToken),
        readAllowances(reader, eoa, [{ token: burnToken, spender: splitter }]),
        Promise.all([
          getTokenDecimals(reader, chainId, session.verse.uAsset),
          getTokenDecimals(reader, chainId, session.verse.memecoin),
        ]),
      ])
      // Echo streams are now resolvable: the same click-time displays re-set with addresses
      // so the receipt's real Transfers replace the quotes on the success dialog.
      setRedeemRows(
        redeemRows({
          eoa,
          burnToken,
          burnDecimals: decimals,
          uAsset: session.verse.uAsset,
          uAssetDecimals: echoDecimals[0] ?? decimals,
          meme: session.verse.memecoin,
          memeDecimals: echoDecimals[1] ?? decimals,
        }),
      )
      const amountBase = toBaseUnits(amount, decimals)
      if (amountBase === 0n) throw new Error('typed amount below one base unit')
      const allowance = allowances[0] ?? 0n
      const approval =
        allowance < amountBase
          ? approvalCall(burnToken, splitter, amountBase)
          : undefined
      const action =
        mode === 'pt'
          ? redeemPtCall(splitter, { verseId: BigInt(verseId), ptAmount: amountBase, to: eoa })
          : redeemYtCall(splitter, { verseId: BigInt(verseId), ytAmount: amountBase, to: eoa })
      const { calls, calldata: batch } = buildSessionWrite({ hook: session.hook, action, approval })
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: splitter,
          functionName: mode === 'pt' ? 'redeemPT' : 'redeemYT',
          inputs: `${formatUnits(amountBase, decimals)} ${tokenSymbol}`,
          minOutput: mode === 'pt' && ptOut != null ? `${ptOut} ${verse.raiseAsset ?? ''}` : '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange: approval
              ? `${formatUnits(amountBase, decimals)} ${tokenSymbol}`
              : '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel: session.kernel,
        expectedChainId: chainId,
        batchCallData: batch,
        calls,
        quoteId: `redeem-${mode}:${verseId}:${amountBase}`,
        minOutput: mode === 'pt' && ptOut != null ? String(ptOut) : '—',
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
    input: [{ label: copy.burnLabel, amount: formatAmount(parsed, locale), symbol: tokenSymbol }],
    output:
      mode === 'pt'
        ? [
            {
              label: copy.receiveLabel,
              amount: ptOut != null ? formatAmount(ptOut, locale) : '0.00',
              symbol: verse.raiseAsset ?? '',
            },
          ]
        : [
            ...(ytMemeOut != null
              ? [
                  {
                    label: copy.receiveLabel,
                    amount: formatAmount(ytMemeOut, locale),
                    symbol: verse.symbol,
                  },
                ]
              : []),
            ...(ytUAssetOut != null
              ? [
                  {
                    label: copy.receiveLabel,
                    amount: formatAmount(ytUAssetOut, locale),
                    symbol: verse.raiseAsset ?? '',
                  },
                ]
              : []),
          ],
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
      {/* data-slot pinned back to button: same as PolMintDialog — the theme bridge matches skins on [data-slot='button'] */}
      <DialogTrigger data-slot="button" render={<Button variant="outline" size="sm" />}>
        {mode === 'pt' ? copy.redeemPt : copy.redeemYt}
      </DialogTrigger>
      <ActionDialogShell
        title={mode === 'pt' ? copy.redeemPt : copy.redeemYt}
        closeLabel={common.close}
      >

          <div className="swap-panel__field">
            <div className="swap-panel__field-head">
              <span>{copy.burnLabel}</span>
              <span className="swap-panel__balance">
                {copy.balance}:{' '}
                {exactBalance != null ? (
                  <span data-numeric>{fmtTokenAmountExact(exactBalance.base, exactBalance.decimals, locale)}</span>
                ) : balance != null ? (
                  <span data-numeric>{formatAmount(balance, locale)}</span>
                ) : (
                  '--'
                )}
                <button
                  type="button"
                  className="swap-panel__max"
                  disabled={
                    exactBalance != null
                      ? exactBalance.base === 0n
                      : balance == null || balance <= 0
                  }
                  onClick={() =>
                    clean(
                      exactBalance != null
                        ? trimFractionZeros(formatUnits(exactBalance.base, exactBalance.decimals))
                        : amountToInputString(balance ?? 0),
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
                aria-label={`${mode === 'pt' ? copy.redeemPt : copy.redeemYt} ${tokenSymbol}`}
                aria-invalid={overBalance || undefined}
              />
              <div className="swap-panel__token">
                <strong>{tokenSymbol}</strong>
              </div>
            </div>
          </div>

          {/* Receive box (same style as the input box,
              read-only output + token chip):
              PT=single leg; YT=both legs merged into one box (memecoin main leg first, same
              order as the well readout, hairline between rows) —
              a single Receive label covers both legs, no duplicate label and no empty label row */}
          {mode === 'pt' ? (
            <div className="swap-panel__field" role="group" aria-labelledby={receiveLabelId}>
              <div className="swap-panel__field-head">
                <span id={receiveLabelId}>{copy.receiveLabel}</span>
              </div>
              <div className="swap-panel__field-row">
                <output
                  className="swap-panel__output numeric-input"
                  data-numeric
                  aria-label={`${copy.receiveLabel} ${verse.raiseAsset ?? ''}`}
                >
                  {ptOut != null ? formatAmount(ptOut, locale) : '0.00'}
                </output>
                <div className="swap-panel__token">
                  <strong>{verse.raiseAsset}</strong>
                </div>
              </div>
              {ptUsd != null ? (
                <span className="swap-panel__field-usd">≈ ${formatAmount(ptUsd, locale)}</span>
              ) : null}
            </div>
          ) : (
            <div className="swap-panel__field" role="group" aria-labelledby={receiveLabelId}>
              <div className="swap-panel__field-head">
                <span id={receiveLabelId}>{copy.receiveLabel}</span>
              </div>
              <div className="swap-panel__field-row">
                <output
                  className="swap-panel__output numeric-input"
                  data-numeric
                  aria-label={`${copy.receiveLabel} ${verse.symbol}`}
                >
                  {ytMemeOut != null ? formatAmount(ytMemeOut, locale) : '0.00'}
                </output>
                <div className="swap-panel__token">
                  <strong>{verse.symbol}</strong>
                </div>
              </div>
              {ytMemeUsd != null ? (
                <span className="swap-panel__field-usd">≈ ${ytMemeUsd}</span>
              ) : null}
              <div className="swap-panel__field-row">
                <output
                  className="swap-panel__output numeric-input"
                  data-numeric
                  aria-label={`${copy.receiveLabel} ${verse.raiseAsset ?? ''}`}
                >
                  {ytUAssetOut != null ? formatAmount(ytUAssetOut, locale) : '0.00'}
                </output>
                <div className="swap-panel__token">
                  <strong>{verse.raiseAsset}</strong>
                </div>
              </div>
              {ytUAssetUsd != null ? (
                <span className="swap-panel__field-usd">≈ ${formatAmount(ytUAssetUsd, locale)}</span>
              ) : null}
            </div>
          )}

          <DialogCta
            locale={locale}
            connected={connected}
            onConnect={toggle}
            onAction={() => void startRedeemReview()}
            // The blocking reason rides the CTA's text (unified swap-panel convention).
            label={overBalance
              ? common.insufficientBalanceCta
              : mode === 'pt'
                ? copy.redeemPt
                : copy.redeemYt}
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
        title={mode === 'pt' ? copy.redeemPt : copy.redeemYt}
        confirmLabel={mode === 'pt' ? copy.redeemPt : copy.redeemYt}
        review={confirmReview}
      />
      {/* Feedback pair (2026-10-26 弹窗序列纪律): progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={mode === 'pt' ? copy.redeemPt : copy.redeemYt}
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
        title={copy.redeemPtYtDoneTitle}
        lead={copy.redeemPtYtDoneLead}
        accent={copy.redeemPtYtDoneAccent}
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
