'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { ArrowDown, ArrowLeftRight } from 'lucide-react'

import type { Locale, PolPosition, VerseTrade } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useVerseBalances } from './trade-balances'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { ActionDialogShell, DialogCta } from '../global/action-dialogs'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import {
  readAllowances,
  readLiquidityQuote,
  readStaticCall,
  resolvePoolTokens,
} from '@/lib/web3/execution-reads'
import { getTokenDecimals, getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOn } from '../global/use-verse-session-prefetch'
import { specMatches, useWritePrewarm, type PrewarmBuildCaller } from '../global/write-prewarm'
import { swapRouterAbi } from '@/lib/web3/abis'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import {
  approvalCall,
  buildSessionWrite,
  removeLiquidityCall,
} from '@/lib/web3/session-actions'
import { useParams } from 'next/navigation'
import { formatUnits, type Hex } from 'viem'
import { toBaseUnits } from '@/lib/web3/base-units'
import { buildRemoveLiquidityLegs } from '@/lib/web3/pool-quote'
import { SwapSettings } from '../global/swap-settings'
import { formatAmount } from '../global/signal-ui'
import { AMOUNT_MAX_CHARS, amountToInputString, sanitizeAmount, trimFractionZeros, typedAmountPositive } from '../global/amount-input'
import { fmtTokenAmount, fmtTokenAmountExact, fmtUsd } from '../global/amount-format'
import { getSlippageIssue, slippageToNumber } from '../global/slippage-input'
import { parseVerseIdParam } from '../global/routes'
import { useVerseExecChain } from './view-exec-chain'
import { usePoolRemoveQuote } from './pool-remove-quote'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

/**
 * Remove Liquidity dialog (the pool card's Remove button).
 * Mechanism: all four pools unified=router removeLiquidity — burn LP tokens
 * (uint128 liquidity), withdraw both sides at the pool ratio, amount0Min/amount1Min + deadline;
 * the two-sided min is the slippage protection → settings gear kept,
 * same as the Add dialog.
 * Output derivation=reverse of Add: quote = burnLP ÷ lpPerQuote, base = quote ÷ ratio;
 * the two PT pools' ratio=anchor-rate derivation reference (see the ptAnchorRatio note below).
 * LP balance=pol-positions myLp four-pool reference;
 * same discipline as Add: the quote is a linear-derivation reference estimate; the CTA arms the real
 * pipeline (disconnected=Connect Wallet clickable to toggle connection,
 * connected=Remove runs prepare → Type-4 / wallet_sendCalls).
 */
export function PoolRemoveLiquidityDialog({
  locale,
  pool,
  pol,
  price,
  uAssetUsd,
  viewChain,
}: {
  locale: Locale
  /** Pool card row data (pool identifier + both sides' symbols) */
  pool: VerseTrade['pools'][number]
  /** POL/PT position reference (source of LP balance/ratios); null=slot state (balance '--') */
  pol: PolPosition | null
  /** Main-pool price: 1 memecoin = price uAsset (used only for main-pool linkage); null=no reference */
  price: number | null
  /** uAsset USD reference price; null=hide the USD conversion row */
  uAssetUsd: number | null
  /** Detail page view chain (execution-chain gate + balance probe; SwitchChainCta target) */
  viewChain: number
}) {
  const copy = getCopy(locale).verseDesk
  const common = getCopy(locale).common
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const { execChain } = useVerseExecChain(viewChain)
  const ensureExecutionChain = useEnsureExecutionChain()
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click (the amount clears on landing).
  const [removeRows, setRemoveRows] = useState<TxSuccessRow[]>([])
  const params = useParams()
  const rawVerseId = params?.verseId
  const verseId = parseVerseIdParam(rawVerseId)
  const [lpAmount, setLpAmount] = useState('')
  const [open, setOpen] = useState(false)
  // Opening the dialog is the use that warms the write's session static half (never page
  // mount: a reader-only visit costs no read); the click then lands on a warm cache.
  useVerseSessionPrefetchOn(open, {
    chainId: execChain,
    verseId: verseId != null ? BigInt(verseId) : null,
  })
  const [resolving, setResolving] = useState(false)
  // Locks the CTA while the click resolves the prewarmed spec (before startRemoveReview).
  const [arming, setArming] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const receiveLabelId = useId()
  // The settings-layer controlled value is stored as a string and shown verbatim
  // (keep the trailing dot instead of swallowing it, inline error for non-whole minutes),
  // numeric derivation goes through slippageToNumber
  const [slippageText, setSlippageText] = useState('0.5')
  const [deadlineText, setDeadlineText] = useState('10')
  const [rateInverted, setRateInverted] = useState(false)
  useClearOnConfirmed(tx.display, () => setLpAmount(''))

  // Wallet-provider LP balance for this pool (onchain builds); re-reads when a remove confirms.
  const [settleTick, setSettleTick] = useState(0)
  const prevDisplayRef = useRef<string | null>(null)
  useEffect(() => {
    if (tx.display === 'confirmed' && prevDisplayRef.current !== 'confirmed') {
      setSettleTick((tick) => tick + 1)
    }
    prevDisplayRef.current = tx.display
  }, [tx.display])
  const live = useVerseBalances({ verseId, chainId: viewChain, refreshKey: settleTick })

  const lpBalance = live?.lp[pool.pool] ?? pol?.myLp[pool.pool] ?? null
  // Exact LP read wins over the float alias whenever the probe landed (float64 can round a
  // real balance upward — a Max prefill re-parsed from it would trip the gate)
  const lpExact = live?.exact.lp[pool.pool] ?? null
  // Max fill value (null/≤0 → empty); computed upfront to avoid losing narrowing inside the closure
  const maxLp =
    lpExact != null
      ? lpExact.base === 0n
        ? ''
        : trimFractionZeros(formatUnits(lpExact.base, lpExact.decimals))
      : amountToInputString(lpBalance ?? 0)
  // POL/uAsset pool market price reference (for the POL-denominated side's ≈$ conversion)
  const polPrice = pol?.marketPricePerPol ?? null
  // An empty quote symbol (unresolved raise asset) renders the base side alone — no "X/ LP" wreckage
  const lpSymbol = `${pool.quoteSymbol ? `${pool.baseSymbol}/${pool.quoteSymbol}` : pool.baseSymbol} LP`
  // Pool ratio 1 base = ratio quote. The two PT pools use anchor-rate derived references
  // (no '--'/slots): 1 PT = uAssetPerPol uAsset (fixed redemption rate); the PT/POL pool then
  // converts via the POL/uAsset market price: 1 PT = uAssetPerPol÷marketPricePerPol POL
  const ptAnchorRatio =
    pol != null && pol.marketPricePerPol != null && pol.marketPricePerPol > 0
      ? pool.pool === 'pt-uasset'
        ? pol.uAssetPerPol
        : pol.uAssetPerPol / pol.marketPricePerPol
      : null
  const ratio =
    pool.pool === 'main' ? price : pool.pool === 'pol-uasset' ? polPrice : ptAnchorRatio

  const lpVal = Number(lpAmount)
  const valid = typedAmountPositive(lpAmount, lpExact)
  const lpOver =
    lpExact != null
      ? Number.isFinite(lpVal) && toBaseUnits(lpAmount, lpExact.decimals) > lpExact.base
      : lpBalance != null && lpVal > lpBalance
  // Both balance reads missing (probe not landed/failed and no reference): the amount cannot be
  // validated, so the CTA stays closed — submitting would only revert on-chain for gas.
  const lpBalanceUnknown = lpExact == null && lpBalance == null
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    verseId != null

  // Receipt rows for the withdraw echo. The click paints quote-only rows first (the confirm
  // stage); once the session resolves the token streams, the same displays re-set with echo
  // legs so the receipt's real Transfers replace the quotes when the dialog lands.
  const withdrawRows = (
    displays: { lpDisplay: string; baseDisplay: string | null; quoteDisplay: string | null },
    streams: null | {
      eoa: Hex
      lpToken: Hex
      lpDecimals: number
      base: Hex
      quote: Hex
      baseDecimals: number
      quoteDecimals: number
    },
  ): TxSuccessRow[] => [
    {
      label: common.txYouWithdrew,
      value: displays.lpDisplay,
      symbol: 'LP',
      ...(streams
        ? {
            echo: {
              eoa: streams.eoa,
              token: streams.lpToken,
              side: 'out' as const,
              decimals: streams.lpDecimals,
            },
          }
        : {}),
    },
    ...(displays.baseDisplay != null
      ? [
          {
            label: common.txReceived,
            value: displays.baseDisplay,
            symbol: pool.baseSymbol,
            ...(streams
              ? {
                  echo: {
                    eoa: streams.eoa,
                    token: streams.base,
                    side: 'in' as const,
                    decimals: streams.baseDecimals,
                  },
                }
              : {}),
          },
        ]
      : []),
    ...(displays.quoteDisplay != null
      ? [
          {
            label: common.txReceived,
            value: displays.quoteDisplay,
            symbol: pool.quoteSymbol,
            ...(streams
              ? {
                  echo: {
                    eoa: streams.eoa,
                    token: streams.quote,
                    side: 'in' as const,
                    decimals: streams.quoteDecimals,
                  },
                }
              : {}),
          },
        ]
      : []),
  ]

  type RemovePrepared = {
    spec: WriteSpec
    rows: TxSuccessRow[]
    /** The quote floors the calldata enforces (the comparison point at Confirm). */
    amount0Min: bigint
    amount1Min: bigint
  }

  /**
   * Reads + batch assembly for the current draft. No chain alignment and no UI state: the
   * click calls it after aligning the wallet, the background prewarm calls it while the
   * user is still typing. Returns null when the draft cannot be built.
   */
  async function prepareRemove(caller?: PrewarmBuildCaller): Promise<RemovePrepared | null> {
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = execChain
    if (!provider || !eoa || chainId == null || verseId == null) return null
    // The session static half was warmed when this dialog opened. One executable chain: a
    // provider answering another chain is refused (VerseChainError), never silently read —
    // these dialogs' figures are loaded for this chain only. The click path runs right after
    // the wallet alignment and takes its chain hand-off (one probe per click); the background
    // prewarm and the Confirm-time re-validate have no alignment of their own — they probe
    // for themselves and never consume the click's hand-off.
    const session = await getVerseSession(
      {
        provider,
        chains: [chainId],
        eoa,
        verseId: BigInt(verseId),
      },
      undefined,
      { useAlignedHandOff: caller?.aligned === true },
    )
    const router = session.contracts.MemeverseSwapRouter as Hex | undefined
    if (!router) throw new Error('outrun: MemeverseSwapRouter missing')
    const reader = session.reader
    const { base, quote } = await resolvePoolTokens(reader, session, pool.pool, BigInt(verseId))
    // A pool pair's LP token is a deployment constant: read once per chain.
    const lpToken = await readStaticCall<Hex>(reader, chainId, {
      address: router,
      abi: swapRouterAbi,
      functionName: 'lpToken',
      args: [base, quote],
    })
    // Click-path budget: the three decimals ride the chain+token cache and never wait on
    // each other — one round cold, zero once the chain has been read.
    const [lpDecimals, baseDecimals, quoteDecimals] = await Promise.all([
      getTokenDecimals(reader, chainId, lpToken),
      getTokenDecimals(reader, chainId, base),
      getTokenDecimals(reader, chainId, quote),
    ])
    const lpDisplay = formatAmount(Number(lpAmount), locale)
    const baseDisplay = baseOut != null ? `≈ ${formatAmount(baseOut, locale)}` : null
    const quoteDisplay = quoteOut != null ? `≈ ${formatAmount(quoteOut, locale)}` : null
    // Echo streams: the receipt's real Transfers replace these quotes on the success dialog.
    const rows = withdrawRows(
      { lpDisplay, baseDisplay, quoteDisplay },
      { eoa, lpToken, lpDecimals, base, quote, baseDecimals, quoteDecimals },
    )
    const liquidity = toBaseUnits(lpAmount, lpDecimals)
    if (liquidity === 0n) throw new Error('typed amount below one base unit')
    // uint128 is the router's liquidity width for the quote read and the burn call
    if (liquidity > 2n ** 128n - 1n) throw new Error('typed amount above uint128 liquidity')
    const slippageBps = Math.round(slippage * 100)
    // Floors come from the click-time router quote — never from the page-load display
    // references: a missing reference must not degrade into a zero floor, and a stale one must
    // not become the bound.
    const [{ amountA: quotedBase, amountB: quotedQuote }, [allowance]] = await Promise.all([
      readLiquidityQuote(reader, router, base, quote, liquidity),
      readAllowances(reader, eoa, [{ token: lpToken, spender: router }]),
    ])
    const { currency0, currency1, amount0Min, amount1Min } = buildRemoveLiquidityLegs({
      base,
      quote,
      quotedBase,
      quotedQuote,
      slippageBps,
    })
    const approval = allowance < liquidity ? approvalCall(lpToken, router, liquidity) : undefined
    const action = removeLiquidityCall(router, {
      currency0,
      currency1,
      liquidity,
      amount0Min,
      amount1Min,
      to: eoa,
      deadline: BigInt(Math.floor(Date.now() / 1000) + (Number(deadlineText) || 10) * 60),
    })
    const { calls, calldata: batch } = buildSessionWrite({ hook: session.hook, approval, action })
    const spec: WriteSpec = {
      review: {
        chainId,
        account: eoa,
        targetContract: router,
        functionName: 'removeLiquidity',
        inputs: `${formatUnits(liquidity, lpDecimals)} ${lpSymbol}`,
        minOutput: '—',
        fee: '—',
        gasPayer: eoa,
        authorizationChange: approval
          ? `${formatUnits(liquidity, lpDecimals)} ${lpSymbol}`
          : '—',
        estimatedGas: '—',
        nativeBalance: '—',
      },
      kernel: session.kernel,
      expectedChainId: chainId,
      batchCallData: batch,
      calls,
      quoteId: `remliq:${verseId}:${pool.pool}:${liquidity}`,
      minOutput: '—',
      slippageBps,
      deadline: Math.floor(Date.now() / 1000) + 3600,
      manifestVersion: session.manifestVersion,
      crossChain: false,
      writeScope: { kind: 'verse', chainId, verseId },
    }
    return { spec, rows, amount0Min, amount1Min }
  }

  async function startRemoveReview(
    resolvePrepared?: (caller?: PrewarmBuildCaller) => Promise<RemovePrepared | null>,
  ): Promise<void> {
    if (!executionReady || !valid || lpOver || lpBalanceUnknown || slippageIssue != null || resolving) return
    const lpDisplay = formatAmount(Number(lpAmount), locale)
    const baseDisplay = baseOut != null ? `≈ ${formatAmount(baseOut, locale)}` : null
    const quoteDisplay = quoteOut != null ? `≈ ${formatAmount(quoteOut, locale)}` : null
    setRemoveRows(withdrawRows({ lpDisplay, baseDisplay, quoteDisplay }, null))
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = execChain
    if (!provider || !eoa || chainId == null || verseId == null) return
    setResolving(true)
    setResolveFailed(false)
    try {
      // Submission-time alignment: the wallet silently moves to the view chain before
      // anything is read or signed.
      if (!(await ensureExecutionChain(execChain))) {
        setResolveFailed(true)
        return
      }
      // A spec prewarmed while the draft was still is used as-is; anything else is built
      // now (Layer 1 behaviour).
      // The product is resolved only after this alignment (a cold build must read the
      // chain the send executes on) and is accepted only for the same payer. Both it and a
      // fallback build run right behind the alignment and take its chain hand-off.
      const supplied = resolvePrepared ? await resolvePrepared({ aligned: true }) : null
      const usable =
        supplied != null && specMatches({ spec: supplied.spec, chainId, account: eoa, verseId })
      const ready = usable ? supplied : await prepareRemove({ aligned: true })
      if (ready == null) {
        setResolveFailed(true)
        return
      }
      setRemoveRows(ready.rows)
      // Never sign the liquidity quote the window opened with: re-quote at Confirm. Lower
      // floors stage the fresh spec (and its receipt rows) for one more confirmation.
      await confirm.request(ready.spec, {
        revalidate: async () => {
          const next = await prepareRemove()
          if (!next) throw new Error('outrun: remove price refresh failed')
          if (next.amount0Min >= ready.amount0Min && next.amount1Min >= ready.amount1Min) {
            return null
          }
          setRemoveRows(next.rows)
          return next.spec
        },
      })
    } catch (error) {
      // Dev-only: the UI collapses every prepare failure into one generic line.
      if (process.env.NODE_ENV !== 'production') {
        console.error('[remove-liquidity] prepare failed', error)
      }
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  // Withdrawal derivation=reverse of minting: quote = LP ÷ lpPerQuote; base then converted at
  // the ratio (missing-reference side falls to the slot). These are the reference estimates;
  // the live router quote below replaces them while the dialog is open.
  const referenceQuoteOut =
    valid && pool.lpPerQuote != null && pool.lpPerQuote > 0 ? lpVal / pool.lpPerQuote : null
  const referenceBaseOut =
    referenceQuoteOut != null && ratio != null && ratio > 0 ? referenceQuoteOut / ratio : null
  const liveQuote = usePoolRemoveQuote({
    poolId: pool.pool,
    verseId,
    chainId: execChain,
    lpAmount,
    enabled: open,
  })
  const quoteOut = liveQuote.quote?.quote ?? referenceQuoteOut
  const baseOut = liveQuote.quote?.base ?? referenceBaseOut
  const displayRatio = liveQuote.quote?.ratio ?? ratio
  // Slippage validation (see getSlippageIssue/slippageToNumber in global/slippage-input):
  // while out of bounds, protected-value derivation falls back to the '--' slot
  const slippage = slippageToNumber(slippageText)
  const slippageIssue = getSlippageIssue(slippage)
  // Layer 2: build this withdrawal (and measure its fee) while the draft is still. The
  // click on the same draft reuses the product; anything else builds at click time.
  const activeProvider = useActiveEip1193Provider()
  const prewarm = useWritePrewarm({
    enabled:
      open &&
      executionReady &&
      valid &&
      !lpOver &&
      !lpBalanceUnknown &&
      slippageIssue == null &&
      !arming &&
      !resolving &&
      !confirm.preparing &&
      !confirm.open,
    draftKey: `${verseId}:${pool.pool}:${lpAmount}:${slippage}:${deadlineText}`,
    account: center.address as string | null,
    // The spec carries the pool quote's floors: reuse only inside the quote's freshness.
    maxAgeMs: 3_000,
    chainId: execChain,
    provider: activeProvider,
    build: async (caller) => {
      const prepared = await prepareRemove(caller)
      if (prepared != null) confirm.prewarm(prepared.spec)
      return prepared
    },
  })
  const minQuote =
    quoteOut != null && slippageIssue == null ? quoteOut * (1 - slippage / 100) : null
  const minBase =
    baseOut != null && slippageIssue == null ? baseOut * (1 - slippage / 100) : null
  // The displayed figures now come from the same router quote the click re-reads; the
  // submitted floors remain re-derived at click time so a stale render cannot widen them.

  // display formatting goes through global/amount-format (fmtUsd/fmtTokenAmount) — raw float
  // products carry precision noise;
  // ≈$ conversion prices (in uAsset): base side main pool/POL pool have market price references,
  // PT side=anchor rate uAssetPerPol;
  // quote side uAsset=1, PT/POL pool=polPrice
  const baseUsdPrice =
    pool.pool === 'main' ? price : pool.pool === 'pol-uasset' ? polPrice : pol?.uAssetPerPol ?? null
  const quoteUsdPrice = pool.pool === 'pt-pol' ? polPrice : 1
  const baseUsd =
    uAssetUsd == null || !valid || baseOut == null || baseUsdPrice == null || baseUsdPrice <= 0
      ? null
      : fmtUsd(baseOut * baseUsdPrice * uAssetUsd, locale)
  const quoteUsd =
    uAssetUsd == null || !valid || quoteOut == null || quoteUsdPrice == null || quoteUsdPrice <= 0
      ? null
      : fmtUsd(quoteOut * quoteUsdPrice * uAssetUsd, locale)

  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [
      {
        label: common.txYouWithdrew,
        amount: formatAmount(Number(lpAmount), locale),
        symbol: 'LP',
      },
    ],
    output: [
      ...(baseOut != null
        ? [
            {
              label: common.txReceived,
              amount: `≈ ${formatAmount(baseOut, locale)}`,
              symbol: pool.baseSymbol,
            },
          ]
        : []),
      ...(quoteOut != null
        ? [
            {
              label: common.txReceived,
              amount: `≈ ${formatAmount(quoteOut, locale)}`,
              symbol: pool.quoteSymbol,
            },
          ]
        : []),
    ],
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
      {/* data-slot pinned back to button: same as PolMintDialog — the theme bridge matches skins
          on [data-slot='button'];
          .pool-card [data-slot='button'] pool card row styling keeps matching */}
      <DialogTrigger data-slot="button" render={<Button variant="outline" size="sm" />}>
        {copy.removeLiquidity}
      </DialogTrigger>
      <ActionDialogShell
        title={copy.removeLiquidityDialogTitle}
        closeLabel={common.close}
        toolbar={
          <SwapSettings
            locale={locale}
            settingsLabel={copy.removeLiquiditySettingsTitle}
            slippageTip={copy.removeLiquiditySlippageTip}
            slippageValue={slippageText}
            onSlippageValue={setSlippageText}
            deadline={{
              tip: copy.removeLiquidityDeadlineTip,
              value: deadlineText,
              onValue: setDeadlineText,
            }}
          />
        }
      >

          <span className="pol-mint__label">{copy.removeBurn}</span>
          <div className="swap-panel__field">
            <div className="swap-panel__field-head">
              <span>{lpSymbol}</span>
              <span className="swap-panel__balance">
                {copy.balance}:{' '}
                {lpExact != null ? (
                  <span data-numeric>{fmtTokenAmountExact(lpExact.base, lpExact.decimals, locale)}</span>
                ) : lpBalance == null ? (
                  '--'
                ) : (
                  <span data-numeric>{formatAmount(lpBalance, locale)}</span>
                )}
                <button
                  type="button"
                  className="swap-panel__max"
                  disabled={maxLp === ''}
                  onClick={() => setLpAmount(maxLp)}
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
                value={lpAmount}
                maxLength={AMOUNT_MAX_CHARS}
                onChange={(event) => {
                  // The spec is a click-time snapshot: an edit during preparation could make
                  // the review describe a different amount than the signed batch.
                  if (arming || resolving) return
                  setLpAmount(sanitizeAmount(event.target.value))
                }}
                aria-label={`${copy.removeLiquidityDialogTitle} ${lpSymbol}`}
                aria-invalid={lpOver || undefined}
              />
              <div className="swap-panel__token">
                <strong>{lpSymbol}</strong>
              </div>
            </div>
          </div>

          <span className="pol-mint__arrow" aria-hidden="true">
            <ArrowDown size={16} />
          </span>

          {/* Output box: base/quote both legs merged into one box, a single "You receive" label
              covers both legs;
              the hairline between rows comes from the ~ sibling selector */}
          <div className="swap-panel__field" role="group" aria-labelledby={receiveLabelId}>
            <div className="swap-panel__field-head">
              <span id={receiveLabelId}>{copy.mintYouReceive}</span>
            </div>
            <div className="swap-panel__field-row">
              <output
                className="swap-panel__output numeric-input"
                data-numeric
                aria-label={`${copy.mintYouReceive} ${pool.baseSymbol}`}
              >
                {baseOut != null ? fmtTokenAmount(baseOut, locale) : '0.00'}
              </output>
              <div className="swap-panel__token">
                <strong>{pool.baseSymbol}</strong>
              </div>
            </div>
            {baseUsd != null ? <span className="swap-panel__field-usd">≈ ${baseUsd}</span> : null}
            <div className="swap-panel__field-row">
              <output
                className="swap-panel__output numeric-input"
                data-numeric
                aria-label={`${copy.mintYouReceive} ${pool.quoteSymbol}`}
              >
                {quoteOut != null ? fmtTokenAmount(quoteOut, locale) : '0.00'}
              </output>
              <div className="swap-panel__token">
                <strong>{pool.quoteSymbol}</strong>
              </div>
            </div>
            {quoteUsd != null ? <span className="swap-panel__field-usd">≈ ${quoteUsd}</span> : null}
          </div>

          {valid ? (
            <dl className="swap-panel__details">
              <div>
                <dt>{copy.swapRate}</dt>
                <dd className="swap-panel__rate">
                  <span data-numeric>
                    {displayRatio != null && displayRatio > 0 && pool.quoteSymbol !== ''
                      ? rateInverted
                        ? `1 ${pool.quoteSymbol} ≈ ${fmtTokenAmount(1 / displayRatio, locale)} ${pool.baseSymbol}`
                        : `1 ${pool.baseSymbol} ≈ ${fmtTokenAmount(displayRatio, locale)} ${pool.quoteSymbol}`
                      : '--'}
                  </span>
                  <button
                    type="button"
                    className="swap-panel__rate-flip"
                    onClick={() => setRateInverted((v) => !v)}
                    disabled={!(displayRatio != null && displayRatio > 0)}
                    aria-label={copy.swapRateFlip}
                  >
                    <ArrowLeftRight aria-hidden="true" size={12} />
                  </button>
                </dd>
              </div>
              <div>
                <dt>{copy.minReceived}</dt>
                <dd data-numeric>
                  {minBase != null || minQuote != null
                    ? [
                        minBase != null ? `${fmtTokenAmount(minBase, locale)} ${pool.baseSymbol}` : null,
                        minQuote != null ? `${fmtTokenAmount(minQuote, locale)} ${pool.quoteSymbol}` : null,
                      ]
                        .filter(Boolean)
                        .join(' + ')
                    : '--'}
                </dd>
              </div>
              <div>
                <dt>{copy.maxSlippage}</dt>
                <dd data-numeric>{slippageIssue == null ? `${slippage}%` : '--'}</dd>
              </div>
            </dl>
          ) : null}
          <DialogCta
            locale={locale}
            connected={connected}
            onConnect={toggle}
            onAction={() => {
              if (arming || resolving) return
              setArming(true)
              void (async () => {
                try {
                  // A prewarmed spec for this draft and chain is used as-is; anything else
                  // is built now inside startRemoveReview(). A failed prewarm never blocks.
                  // Resolved after startRemoveReview aligned the wallet: a cold build must
                  // read the chain the send executes on.
                  await startRemoveReview((caller) => prewarm.resolve(caller))
                } finally {
                  setArming(false)
                }
              })()
            }}
            // The blocking reason rides the CTA's text (unified swap-panel convention).
            label={lpOver ? common.insufficientBalanceCta : copy.removeLiquidity}
            connectLabel={copy.swapCta}
            busy={arming || resolving || confirm.preparing}
            disabled={!valid || lpOver || lpBalanceUnknown || slippageIssue != null || !executionReady || resolving || tx.running || confirm.preparing || confirm.open}
          />
          {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.removeLiquidityDialogTitle}
        confirmLabel={copy.removeLiquidity}
        review={confirmReview}
      />
      {/* Feedback pair (2026-10-26 弹窗序列纪律): progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={copy.removeLiquidityDialogTitle}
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
        title={copy.removeLiquidityDoneTitle}
        lead={copy.removeLiquidityDoneLead}
        accent={copy.removeLiquidityDoneAccent}
        rows={removeRows}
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
