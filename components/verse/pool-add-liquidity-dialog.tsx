'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { ArrowDown, ArrowLeftRight } from 'lucide-react'

import type { Locale, PolPosition, VerseTrade } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useVerseBalances } from './trade-balances'
import { useAccountCenter } from '../global/use-account-center'
import { ActionDialogShell, DialogCta } from '../global/action-dialogs'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import {
  readAllowances,
  readLiquidityQuote,
  resolvePoolTokens,
} from '../global/execution-reads'
import { getTokenDecimals, getVerseSession } from '../global/write-session'
import { useWalletProviderReader } from '../global/wallet-provider-reader'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import { readLiquidityAddedAmounts, splitByPoolSide } from '@/lib/web3/pool-add-receipt'
import { buildAddSuppliedRows, type AddSuppliedFallback } from './pool-add-rows'
import {
  addLiquidityCall,
  approvalCall,
  buildSessionWrite,
} from '@/lib/web3/session-actions'
import { useParams } from 'next/navigation'
import { formatUnits, type Hex } from 'viem'
import { toBaseUnits } from '@/lib/web3/base-units'
import { SwapSettings } from '../global/swap-settings'
import { formatAmount } from '../global/signal-ui'
import { AMOUNT_MAX_CHARS, amountToInputString, derivedAmountToInputString, sanitizeAmount, trimFractionZeros, typedAmountPositive } from '../global/amount-input'
import { fmtTokenAmount, fmtTokenAmountExact, fmtUsd } from '../global/amount-format'
import { getSlippageIssue, slippageToNumber } from '../global/slippage-input'
import { parseVerseIdParam } from '../global/routes'
import { useVerseExecChain } from '../global/switch-chain-cta'
import { usePoolLiveRatio } from './pool-live-ratio'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

/**
 * Add Liquidity dialog (the Liquidity pool card's Add button; functional structure same as the
 * Mint POL dialog, visuals reuse the .pol-mint-*
 * shell). Mechanism:
 * all four pools unified=router addLiquidity: both sides supplied at the pool ratio, LP tokens
 * minted honoring both sides' desired/min + deadline —
 * LP minted amount = quote side × lpPerQuote (markets sample mint-rate sample,
 * totalSupply/R_quote — the classic v2-style
 * formula; all four pools ship a mint-rate sample so the output always derives; a pool missing
 * the sample would degrade to 0.00 — samples are fabricated to produce numbers,
 * no empty slots).
 * Add Liquidity yields LP, not POL — the mintPOLToken entry, which
 * mints POL 1:1 to the main pool by the added amount, belongs to the Tokenization tab's Mint
 * dialog (PolMintDialog); the two entries are mechanically separate.
 * Ratio linkage: main pool=main-pool price (tokenStats.price), POL/uAsset=sample
 * marketPricePerPol sample, the two PT pools=anchor-rate derivation sample (see the
 * ptAnchorRatio note below).
 * Same discipline as Mint: the quote is a linear-derivation sample; the CTA arms the real
 * pipeline (disconnected=Connect Wallet clickable to toggle connection,
 * connected=Add Liquidity runs prepare → Type-4 / wallet_sendCalls).
 * Receipt legs: `amount0Desired/amount1Desired` are budget caps — the router settles only the
 * ratio-matched part and refunds the rest, so "You supplied" is re-read from the receipt's
 * LiquidityAdded event once it lands (click-time budgets are the fallback).
 */

/** Everything needed to read the add's settled amounts back from its receipt. */
type AddSettlement = {
  hook: Hex
  payer: Hex
  baseDecimals: number
  quoteDecimals: number
  baseIsCurrency0: boolean
}
export function PoolAddLiquidityDialog({
  locale,
  pool,
  pol,
  price,
  uAssetUsd,
  governanceChain,
  governanceChainName,
}: {
  locale: Locale
  /** Pool card row data (pool identifier + both sides' symbols) */
  pool: VerseTrade['pools'][number]
  /** POL/PT position sample (source of balances/ratios); null=slot state (balance '--') */
  pol: PolPosition | null
  /** Main-pool price: 1 memecoin = price uAsset (used only for main-pool linkage); null=no sample */
  price: number | null
  /** uAsset USD sample price; null=hide the USD conversion row */
  uAssetUsd: number | null
  /** Verse governance chain + display name (execution-chain gate; SwitchChainCta target) */
  governanceChain: number
  governanceChainName: string
}) {
  const copy = getCopy(locale).verseDesk
  const common = getCopy(locale).common
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const { execChain, wrongChain, switchChain } = useVerseExecChain(governanceChain)
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click (both input fields clear on landing); the supplied
  // pair is replaced by the settled amounts once the receipt decodes.
  const [addFallback, setAddFallback] = useState<AddSuppliedFallback | null>(null)
  const [addReceivedRows, setAddReceivedRows] = useState<TxSuccessRow[]>([])
  // Settled amounts decoded from the receipt (null until the decode lands / when it fails).
  const [addSettlement, setAddSettlement] = useState<AddSettlement | null>(null)
  const [settled, setSettled] = useState<{ base: bigint; quote: bigint } | null>(null)
  const params = useParams()
  const rawVerseId = params?.verseId
  const verseId = parseVerseIdParam(rawVerseId)
  const [baseAmount, setBaseAmount] = useState('')
  const [open, setOpen] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const receiveLabelId = useId()
  const baseBalanceErrorId = useId()
  const quoteBalanceErrorId = useId()
  const [quoteAmount, setQuoteAmount] = useState('')
  // The settings-layer controlled value is stored as a string and shown verbatim
  // (keep the trailing dot instead of swallowing it, inline error for non-whole minutes),
  // numeric derivation goes through slippageToNumber
  const [slippageText, setSlippageText] = useState('0.5')
  const [deadlineText, setDeadlineText] = useState('10')
  const [rateInverted, setRateInverted] = useState(false)
  // Which field the user typed last: the live ratio refresh re-derives the OTHER side only.
  const lastEdited = useRef<'base' | 'quote' | null>(null)
  const baseRef = useRef(baseAmount)
  const quoteRef = useRef(quoteAmount)
  baseRef.current = baseAmount
  quoteRef.current = quoteAmount
  useClearOnConfirmed(tx.display, () => {
    setBaseAmount('')
    setQuoteAmount('')
  })

  // The client has no server-side receipt path, and a receipt must be read on the chain the
  // add executed — so it rides the wallet provider the write itself went through.
  const walletReader = useWalletProviderReader(receipt?.chainId ?? null)
  // "You supplied" reports the settled amounts, not the budgets: the router pulls
  // amount*Desired, mints what the pool ratio supports and refunds the remainder in the same
  // transaction, so the click-time figures overstate the spend whenever the ratio moved.
  // A missing read client or an undecodable receipt keeps the click-time snapshot.
  useEffect(() => {
    if (!successOpen || receipt?.hash == null || receipt.chainId == null || addSettlement == null) return
    const client = walletReader?.client
    if (client == null) return
    let cancelled = false
    void readLiquidityAddedAmounts(client, {
      hash: receipt.hash as Hex,
      hook: addSettlement.hook,
      provider: addSettlement.payer,
    })
      .then((amounts) => {
        if (cancelled || amounts == null) return
        setSettled(splitByPoolSide(amounts, addSettlement.baseIsCurrency0))
      })
      .catch((error) => {
        // Success rows fall back to the click-time budgets; the raw cause stays in dev only,
        // same convention as the prepare path below.
        if (process.env.NODE_ENV !== 'production') {
          console.error('[add-liquidity] receipt read failed', error)
        }
      })
    return () => {
      cancelled = true
    }
  }, [successOpen, receipt, addSettlement, walletReader])

  // Wallet-provider supply-side balances (onchain builds); re-reads when an add confirms here.
  const [settleTick, setSettleTick] = useState(0)
  const prevDisplayRef = useRef<string | null>(null)
  useEffect(() => {
    if (tx.display === 'confirmed' && prevDisplayRef.current !== 'confirmed') {
      setSettleTick((tick) => tick + 1)
    }
    prevDisplayRef.current = tx.display
  }, [tx.display])
  const live = useVerseBalances({ verseId, governanceChain, refreshKey: settleTick })

  // Supply-side balances: main pool=memecoin/uAsset, POL/uAsset=POL/uAsset, PT pools=PT/+ (uAsset or POL)
  const baseBalance =
    pool.pool === 'main'
      ? (live?.memecoin ?? pol?.myMemecoin ?? null)
      : pool.pool === 'pol-uasset'
        ? (live?.pol ?? pol?.myPol ?? null)
        : (live?.pt ?? pol?.myPt ?? null)
  const quoteBalance =
    pool.pool === 'pt-pol'
      ? (live?.pol ?? pol?.myPol ?? null)
      : (live?.uAsset ?? pol?.myUAsset ?? null)
  // Exact wallet reads win over the float aliases whenever the probe landed (float64 can
  // round a real balance upward — a Max prefill re-parsed from it would trip the gate)
  const baseExact =
    pool.pool === 'main'
      ? (live?.exact.memecoin ?? null)
      : pool.pool === 'pol-uasset'
        ? (live?.exact.pol ?? null)
        : (live?.exact.pt ?? null)
  const quoteExact =
    pool.pool === 'pt-pol' ? (live?.exact.pol ?? null) : (live?.exact.uAsset ?? null)
  // POL/uAsset pool market price sample (shared by the POL side's ≈$ conversion and the PT/POL pool's quote side)
  const polPrice = pol?.marketPricePerPol ?? null
  // LP name = same pair scope as the pool card + LP suffix (the v4 position system has no ERC20
  // LP naming source of truth;
  // display-layer naming follows industry convention; each of the four pools gets its own name)
  // An empty quote symbol (unresolved raise asset) renders the base side alone — no "X/ LP" wreckage
  const lpSymbol = `${pool.quoteSymbol ? `${pool.baseSymbol}/${pool.quoteSymbol}` : pool.baseSymbol} LP`
  // 1 base = ratio quote. The two PT pools use anchor-rate derived samples (never
  // non-linked/'--'): 1 PT = uAssetPerPol uAsset (fixed redemption rate);
  // the PT/POL pool then converts via the POL/uAsset market price: 1 PT = uAssetPerPol÷marketPricePerPol POL
  const ptAnchorRatio =
    pol != null && pol.marketPricePerPol != null && pol.marketPricePerPol > 0
      ? pool.pool === 'pt-uasset'
        ? pol.uAssetPerPol
        : pol.uAssetPerPol / pol.marketPricePerPol
      : null
  const ratio =
    pool.pool === 'main' ? price : pool.pool === 'pol-uasset' ? polPrice : ptAnchorRatio
  // The reference ratio above is page data (SSR/indexer snapshot). The router settles at the
  // pool's CURRENT ratio, so the form reads it live while connected; the reference is the
  // fallback for disconnected builds and empty pools that cannot quote yet.
  const liveRatio = usePoolLiveRatio({
    poolId: pool.pool,
    verseId,
    enabled:
      open && center.source === 'real' && connected && !wrongChain && verseId != null,
  })
  const usingLiveRatio = center.source === 'real' && connected
  const activeRatio =
    liveRatio.ratio ?? (usingLiveRatio && liveRatio.pending ? null : ratio)
  // The live ratio moves while the dialog sits open; re-derive the side the user did not
  // type so the displayed pair never drifts from the price execution will use.
  useEffect(() => {
    if (activeRatio == null || activeRatio <= 0) return
    const base = Number(baseRef.current)
    const quote = Number(quoteRef.current)
    if (lastEdited.current === 'base' && Number.isFinite(base) && base > 0) {
      setQuoteAmount(
        derivedAmountToInputString(base * activeRatio, quoteExact?.decimals ?? 18),
      )
    } else if (lastEdited.current === 'quote' && Number.isFinite(quote) && quote > 0) {
      setBaseAmount(
        derivedAmountToInputString(quote / activeRatio, baseExact?.decimals ?? 18),
      )
    }
  }, [activeRatio, baseExact?.decimals, quoteExact?.decimals])
  const baseVal = Number(baseAmount)
  const quoteVal = Number(quoteAmount)
  const valid = typedAmountPositive(baseAmount, baseExact) && typedAmountPositive(quoteAmount, quoteExact)
  const baseOver =
    baseExact != null
      ? Number.isFinite(baseVal) && toBaseUnits(baseAmount, baseExact.decimals) > baseExact.base
      : baseBalance != null && baseVal > baseBalance
  const quoteOver =
    quoteExact != null
      ? Number.isFinite(quoteVal) && toBaseUnits(quoteAmount, quoteExact.decimals) > quoteExact.base
      : quoteBalance != null && quoteVal > quoteBalance
  // Both balance reads missing on a leg (probe not landed/failed and no sample): the amount
  // cannot be validated, so the CTA stays closed — submitting would only revert on-chain for gas.
  const baseUnknown = baseExact == null && baseBalance == null
  const quoteUnknown = quoteExact == null && quoteBalance == null
  // The router settles only the ratio-matched part of each side and refunds the rest. The
  // displayed pair is the settled pair (the linked side already follows the live ratio; this
  // also covers a manually typed, over-supplied pair).
  const settledAmounts =
    activeRatio != null && activeRatio > 0 && baseVal > 0 && quoteVal > 0
      ? baseVal <= quoteVal / activeRatio
        ? { base: baseVal, quote: baseVal * activeRatio }
        : { base: quoteVal / activeRatio, quote: quoteVal }
      : { base: baseVal, quote: quoteVal }
  // LP minted = quote side × lpPerQuote (mint rate sample, linear derivation; production reads on-chain values)
  const lpOut =
    valid && pool.lpPerQuote != null && pool.lpPerQuote > 0
      ? settledAmounts.quote * pool.lpPerQuote
      : null
  // Pool side → token resolution (main=[memecoin,uAsset], pol-uasset=[POL,uAsset],
  // pt-uasset=[PT,uAsset], pt-pol=[PT,POL]); PT via splitter view.
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.chainSupported &&
    !wrongChain &&
    center.chainId != null &&
    center.address != null &&
    verseId != null

  async function startAddReview(): Promise<void> {
    if (!executionReady || !valid || baseOver || quoteOver || baseUnknown || quoteUnknown || slippageIssue != null || resolving) return
    setSettled(null)
    setAddFallback({
      base: fmtTokenAmount(Number(baseAmount), locale),
      quote: fmtTokenAmount(Number(quoteAmount), locale),
    })
    setAddReceivedRows(
      lpOut != null
        ? [{ label: common.txReceived, value: `≈ ${formatAmount(lpOut, locale)}`, symbol: 'LP' }]
        : [],
    )
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = center.chainId
    if (!provider || !eoa || chainId == null || verseId == null) return
    setResolving(true)
    setResolveFailed(false)
    try {
      // 静态半命中页面预热缓存（0 往返），点击链路只剩一轮并行 allowance 读
      // One executable chain: a provider answering another chain is refused (VerseChainError),
      // never silently read — these dialogs' figures are loaded for this chain only.
      const session = await getVerseSession({
        provider,
        chains: [chainId],
        eoa,
        verseId: BigInt(verseId),
      })
      const router = session.contracts.MemeverseSwapRouter as Hex | undefined
      if (!router) throw new Error('outrun: MemeverseSwapRouter missing')
      const reader = session.reader
      const { base: baseToken, quote: quoteToken } = await resolvePoolTokens(
        reader,
        session,
        pool.pool,
        BigInt(verseId),
      )
      const [baseDecimals, quoteDecimals] = await Promise.all([
        getTokenDecimals(reader, chainId, baseToken),
        getTokenDecimals(reader, chainId, quoteToken),
      ])
      const baseDesired = toBaseUnits(baseAmount, baseDecimals)
      const quoteDesired = toBaseUnits(quoteAmount, quoteDecimals)
      const slippageBps = Math.round(slippage * 100)
      const deadlineSecs = BigInt(Math.floor(Date.now() / 1000) + (Number(deadlineText) || 10) * 60)
      // Uniswap v4 currency order: currency0 < currency1.
      const sorted = baseToken.toLowerCase() < quoteToken.toLowerCase()
      setAddSettlement({
        hook: session.hook,
        payer: eoa,
        baseDecimals,
        quoteDecimals,
        baseIsCurrency0: sorted,
      })
      const currency0 = (sorted ? baseToken : quoteToken) as Hex
      const currency1 = (sorted ? quoteToken : baseToken) as Hex
      const amount0Desired = sorted ? baseDesired : quoteDesired
      const amount1Desired = sorted ? quoteDesired : baseDesired
      // The floors must come from the POOL's current ratio, not from the desired budgets:
      // the router settles only the ratio-matched part of each side and refunds the rest, so
      // a desired-side floor (desired × (1−slippage)) can sit above the settled amount and
      // revert TooMuchSlippage whenever the page-load ratio drifted. Quote a reference
      // liquidity for the live ratio and floor the settled amounts.
      const [liquidityQuote, [allow0, allow1]] = await Promise.all([
        // An empty (not yet initialized) pool cannot quote a ratio: fall back to the
        // desired-side floors and let the router initialize it.
        readLiquidityQuote(reader, router, currency0, currency1, 10n ** 18n).catch(
          () => null,
        ),
        readAllowances(reader, eoa, [
          { token: currency0, spender: router },
          { token: currency1, spender: router },
        ]),
      ])
      let settled0 = amount0Desired
      let settled1 = amount1Desired
      if (liquidityQuote != null && liquidityQuote.amountA > 0n && liquidityQuote.amountB > 0n) {
        const quoted0 = liquidityQuote.amountA
        const quoted1 = liquidityQuote.amountB
        // The limiting side is the one whose desired budget runs out first at the pool
        // ratio; the other side scales down to it.
        const zeroFromOne = (amount1Desired * quoted0) / quoted1
        if (zeroFromOne < amount0Desired) {
          settled0 = zeroFromOne
          settled1 = (settled0 * quoted1) / quoted0
        } else {
          settled1 = (amount0Desired * quoted1) / quoted0
        }
      }
      const amount0Min = (settled0 * BigInt(10000 - slippageBps)) / 10000n
      const amount1Min = (settled1 * BigInt(10000 - slippageBps)) / 10000n
      // Execute exactly the ratio-matched amounts (not the over-supplied budgets): the
      // displayed pair, the approvals and the confirm all describe the same settlement.
      const settledBase = sorted ? settled0 : settled1
      const settledQuote = sorted ? settled1 : settled0
      setBaseAmount(trimFractionZeros(formatUnits(settledBase, baseDecimals)))
      setQuoteAmount(trimFractionZeros(formatUnits(settledQuote, quoteDecimals)))
      setAddFallback({
        base: fmtTokenAmount(Number(formatUnits(settledBase, baseDecimals)), locale),
        quote: fmtTokenAmount(Number(formatUnits(settledQuote, quoteDecimals)), locale),
      })
      const approvals = [
        ...(allow0 < settled0 ? [approvalCall(currency0, router, settled0)] : []),
        ...(allow1 < settled1 ? [approvalCall(currency1, router, settled1)] : []),
      ]
      const action = addLiquidityCall(router, {
        currency0,
        currency1,
        amount0Desired: settled0,
        amount1Desired: settled1,
        amount0Min,
        amount1Min,
        to: eoa,
        deadline: deadlineSecs,
      })
      const { calls, calldata: batch } = buildSessionWrite({ hook: session.hook, approvals, action })
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: router,
          functionName: 'addLiquidity',
          inputs: `${formatUnits(settledBase, baseDecimals)} ${pool.baseSymbol} + ${formatUnits(settledQuote, quoteDecimals)} ${pool.quoteSymbol}`,
          minOutput: lpOut != null ? `${lpOut} ${lpSymbol}` : '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange:
            approvals.length > 0
              ? `${pool.baseSymbol} + ${pool.quoteSymbol}`
              : '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel: session.kernel,
        expectedChainId: chainId,
        batchCallData: batch,
        calls,
        quoteId: `addliq:${verseId}:${pool.pool}:${amount0Desired}:${amount1Desired}`,
        minOutput: lpOut != null ? String(lpOut) : '—',
        slippageBps,
        deadline: Number(deadlineSecs),
        manifestVersion: session.manifestVersion,
        crossChain: false,
        writeScope: { kind: 'verse', chainId, verseId },
      }
      await confirm.request(spec)
    } catch (error) {
      // Every prepare failure (chain gate, token resolution, allowance read, encoding) renders
      // as the same generic degrade line, so the raw error only exists on the console.
      if (process.env.NODE_ENV !== 'production') {
        console.error('[add-liquidity] prepare failed', error)
      }
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }
  // Slippage validation (see getSlippageIssue/slippageToNumber in global/slippage-input):
  // while out of bounds, protected-value derivation falls back to the '--' slot
  const slippage = slippageToNumber(slippageText)
  const slippageIssue = getSlippageIssue(slippage)
  const minLp = lpOut != null && slippageIssue == null ? lpOut * (1 - slippage / 100) : null

  // Receipt legs: settled amounts when the decode landed, click-time budgets otherwise. The
  // receive leg stays the click-time estimate (the event's LP figure is raw liquidity units,
  // not the desk's LP display units) — it keeps its "≈" prefix and its own state, so the
  // supplied-row swap can never drop or reorder it.
  const receiptRows: TxSuccessRow[] = buildAddSuppliedRows({
    fallback: addFallback,
    settled,
    settlement: addSettlement,
    baseSymbol: pool.baseSymbol,
    quoteSymbol: pool.quoteSymbol,
    label: common.txYouSupplied,
    locale,
  }).concat(addReceivedRows)

  // Two-side linkage: pools with a ratio sample back-compute the other side via ratio (same as
  // PolMintDialog, clearing one side also clears the other);
  // ratio missing (PT pools without a pol record) → both sides input independently without interference
  // The derived side formats at its own token decimals (derivedAmountToInputString): a low-priced
  // pair makes the linked amount land below 1e-6, and the prefill convention's empty string
  // would blank the field on a perfectly representable figure.
  const onBaseInput = (raw: string) => {
    setBaseAmount(raw)
    lastEdited.current = 'base'
    if (activeRatio == null || activeRatio <= 0) return
    const value = Number(raw)
    setQuoteAmount(
      value > 0 ? derivedAmountToInputString(value * activeRatio, quoteExact?.decimals ?? 18) : '',
    )
  }
  const onQuoteInput = (raw: string) => {
    setQuoteAmount(raw)
    lastEdited.current = 'quote'
    if (activeRatio == null || activeRatio <= 0) return
    const value = Number(raw)
    setBaseAmount(
      value > 0 ? derivedAmountToInputString(value / activeRatio, baseExact?.decimals ?? 18) : '',
    )
  }

  // display formatting goes through global/amount-format (fmtUsd/fmtTokenAmount) — raw float
  // products carry precision noise;
  // ≈$ conversion prices (in uAsset): base side main pool/POL pool have market price samples,
  // PT side=anchor rate uAssetPerPol;
  // quote side uAsset=1, PT/POL pool=polPrice
  const baseUsdPrice =
    pool.pool === 'main' ? price : pool.pool === 'pol-uasset' ? polPrice : pol?.uAssetPerPol ?? null
  const quoteUsdPrice = pool.pool === 'pt-pol' ? polPrice : 1
  const baseUsd =
    uAssetUsd == null || !valid || baseUsdPrice == null || baseUsdPrice <= 0
      ? null
      : fmtUsd(settledAmounts.base * baseUsdPrice * uAssetUsd, locale)
  const quoteUsd =
    uAssetUsd == null || !valid || quoteUsdPrice == null || quoteUsdPrice <= 0
      ? null
      : fmtUsd(settledAmounts.quote * quoteUsdPrice * uAssetUsd, locale)

  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [
      {
        label: common.txYouSupplied,
        amount: formatAmount(settledAmounts.base, locale),
        symbol: pool.baseSymbol,
      },
      {
        label: common.txYouSupplied,
        amount: formatAmount(settledAmounts.quote, locale),
        symbol: pool.quoteSymbol,
      },
    ],
    output: [
      {
        label: common.txReceived,
        amount: lpOut != null ? `≈ ${formatAmount(lpOut, locale)}` : '—',
        symbol: lpSymbol,
      },
    ],
    ...(minLp != null
      ? { min: { label: copy.minReceived, value: `${fmtTokenAmount(minLp, locale)} ${lpSymbol}` } }
      : {}),
    rows: [
      {
        label: copy.swapRate,
        value:
          activeRatio != null && activeRatio > 0 && pool.quoteSymbol !== ''
            ? `1 ${pool.baseSymbol} ≈ ${fmtTokenAmount(activeRatio, locale)} ${pool.quoteSymbol}`
            : '--',
      },
    ],
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
      {/* data-slot pinned back to button: same as PolMintDialog — the theme bridge matches skins
          on [data-slot='button'];
          .pool-card [data-slot='button'] pool card row styling keeps matching */}
      <DialogTrigger data-slot="button" render={<Button variant="outline" size="sm" />}>
        {/* The pool card button uses the short copy Add (dialog title/CTA keep the full name) */}
        {copy.addLiquidityShort}
      </DialogTrigger>
      <ActionDialogShell
        title={copy.addLiquidityDialogTitle}
        closeLabel={common.close}
        toolbar={
          <SwapSettings
            locale={locale}
            settingsLabel={copy.addLiquiditySettingsTitle}
            slippageTip={copy.addLiquiditySlippageTip}
            slippageValue={slippageText}
            onSlippageValue={setSlippageText}
            deadline={{
              tip: copy.addLiquidityDeadlineTip,
              value: deadlineText,
              onValue: setDeadlineText,
            }}
          />
        }
      >

          <span className="pol-mint__label">{copy.mintSupply}</span>
          <div className="swap-panel__field">
            <div className="swap-panel__field-head">
              <span>{pool.baseSymbol}</span>
                <span className="swap-panel__balance">
                  {copy.balance}:{' '}
                  {baseExact != null ? (
                    <span data-numeric>{fmtTokenAmountExact(baseExact.base, baseExact.decimals, locale)}</span>
                  ) : baseBalance == null ? (
                    '--'
                  ) : (
                    <span data-numeric>{formatAmount(baseBalance, locale)}</span>
                  )}
                  <button
                    type="button"
                    className="swap-panel__max"
                    disabled={baseExact != null ? baseExact.base === 0n : baseBalance == null || baseBalance <= 0}
                    onClick={() =>
                      onBaseInput(
                        baseExact != null
                          ? trimFractionZeros(formatUnits(baseExact.base, baseExact.decimals))
                          : amountToInputString(baseBalance ?? 0),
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
                value={baseAmount}
                maxLength={AMOUNT_MAX_CHARS}
                onChange={(event) => onBaseInput(sanitizeAmount(event.target.value))}
                aria-label={`${copy.addLiquidityDialogTitle} ${pool.baseSymbol}`}
                aria-invalid={baseOver || undefined}
                aria-describedby={baseOver ? baseBalanceErrorId : undefined}
              />
              <div className="swap-panel__token">
                <strong>{pool.baseSymbol}</strong>
              </div>
            </div>
            {baseOver ? (
              <FieldError id={baseBalanceErrorId}>{common.insufficientBalance}</FieldError>
            ) : null}
            {baseUsd != null ? <span className="swap-panel__field-usd">≈ ${baseUsd}</span> : null}
          </div>
          <div className="swap-panel__field">
            <div className="swap-panel__field-head">
              <span>{pool.quoteSymbol}</span>
              <span className="swap-panel__balance">
                {copy.balance}:{' '}
                {quoteExact != null ? (
                  <span data-numeric>{fmtTokenAmountExact(quoteExact.base, quoteExact.decimals, locale)}</span>
                ) : quoteBalance == null ? (
                  '--'
                ) : (
                  <span data-numeric>{formatAmount(quoteBalance, locale)}</span>
                )}
                <button
                  type="button"
                  className="swap-panel__max"
                  disabled={quoteExact != null ? quoteExact.base === 0n : quoteBalance == null || quoteBalance <= 0}
                  onClick={() =>
                    onQuoteInput(
                      quoteExact != null
                        ? trimFractionZeros(formatUnits(quoteExact.base, quoteExact.decimals))
                        : amountToInputString(quoteBalance ?? 0),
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
                value={quoteAmount}
                maxLength={AMOUNT_MAX_CHARS}
                onChange={(event) => onQuoteInput(sanitizeAmount(event.target.value))}
                aria-label={`${copy.addLiquidityDialogTitle} ${pool.quoteSymbol}`}
                aria-invalid={quoteOver || undefined}
                aria-describedby={quoteOver ? quoteBalanceErrorId : undefined}
              />
              <div className="swap-panel__token">
                <strong>{pool.quoteSymbol}</strong>
              </div>
            </div>
            {quoteOver ? (
              <FieldError id={quoteBalanceErrorId}>{common.insufficientBalance}</FieldError>
            ) : null}
            {quoteUsd != null ? <span className="swap-panel__field-usd">≈ ${quoteUsd}</span> : null}
          </div>

          <span className="pol-mint__arrow" aria-hidden="true">
            <ArrowDown size={16} />
          </span>

          <div className="swap-panel__field" role="group" aria-labelledby={receiveLabelId}>
            <div className="swap-panel__field-head">
              <span id={receiveLabelId}>{copy.mintYouReceive}</span>
            </div>
            <div className="swap-panel__field-row">
              <output
                className="swap-panel__output numeric-input"
                data-numeric
                aria-label={`${copy.mintYouReceive} ${lpSymbol}`}
              >
                {lpOut != null ? fmtTokenAmount(lpOut, locale) : '0.00'}
              </output>
              <div className="swap-panel__token">
                <strong>{lpSymbol}</strong>
              </div>
            </div>
          </div>

          {valid ? (
            <dl className="swap-panel__details">
              <div>
                <dt>{copy.swapRate}</dt>
                <dd className="swap-panel__rate">
                  <span data-numeric>
                    {activeRatio != null && activeRatio > 0 && pool.quoteSymbol !== ''
                      ? rateInverted
                        ? `1 ${pool.quoteSymbol} ≈ ${fmtTokenAmount(1 / activeRatio, locale)} ${pool.baseSymbol}`
                        : `1 ${pool.baseSymbol} ≈ ${fmtTokenAmount(activeRatio, locale)} ${pool.quoteSymbol}`
                      : '--'}
                  </span>
                  <button
                    type="button"
                    className="swap-panel__rate-flip"
                    onClick={() => setRateInverted((v) => !v)}
                    disabled={!(activeRatio != null && activeRatio > 0)}
                    aria-label={copy.swapRateFlip}
                  >
                    <ArrowLeftRight aria-hidden="true" size={12} />
                  </button>
                </dd>
              </div>
              <div>
                <dt>{copy.minReceived}</dt>
                <dd data-numeric>
                  {minLp != null ? `${fmtTokenAmount(minLp, locale)} ${lpSymbol}` : '--'}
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
            onAction={() => void startAddReview()}
            label={copy.addLiquidity}
            connectLabel={copy.swapCta}
            disabled={!valid || baseOver || quoteOver || baseUnknown || quoteUnknown || slippageIssue != null || !executionReady || resolving || tx.running || confirm.preparing || confirm.open}
            switchChainTo={
              wrongChain
                ? { execChain, chainName: governanceChainName, onSwitch: switchChain }
                : undefined
            }
          />
          {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.addLiquidityDialogTitle}
        confirmLabel={copy.addLiquidity}
        review={confirmReview}
      />
      {/* Feedback pair (2026-10-26 弹窗序列纪律): progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={copy.addLiquidityDialogTitle}
        state={tx.display}
        open={tx.active && !successOpen}
        onDismiss={tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={copy.addLiquidityDoneTitle}
        lead={copy.addLiquidityDoneLead}
        accent={copy.addLiquidityDoneAccent}
        rows={receiptRows}
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) confirm.reset()
        }}
      />
    </>
  )
}
