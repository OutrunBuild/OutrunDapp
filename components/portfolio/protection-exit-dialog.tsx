'use client'

import { useEffect, useId, useState } from 'react'

import type {
  PolPosition,
  Verse,
  Locale,
} from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useAccountCenter } from '../global/use-account-center'
import { usePageChain } from '../global/page-chain-provider'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, type ConfirmReview } from '../global/tx-confirm-dialog'
import type { TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import {
  readAllowances,
  readLiquidityQuote,
  resolvePoolTokens,
} from '@/lib/web3/execution-reads'
import { protectionExitChain } from './protection-exit-key'
import { getTokenDecimals, getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOn } from '../global/use-verse-session-prefetch'
import { parseVerseIdParam } from '../global/routes'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import {
  approvalCall,
  buildSessionWrite,
  redeemMemecoinLiquidityCall,
  redeemMemecoinLiquidityUnwrapCall,
} from '@/lib/web3/session-actions'
import { useParams } from 'next/navigation'
import { formatUnits, type Hex } from 'viem'
import { toBaseUnits } from '@/lib/web3/base-units'
import { ActionDialogShell, AmountField, DetailRows, DialogCta } from '../global/action-dialogs'
import {
  slippageToNumber,
  getSlippageIssue,
  isDeadlineValid,
  deadlineSeconds,
} from '../global/slippage-input'
import { evaluateAmountBalance } from '../global/amount-input'
import { formatAmount } from '../global/signal-ui'
import { SwapSettings } from '../global/swap-settings'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field'
import { usePoolRemoveQuote } from '../verse/pool-remove-quote'
import { TxFeedbackDialogs } from './tx-feedback-dialogs'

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
 * Protection-window Exit dialog (the to-do zone protection card's Exit opens an in-page dialog,
 * not a jump to the verse page). Mechanism = the two redeemMemecoinLiquidity
 * overloads: LP mode = unwrap=false, POL swapped 1:1 into
 * main-pool LP, direct transfer (price-insensitive, the contract has no slippage param → no gear,
 * same semantics as PolRedeemLpDialog); split mode = unwrap=true, the LP is split on the spot into
 * memecoin+uAsset, the 6-param form mandates minOut×2+deadline (the 3-param unwrap throws
 * SlippageProtectionRequired directly) → the gear
 * (SwapSettings) + Min received/Max slippage rows (pool-remove-liquidity-dialog precedent).
 * Output leg order = the memecoin main leg first, same order as the amount well displays (memecoin
 * leg on top). Leg estimation:
 * uAsset = amount×uAssetPerPol; memecoin = amount×uAssetPerPol÷main pool price (derived from the
 * pool price ratio pro-rata); the ≈$ echo shares PolRedeemPtYtDialog's conversion source; missing
 * reference → the row is not rendered. CTA discipline follows the ActionDialogShell family:
 * disconnected = a clickable Connect, connected = Exit now arms the real pipeline
 * (prepare → Type-4 / wallet_sendCalls), disabled until execution conditions
 * hold; the amount defaults to empty; the insufficient-balance short
 * sentence is handled by AmountField.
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
  const assetsCopy = getCopy(locale).portfolio.assets
  const common = getCopy(locale).common
  const center = useAccountCenter()
  const { pageChainId } = usePageChain()
  const ensureExecutionChain = useEnsureExecutionChain()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click (the amount clears on landing).
  const [exitRows, setExitRows] = useState<TxSuccessRow[]>([])
  const params = useParams()
  const rawVerseId = params?.verseId
  // Numeric verse id: route segment on verse pages, verse-NNN row id on /portfolio.
  const legacy = /^verse-(\d+)$/i.exec(context.verse.id)
  // verse-NNN ids may carry leading zeros (verse-021 → 021); strip before BigInt use.
  const legacyId = legacy ? legacy[1].replace(/^0+(?=\d)/, '') : null
  const verseId = parseVerseIdParam(rawVerseId) ?? legacyId
  const { verse, pol, price, uAssetUsd } = context
  // The card carries its own chain (same verse may have cards on several chains); the page
  // chain is only a fallback for contexts built without one.
  const exitChainId = protectionExitChain(context.chainId, pageChainId)

  const [mode, setMode] = useState<'lp' | 'split'>('lp')
  const [amount, setAmount] = useState('')
  const [open, setOpen] = useState(false)
  // Opening the dialog is the use that warms the write's session static half; the card's own
  // chain keys it (the same verse may have cards on several chains).
  useVerseSessionPrefetchOn(
    open,
    exitChainId != null
      ? { chainId: exitChainId, verseId: verseId != null ? BigInt(verseId) : null }
      : null,
  )
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const [slippageText, setSlippageText] = useState('0.5')
  const [deadlineText, setDeadlineText] = useState('10')
  const [settledQuote, setSettledQuote] = useState<{
    key: string
    quote: { meme: number; uAsset: number; slippageBps: number }
  } | null>(null)
  const exitQuoteKey = `${verseId ?? ''}:${exitChainId ?? ''}:${mode}:${amount}`
  useEffect(() => {
    setSettledQuote(null)
  }, [exitQuoteKey, open])
  const receiveLabelId = useId()
  useClearOnConfirmed(tx.display, () => setAmount(''))

  const polSymbol = `POL-${verse.symbol}`
  // Main pool LP pair semantics (same as PolRedeemLpDialog: {MEME}/{uAsset} LP); an unresolved
  // raise asset renders the meme side alone — no "X/ LP" wreckage
  const lpSymbol = verse.raiseAsset ? `${verse.symbol}/${verse.raiseAsset} LP` : `${verse.symbol} LP`
  const parsed = Number(amount)
  const valid = Number.isFinite(parsed) && parsed > 0
  // Over-balance rides the CTA (unified swap-panel convention): the exit spends the
  // wallet's own POL, gated against the same balance the AmountField displays.
  const { overBalance } = evaluateAmountBalance(amount, null)
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    verseId != null
  const slippage = slippageToNumber(slippageText)
  const slippageIssue = getSlippageIssue(slippage)
  const deadlineValid = isDeadlineValid(deadlineText)
  // Split mode carries SwapSettings' slippage + deadline: an out-of-range value keeps the CTA
  // disabled (the settings layer already shows the FieldError), never a silent no-op click.
  const splitBlocked = mode === 'split' && (slippageIssue != null || !deadlineValid)

  // Split mode is a main-pool burn + unwrap: the router's current base/quote quote is the
  // same one execution will settle. LP mode is the 1:1 identity and needs no quote.
  const liveExit = usePoolRemoveQuote({
    poolId: 'main',
    verseId,
    chainId: exitChainId,
    lpAmount: amount,
    enabled:
      open &&
      mode === 'split' &&
      executionReady,
  })

  async function startExitReview(): Promise<void> {
    if (!executionReady || !valid || resolving || splitBlocked) return
    // Receipt rows for the exit echo: `streams` enriches the receive legs once the session
    // resolves (null on the early click call — the confirm stage paints quotes only).
    const exitRowsFor = (
      quote: { meme: number | null; uAsset: number | null },
      streams: null | {
        eoa: Hex
        meme: Hex
        memeDecimals: number
        uAsset: Hex
        uAssetDecimals: number
      },
    ): TxSuccessRow[] => {
      const mDisplay = quote.meme != null ? formatAmount(quote.meme, locale) : null
      const uDisplay = quote.uAsset != null ? formatAmount(quote.uAsset, locale) : null
      const drafts: Array<TxSuccessRow | null> = [
        mDisplay != null
          ? {
              label: common.txReceived,
              value: mDisplay,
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
            }
          : null,
        uDisplay != null
          ? {
              label: common.txReceived,
              value: uDisplay,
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
            }
          : null,
      ]
      return drafts.filter((row): row is TxSuccessRow => row != null)
    }
    setExitRows(exitRowsFor({ meme: mOut, uAsset: uOut }, null))
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = exitChainId
    if (!provider || !eoa || chainId == null || verseId == null) return
    // Locked and visibly busy from here: the alignment below is a chain round trip too, and a
    // second click must not start a second preparation. Every exit past this point releases it.
    setResolving(true)
    setResolveFailed(false)
    try {
      if (!(await ensureExecutionChain(chainId))) {
        setResolveFailed(true)
        return
      }
      // The session static half was warmed when this dialog opened; the alignment above hands
      // its chain to the resolve, so the session costs no probe and no read.
      // One executable chain: a provider answering another chain is refused (VerseChainError),
      // never silently read — these dialogs' figures are loaded for this chain only.
      const session = await getVerseSession({
        provider,
        chains: [chainId],
        eoa,
        verseId: BigInt(verseId),
      })
      const launcher = session.launcher
      // Click-path budget (performance.md · 点击链路 RPC 预算): the POL decimals (chain+token
      // cache) and the allowance do not depend on each other — one parallel round.
      const [decimals, allowances] = await Promise.all([
        getTokenDecimals(session.reader, chainId, session.verse.pol),
        readAllowances(session.reader, eoa, [{ token: session.verse.pol, spender: launcher }]),
      ])
      const amountBase = toBaseUnits(amount, decimals)
      if (amountBase === 0n) throw new Error('typed amount below one base unit')
      const allowance = allowances[0] ?? 0n
      const approval =
        allowance < amountBase
          ? approvalCall(session.verse.pol, launcher, amountBase)
          : undefined
      let action
      let functionName: string
      let minOutput: string
      let deadlineSecs: bigint | null = null
      let slippageBps = 0
      if (mode === 'lp') {
        action = redeemMemecoinLiquidityCall(launcher, { verseId: BigInt(verseId), amountInPOL: amountBase })
        functionName = 'redeemMemecoinLiquidity'
        minOutput = `${formatUnits(amountBase, decimals)} ${lpSymbol}`
      } else {
        // Floors come from the router's live quote of this POL/LP burn, not from the page
        // references: the pool's current composition decides the settled amounts.
        const router = session.contracts.MemeverseSwapRouter as Hex | undefined
        if (!router) throw new Error('outrun: MemeverseSwapRouter missing')
        const { base: poolBase, quote: poolQuote } = await resolvePoolTokens(
          session.reader,
          session,
          'main',
          BigInt(verseId),
        )
        const [{ amountA: quotedMeme, amountB: quotedUAsset }, uDecimals, memeDecimals] =
          await Promise.all([
            readLiquidityQuote(session.reader, router, poolBase, poolQuote, amountBase),
            getTokenDecimals(session.reader, chainId, session.verse.uAsset),
            getTokenDecimals(session.reader, chainId, session.verse.memecoin),
          ])
        // Echo streams resolvable now: the same click-time displays re-set with addresses
        // so the receipt's real Transfers replace the quotes on the success dialog.
        const clickQuote = {
          meme: Number(quotedMeme) / 10 ** memeDecimals,
          uAsset: Number(quotedUAsset) / 10 ** uDecimals,
          slippageBps: Math.round(slippage * 100),
        }
        setSettledQuote({ key: exitQuoteKey, quote: clickQuote })
        setExitRows(
          exitRowsFor(clickQuote, {
            eoa,
            meme: session.verse.memecoin,
            memeDecimals,
            uAsset: session.verse.uAsset,
            uAssetDecimals: uDecimals,
          }),
        )
        slippageBps = clickQuote.slippageBps
        const uMinBase = (quotedUAsset * BigInt(10000 - slippageBps)) / 10000n
        const mMinBase = (quotedMeme * BigInt(10000 - slippageBps)) / 10000n
        // currency0/1 order follows the sorted main-pool pair.
        const sorted =
          session.verse.memecoin.toLowerCase() < session.verse.uAsset.toLowerCase()
        deadlineSecs = deadlineSeconds(deadlineText)
        action = redeemMemecoinLiquidityUnwrapCall(launcher, {
          verseId: BigInt(verseId),
          amountInPOL: amountBase,
          amount0Min: sorted ? mMinBase : uMinBase,
          amount1Min: sorted ? uMinBase : mMinBase,
          deadline: deadlineSecs,
        })
        functionName = 'redeemMemecoinLiquidity(unwrap)'
        minOutput = `${formatUnits(mMinBase, memeDecimals)} ${verse.symbol} + ${formatUnits(uMinBase, uDecimals)} ${verse.raiseAsset ?? ''}`
      }
      const { calls, calldata: batch } = buildSessionWrite({ hook: session.hook, action, approval })
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: launcher,
          functionName,
          inputs: `${formatUnits(amountBase, decimals)} POL-${verse.symbol}`,
          minOutput,
          fee: '—',
          gasPayer: eoa,
          authorizationChange: approval
              ? `${formatUnits(amountBase, decimals)} POL-${verse.symbol}`
              : '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel: session.kernel,
        expectedChainId: chainId,
        batchCallData: batch,
        calls,
        quoteId: `exit:${verseId}:${mode}:${amountBase}`,
        minOutput,
        slippageBps,
        // Split mode expires with the calldata's on-chain deadline; LP mode has no contract
        // deadline and keeps the arbitrary 60-minute review window.
        deadline: deadlineSecs != null ? Number(deadlineSecs) : Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: session.manifestVersion,
        crossChain: false,
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  // LP mode: the 1:1 main-pool construction identity — no missing-reference slot: 1:1 is exact,
  // no placeholder state
  const lpOut = valid ? parsed : null
  // Split mode: the reference legs from the anchor rate + main-pool price; the live router
  // quote replaces them while the dialog is open (base=memecoin, quote=uAsset).
  const referenceUOut = valid ? parsed * pol.uAssetPerPol : null
  const referenceMOut =
    valid && price != null && price > 0 ? (parsed * pol.uAssetPerPol) / price : null
  const settledView =
    settledQuote != null && settledQuote.key === exitQuoteKey ? settledQuote.quote : null
  const uOut = settledView?.uAsset ?? liveExit.quote?.quote ?? referenceUOut
  const mOut = settledView?.meme ?? liveExit.quote?.base ?? referenceMOut

  const effectiveSlippageBps = settledView?.slippageBps ?? Math.round(slippage * 100)
  const effectiveSlippage = effectiveSlippageBps / 100
  const minU =
    uOut != null && (settledView != null || slippageIssue == null)
      ? uOut * (1 - effectiveSlippage / 100)
      : null
  const minM =
    mOut != null && (settledView != null || slippageIssue == null)
      ? mOut * (1 - effectiveSlippage / 100)
      : null
  const formatMinReceived = (minMValue: number | null, minUValue: number | null): string | null =>
    minMValue == null && minUValue == null
      ? null
      : [
          minMValue != null ? `${formatAmount(minMValue, locale)} ${verse.symbol}` : null,
          minUValue != null ? `${formatAmount(minUValue, locale)} ${verse.raiseAsset ?? ''}` : null,
        ]
          .filter(Boolean)
          .join(' + ')
  const minReceived = formatMinReceived(minM, minU)

  // ≈$ echo (same source as PolRedeemPtYtDialog: uAsset leg×uAssetUsd, memecoin
  // leg×price×uAssetUsd)
  const uUsd = uOut != null && uAssetUsd != null ? uOut * uAssetUsd : null
  const mUsd =
    mOut != null && price != null && uAssetUsd != null ? mOut * price * uAssetUsd : null

  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [{ label: common.txYouPaid, amount: formatAmount(parsed, locale), symbol: polSymbol }],
    output:
      mode === 'lp'
        ? [
            {
              label: common.txReceived,
              amount: lpOut != null ? formatAmount(lpOut, locale) : '0.00',
              symbol: lpSymbol,
            },
          ]
        : [
            ...(mOut != null
              ? [
                  {
                    label: common.txReceived,
                    amount: formatAmount(mOut, locale),
                    symbol: verse.symbol,
                  },
                ]
              : []),
            ...(uOut != null
              ? [
                  {
                    label: common.txReceived,
                    amount: formatAmount(uOut, locale),
                    symbol: verse.raiseAsset ?? '',
                  },
                ]
              : []),
          ],
    ...(mode === 'split' && minReceived != null
      ? {
          min: {
            label: action.exitMinReceived,
            value: minReceived,
          },
        }
      : {}),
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
          mode === 'split' ? (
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
          ) : undefined
        }
      >
        <div className="pf-dialog__chips" role="group" aria-label={action.exitTitle}>
          <button
            type="button"
            data-selected={mode === 'lp' || undefined}
            onClick={() => setMode('lp')}
          >
            {action.exitModeLp}
          </button>
          <button
            type="button"
            data-selected={mode === 'split' || undefined}
            onClick={() => setMode('split')}
          >
            {action.exitModeSplit.replace('{m}', verse.symbol).replace('{u}', verse.raiseAsset ?? '')}
          </button>
        </div>

        <AmountField
          locale={locale}
          label={polSymbol}
          balance={null}
          balanceLabel={assetsCopy.balance}
          maxLabel={assetsCopy.max}
          value={amount}
          onValue={setAmount}
          tokenSymbol={polSymbol}
          ariaLabel={`${action.exitTitle} ${polSymbol}`}
        />

        {/* Receive box: LP = single leg; split = two legs in one box (memecoin main leg first; the
            inter-row hairline comes from the ~ sibling selector — same as pool-remove-liquidity) */}
        {mode === 'lp' ? (
          <div className="swap-panel__field" role="group" aria-labelledby={receiveLabelId}>
            <div className="swap-panel__field-head">
              <span id={receiveLabelId}>{action.exitReceive}</span>
            </div>
            <div className="swap-panel__field-row">
              <output
                className="swap-panel__output numeric-input"
                data-numeric
                aria-label={`${action.exitReceive} ${lpSymbol}`}
              >
                {lpOut != null ? formatAmount(lpOut, locale) : '0.00'}
              </output>
              <div className="swap-panel__token">
                <strong>{lpSymbol}</strong>
              </div>
            </div>
          </div>
        ) : (
          <div className="swap-panel__field" role="group" aria-labelledby={receiveLabelId}>
            <div className="swap-panel__field-head">
              <span id={receiveLabelId}>{action.exitReceive}</span>
            </div>
            <div className="swap-panel__field-row">
              <output
                className="swap-panel__output numeric-input"
                data-numeric
                aria-label={`${action.exitReceive} ${verse.symbol}`}
              >
                {mOut != null ? formatAmount(mOut, locale) : '0.00'}
              </output>
              <div className="swap-panel__token">
                <strong>{verse.symbol}</strong>
              </div>
            </div>
            {mUsd != null ? (
              <span className="swap-panel__field-usd">≈ ${formatAmount(mUsd, locale)}</span>
            ) : null}
            <div className="swap-panel__field-row">
              <output
                className="swap-panel__output numeric-input"
                data-numeric
                aria-label={`${action.exitReceive} ${verse.raiseAsset ?? ''}`}
              >
                {uOut != null ? formatAmount(uOut, locale) : '0.00'}
              </output>
              <div className="swap-panel__token">
                <strong>{verse.raiseAsset}</strong>
              </div>
            </div>
            {uUsd != null ? (
              <span className="swap-panel__field-usd">≈ ${formatAmount(uUsd, locale)}</span>
            ) : null}
          </div>
        )}

        {/* minOut×2+deadline is contract-enforced (SlippageProtectionRequired) → detail rows in
            split mode (same as pool-remove-liquidity: Min received legs joined with ' + ',
            Max slippage) */}
        {mode === 'split' && valid ? (
          <DetailRows
            rows={[
              [
                action.exitMinReceived,
                <span key="min" data-numeric>
                  {minReceived ?? '--'}
                </span>,
              ],
              [
                action.exitMaxSlippage,
                <span key="slip" data-numeric>
                  {slippageIssue == null ? `${slippage}%` : '--'}
                </span>,
              ],
            ]}
          />
        ) : null}

        <DialogCta
          locale={locale}
          connected={connected}
          onConnect={toggle}
          onAction={() => void startExitReview()}
          label={overBalance ? common.insufficientBalanceCta : action.exitCta}
          busy={resolving || confirm.preparing}
          disabled={!valid || overBalance || !executionReady || resolving || tx.running || confirm.preparing || confirm.open || splitBlocked}
        />
        {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      </ActionDialogShell>
      </Dialog>
      <TxFeedbackDialogs
        locale={locale}
        confirm={confirm}
        title={action.exitTitle}
        confirmLabel={action.exitCta}
        review={confirmReview}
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
