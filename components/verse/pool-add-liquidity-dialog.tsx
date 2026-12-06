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
  resolvePoolTokens,
} from '@/lib/web3/execution-reads'
import { getTokenDecimals, getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOn } from '../global/use-verse-session-prefetch'
import { specMatches, useWritePrewarm, type PrewarmBuildCaller } from '../global/write-prewarm'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import { parseLiquidityAddedAmounts, splitByPoolSide } from '@/lib/web3/pool-add-receipt'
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
import { useVerseExecChain } from './view-exec-chain'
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
 * LP minted amount = quote side × lpPerQuote (markets mint-rate reference,
 * totalSupply/R_quote — the classic v2-style
 * formula; all four pools carry the chain-derived mint rate so the output always derives; a pool
 * missing the rate falls to the null slot — the rate derives from on-chain pool legs,
 * nothing is fabricated).
 * Add Liquidity yields LP, not POL — the mintPOLToken entry, which
 * mints POL 1:1 to the main pool by the added amount, belongs to the Tokenization tab's Mint
 * dialog (PolMintDialog); the two entries are mechanically separate.
 * Ratio linkage: main pool=main-pool price (tokenStats.price), POL/uAsset=the
 * marketPricePerPol reference, the two PT pools=anchor-rate derivation reference (see the
 * ptAnchorRatio note below).
 * Same discipline as Mint: the quote is a linear-derivation reference estimate; the CTA arms the real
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
  viewChain,
}: {
  locale: Locale
  /** Pool card row data (pool identifier + both sides' symbols) */
  pool: VerseTrade['pools'][number]
  /** POL/PT position reference (source of balances/ratios); null=slot state (balance '--') */
  pol: PolPosition | null
  /** Main-pool price: 1 memecoin = price uAsset (used only for main-pool linkage); null=no reference */
  price: number | null
  /** uAsset USD reference price; null=hide the USD conversion row */
  uAssetUsd: number | null
  /** Detail page view chain: the single chain for the balance probe, the pool quote and the
   *  submission (the wallet is silently aligned to it at submit time) */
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
  // Opening the dialog is the use that warms the write's session static half (never page
  // mount: a reader-only visit costs no read); the click then lands on a warm cache.
  useVerseSessionPrefetchOn(open, {
    chainId: execChain,
    verseId: verseId != null ? BigInt(verseId) : null,
  })
  const [resolving, setResolving] = useState(false)
  // Locks the CTA while the click resolves the prewarmed spec (before startAddReview locks it).
  const [arming, setArming] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const receiveLabelId = useId()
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

  // "You supplied" reports the settled amounts, not the budgets: the router pulls
  // amount*Desired, mints what the pool ratio supports and refunds the remainder in the same
  // transaction, so the click-time figures overstate the spend whenever the ratio moved.
  // The receipt logs arrive with the confirmation (threaded by the write pipeline — no
  // fetch here); a receipt without them keeps the click-time snapshot.
  useEffect(() => {
    if (!successOpen || addSettlement == null) return
    const logs = receipt?.logs
    if (logs == null || logs.length === 0) return
    const amounts = parseLiquidityAddedAmounts(logs, {
      hook: addSettlement.hook,
      provider: addSettlement.payer,
    })
    if (amounts != null) {
      setSettled(splitByPoolSide(amounts, addSettlement.baseIsCurrency0))
    }
  }, [successOpen, receipt, addSettlement])

  // Wallet-provider supply-side balances; re-reads when an add confirms here.
  const [settleTick, setSettleTick] = useState(0)
  const prevDisplayRef = useRef<string | null>(null)
  useEffect(() => {
    if (tx.display === 'confirmed' && prevDisplayRef.current !== 'confirmed') {
      setSettleTick((tick) => tick + 1)
    }
    prevDisplayRef.current = tx.display
  }, [tx.display])
  const live = useVerseBalances({ verseId, chainId: viewChain, refreshKey: settleTick })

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
  // POL/uAsset pool market price reference (shared by the POL side's ≈$ conversion and the PT/POL pool's quote side)
  const polPrice = pol?.marketPricePerPol ?? null
  // LP name = same pair scope as the pool card + LP suffix (the v4 position system has no ERC20
  // LP naming source of truth;
  // display-layer naming follows industry convention; each of the four pools gets its own name)
  // An empty quote symbol (unresolved raise asset) renders the base side alone — no "X/ LP" wreckage
  const lpSymbol = `${pool.quoteSymbol ? `${pool.baseSymbol}/${pool.quoteSymbol}` : pool.baseSymbol} LP`
  // 1 base = ratio quote. The two PT pools use anchor-rate derived references (never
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
    chainId: execChain,
    enabled: open && verseId != null,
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
  // Both balance reads missing on a leg (probe not landed/failed and no reference): the amount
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
  // LP minted = quote side × lpPerQuote (mint rate reference, linear derivation; production reads on-chain values)
  const lpOut =
    valid && pool.lpPerQuote != null && pool.lpPerQuote > 0
      ? settledAmounts.quote * pool.lpPerQuote
      : null
  // Pool side → token resolution (main=[memecoin,uAsset], pol-uasset=[POL,uAsset],
  // pt-uasset=[PT,uAsset], pt-pol=[PT,POL]); PT via splitter view.
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    verseId != null

  type AddPrepared = {
    spec: WriteSpec
    /** Ratio-matched pair the spec executes; the form is rewritten to it on submit. */
    settledBase: string
    settledQuote: string
    /** "You supplied" fallback painted from that same pair. */
    supplied: AddSuppliedFallback
    /** Receipt-decode scope (hook/payer/decimals/currency order). */
    settlement: AddSettlement
  }

  /**
   * Reads + batch assembly for the current draft. No chain alignment and no UI state: the
   * click calls it after aligning the wallet, the background prewarm calls it while the
   * user is still typing. Returns null when the draft cannot be built.
   */
  async function prepareAdd(caller?: PrewarmBuildCaller): Promise<AddPrepared | null> {
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = execChain
    if (!provider || !eoa || chainId == null || verseId == null) return null
    try {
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
      const settlement: AddSettlement = {
        hook: session.hook,
        payer: eoa,
        baseDecimals,
        quoteDecimals,
        baseIsCurrency0: sorted,
      }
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
      const settledBaseText = trimFractionZeros(formatUnits(settledBase, baseDecimals))
      const settledQuoteText = trimFractionZeros(formatUnits(settledQuote, quoteDecimals))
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
      return {
        spec,
        settledBase: settledBaseText,
        settledQuote: settledQuoteText,
        supplied: {
          base: fmtTokenAmount(Number(formatUnits(settledBase, baseDecimals)), locale),
          quote: fmtTokenAmount(Number(formatUnits(settledQuote, quoteDecimals)), locale),
        },
        settlement,
      }
    } catch (error) {
      // Every prepare failure (chain gate, token resolution, allowance read, encoding) renders
      // as the same generic degrade line, so the raw error only exists on the console.
      if (process.env.NODE_ENV !== 'production') {
        console.error('[add-liquidity] prepare failed', error)
      }
      return null
    }
  }

  async function startAddReview(
    resolvePrepared?: (caller?: PrewarmBuildCaller) => Promise<AddPrepared | null>,
  ): Promise<void> {
    if (!executionReady || !valid || baseOver || quoteOver || baseUnknown || quoteUnknown || slippageIssue != null || resolving) return
    // Click-time snapshot painted before the build: the settled pair and its receipt scope
    // replace it once a spec is ready.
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
      // A spec prewarmed while the draft was still is resolved only after this alignment
      // and accepted only for the same chain, payer and verse. Both it and a fallback build
      // run right behind the alignment and take its chain hand-off.
      const supplied = resolvePrepared ? await resolvePrepared({ aligned: true }) : null
      const usable =
        supplied != null && specMatches({ spec: supplied.spec, chainId, account: eoa, verseId })
      const ready = usable ? supplied : await prepareAdd({ aligned: true })
      if (ready == null) {
        setResolveFailed(true)
        return
      }
      setBaseAmount(ready.settledBase)
      setQuoteAmount(ready.settledQuote)
      setAddFallback(ready.supplied)
      setAddSettlement(ready.settlement)
      await confirm.request(ready.spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }
  // Slippage validation (see getSlippageIssue/slippageToNumber in global/slippage-input):
  // while out of bounds, protected-value derivation falls back to the '--' slot
  const slippage = slippageToNumber(slippageText)
  const slippageIssue = getSlippageIssue(slippage)
  // Layer 2: build this add (and measure its fee) while the draft is still. The click on the
  // same draft reuses the product; anything else builds at click time.
  const activeProvider = useActiveEip1193Provider()
  const prewarm = useWritePrewarm({
    enabled:
      open &&
      executionReady &&
      valid &&
      !baseOver &&
      !quoteOver &&
      !baseUnknown &&
      !quoteUnknown &&
      slippageIssue == null &&
      !arming &&
      !resolving &&
      !confirm.preparing &&
      !confirm.open,
    account: center.address as string | null,
    // The spec carries the router quote's settled pair and floors: reuse only inside that
    // quote's freshness (same tier as the remove dialog).
    maxAgeMs: 3_000,
    // Verse id identifies the pool instance across verse pages.
    draftKey: `${verseId}:${pool.pool}:${baseAmount}:${quoteAmount}:${slippage}:${deadlineText}`,
    chainId: execChain,
    provider: activeProvider,
    build: async (caller) => {
      const prepared = await prepareAdd(caller)
      if (prepared != null) confirm.prewarm(prepared.spec)
      return prepared
    },
  })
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

  // Two-side linkage: pools with a ratio reference back-compute the other side via ratio (same as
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
  // ≈$ conversion prices (in uAsset): the settled pair follows the live ratio, so the base side
  // converts at that SAME ratio — the SSR references below are only the fallback while no live
  // read has landed. Converting the linked pair at a stale reference diverged from the quote
  // side's face value until the page data rebuilt. PT/POL pool stays on the anchor rate: its
  // quote side is POL, not the uAsset, so the live ratio there is the wrong unit;
  // quote side uAsset=1, PT/POL pool=polPrice
  const baseUsdPrice =
    pool.pool === 'pt-pol'
      ? (pol?.uAssetPerPol ?? null)
      : activeRatio ??
        (pool.pool === 'main' ? price : pool.pool === 'pol-uasset' ? polPrice : (pol?.uAssetPerPol ?? null))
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
                data-numeric
                inputMode="decimal"
                placeholder="0.00"
                value={baseAmount}
                maxLength={AMOUNT_MAX_CHARS}
                onChange={(event) => onBaseInput(sanitizeAmount(event.target.value))}
                aria-label={`${copy.addLiquidityDialogTitle} ${pool.baseSymbol}`}
                aria-invalid={baseOver || undefined}
              />
              <div className="swap-panel__token">
                <strong>{pool.baseSymbol}</strong>
              </div>
            </div>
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
                data-numeric
                inputMode="decimal"
                placeholder="0.00"
                value={quoteAmount}
                maxLength={AMOUNT_MAX_CHARS}
                onChange={(event) => onQuoteInput(sanitizeAmount(event.target.value))}
                aria-label={`${copy.addLiquidityDialogTitle} ${pool.quoteSymbol}`}
                aria-invalid={quoteOver || undefined}
              />
              <div className="swap-panel__token">
                <strong>{pool.quoteSymbol}</strong>
              </div>
            </div>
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
            onAction={() => {
              if (arming || resolving) return
              setArming(true)
              void (async () => {
                try {
                  // A prewarmed spec for this draft and chain is used as-is; anything else
                  // is built now inside startAddReview(). A failed prewarm never blocks.
                  // Resolved after startAddReview aligned the wallet: a cold build must read
                  // the chain the send executes on.
                  await startAddReview((caller) => prewarm.resolve(caller))
                } finally {
                  setArming(false)
                }
              })()
            }}
            // The blocking reason rides the CTA's text (unified swap-panel convention).
            label={baseOver || quoteOver ? common.insufficientBalanceCta : copy.addLiquidity}
            connectLabel={copy.swapCta}
            busy={arming || resolving || confirm.preparing}
            disabled={!valid || baseOver || quoteOver || baseUnknown || quoteUnknown || slippageIssue != null || !executionReady || arming || resolving || tx.running || confirm.preparing || confirm.open}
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
      {/* Feedback pair: progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={copy.addLiquidityDialogTitle}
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
        title={copy.addLiquidityDoneTitle}
        lead={copy.addLiquidityDoneLead}
        accent={copy.addLiquidityDoneAccent}
        rows={receiptRows}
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
