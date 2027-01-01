'use client'

import { useEffect, useId, useState } from 'react'
import { useParams } from 'next/navigation'
import { ArrowLeftRight, ArrowUpDown } from 'lucide-react'
import { formatUnits, type Hex } from 'viem'
import { toBaseUnits } from '@/lib/web3/base-units'

import type {
  LaunchFeeWindow,
  Locale,
  PolPosition,
} from '@/lib/data/site-data'
import { buildSessionWrite } from '@/lib/web3/session-actions'

import { getCopy } from '../global/copy'
import { InfoTip } from '../global/info-tip'
import { useAccountCenter } from '../global/use-account-center'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessEcho, type TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { formatAmount, formatPercent } from '../global/signal-ui'
import { readAllowances } from '@/lib/web3/execution-reads'
import { DialogCta } from '../global/action-dialogs'
import {
  AMOUNT_MAX_CHARS,
  amountToInputString,
  evaluateAmountBalance,
  sanitizeAmount,
  trimFractionZeros,
} from '../global/amount-input'
import { parseVerseIdParam } from '../global/routes'
import { useVerseExecChain } from './view-exec-chain'
import { useActiveEip1193Provider } from '@/lib/web3/active-provider'
import { specMatches, useWritePrewarm } from '../global/write-prewarm'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { fmtTokenAmount, fmtTokenAmountExact, fmtUsd } from '../global/amount-format'
import {
  deadlineSeconds,
  getSlippageIssue,
  isDeadlineValid,
  slippageToNumber,
} from '../global/slippage-input'
import { SwapSettings } from '../global/swap-settings'
import { FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { SwapTokenSelectDialog, type SwapTokenOption } from './swap-token-select-dialog'
import { buildSwapPlan, swapApprovalLegs, swapFeeBps } from './swap-plan'
import { formatSwapFeeTip, msUntilLaunchFeeDecayEnds } from './swap-fee-tip'
import { encodeReferralHookData } from '@/lib/web3/referral-math'
import { cardAmountValid, exceedsSwapLimit } from './swap-amount'
import {
  cardOutOf,
  impactTone,
  minOutOf,
  priceImpactOf,
  quoteForContext,
  fetchSwapQuote,
  resolveSwapQuoteContext,
  spotReferenceOf,
  toDisplay,
  useSwapLiveQuote,
  type MemeTokenId,
  type SwapQuoteValue,
} from './swap-live-quote'
import { useVerseBalances } from './trade-balances'
import { useSettleTick } from './verse-safe-a-settle-tick'

/** One formatted swap leg — the amount is 6-dp display tier, the symbol rides the ticker face;
 *  an `echo` stream lets the receipt's real Transfers replace the quoted amount */
type SwapLeg = { amount: string; symbol: string; echo?: TxSuccessEcho }

/** What the confirm dialog freezes at click time — the success screen re-reads these, never
 *  the (already cleared) form. Price impact stays off the dialog: danger
 *  is already blocked at the CTA gate, warning lives on the card's details rows. */
type SwapSnapshot = {
  pay: SwapLeg
  receive: SwapLeg
  minReceived: SwapLeg
  feePercent: string
}

function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match)
}

/** Receipt legs for the success dialog: one row per swapped leg. The token symbol rides its
 *  own field — an echoed leg's `value` is swapped for the receipt's bare amount once the logs
 *  decode, so a symbol baked into the value string would drop off the row. */
export function swapReceiptRows(
  snapshot: SwapSnapshot,
  labels: { pay: string; receive: string },
): TxSuccessRow[] {
  const leg = (label: string, { amount, symbol, echo }: SwapLeg): TxSuccessRow => ({
    label,
    value: amount,
    symbol,
    echo,
  })
  return [leg(labels.pay, snapshot.pay), leg(labels.receive, snapshot.receive)]
}

/**
 * Standard Swap panel: the top-right settings button holds slippage/deadline;
 * the details rows keep only rate/price impact/min received/swap fee; no static explainer copy.
 * Quote layer: the executable legs (uAsset↔memecoin/POL/PT) quote live through the wallet
 * provider (`quoteSwap`), so output/min-received/price-impact are the values execution will
 * see; while
 * the quote for the current input is pending the output slot shows the pending spinner. The
 * output slot carries a quote or nothing: the pair's per-unit spot is never multiplied by the
 * typed amount to stand in for a fill (that linear extrapolation ignores pool depth and
 * returns more tokens than the pool holds at large inputs), so a card without a usable quote
 * shows `--` and a CTA that names the failure. The Rate row keeps the per-unit spot when no
 * quote is reachable. CTA is a state machine — the button itself
 * states why it cannot fire. Confirm flow mirrors the participation review dialog: click
 * resolves everything the dialog paints (quote freshness, allowance, embedded gas estimate),
 * then one ActionDialogShell walks review → three-step status → swap-complete (the 7702
 * session batch folds the exact-amount approval into the signed bundle, so no approval row).
 * The input/output side tokens open a select dialog: stable side=
 * uAsset + its PSM-paired reserves
 * (par 1:1), Meme side=memecoin/POL/PT — each meme leg swaps its own pool (memecoin↔uAsset
 * primary; POL↔uAsset and PT↔uAsset auxiliary, four-pools.md); reserve legs have no verse
 * pool (the PSM par channel is their exit) and stay listed but disabled with the reason on
 * the row. YT stays off the card: Flash Swap is a single
 * POL↔YT channel tool (both buy and sell specify the YT amount), living in the Tokenization
 * page's YT-well dedicated dialog PolFlashSwapDialog.
 */
export function SwapPanel({
  locale,
  memecoinSymbol,
  memecoinName,
  uAssetSymbol,
  price,
  uAssetUsd,
  memecoinBalance,
  uAssetBalance,
  reserves,
  reserveBalance,
  pol,
  viewChain,
  launchFeeWindow = null,
}: {
  locale: Locale
  /** The verse's memecoin ticker */
  memecoinSymbol: string
  /** Token full name (verse.name sample) — secondary text of the select dialog row */
  memecoinName: string
  /** The verse's raise uAsset; null = unresolved from the deployment tables — the uAsset
   *  option stays listed but unpickable (unavailable) and every symbol-keyed lookup fails
   *  closed instead of borrowing a deployed family's contracts */
  uAssetSymbol: string | null
  /** Main-pool price: 1 Memecoin = price uAsset (real candles) */
  price: number
  /** uAsset USD price (PSM par / Chainlink feed; null=hide the USD conversion row) */
  uAssetUsd: number | null
  /** Account memecoin/uAsset balance (SSR samples; onchain personal values are client-side probes; null=slot --) */
  memecoinBalance: number | null
  uAssetBalance: number | null
  /** Reserves payable on the PSM par channel (getParticipationOptions export). `id` is the
   *  reserve token address on deployed builds (the onchain adapter keys assets by address);
   *  `name` is the token's own name, falling back to its symbol. */
  reserves: { id: string; symbol: string; name?: string; decimals?: number }[]
  /** Reserve wallet balance (probe value; null=slot '--') */
  reserveBalance: number | null
  /** POL/PT pool price and balance sample (null=quote/balance slot state) */
  pol: PolPosition | null
  /** Detail page view chain: the single chain for the balance probe, the live quote and the
   *  submission (the wallet is silently aligned to it at submit time) */
  viewChain: number
  /** Opening-fee decay schedule read on-chain from the hook (null = unreadable or disabled). */
  launchFeeWindow?: LaunchFeeWindow | null
}) {
  const copy = getCopy(locale).verseDesk
  const common = getCopy(locale).common
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const { execChain } = useVerseExecChain(viewChain)
  const ensureExecutionChain = useEnsureExecutionChain()
  const tx = useTxCenter()
  // Confirmed → receipt gate: the success dialog is the flow's last dialog, stacked over
  // the confirm dialog (whose body stays in review form underneath).
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  const params = useParams()
  const rawVerseId = params?.verseId
  const verseId = parseVerseIdParam(rawVerseId)
  const [resolving, setResolving] = useState(false)
  // Locks the CTA while the click resolves the prewarmed spec (before startSwap locks it).
  const [arming, setArming] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const [direction, setDirection] = useState<'stable-to-meme' | 'meme-to-stable'>('stable-to-meme')
  const buyLabelId = useId()
  // Symbol alias for string-typed consumers; '' when unresolved (never a known-symbol guess)
  const uAssetLabel = uAssetSymbol ?? ''
  const [stableId, setStableId] = useState(uAssetLabel)
  const [memeId, setMemeId] = useState<MemeTokenId>('meme')
  // Opens with empty input (amount input defaults to empty 0.00, not prefilled with balance);
  // flip/token change preserves input
  const [amount, setAmount] = useState('')
  // The settings-layer controlled value is stored as a string and shown verbatim
  // (keep the trailing dot instead of swallowing it, inline error for non-whole minutes),
  // numeric derivation goes through slippageToNumber
  const [slippageText, setSlippageText] = useState('0.5')
  const [deadlineText, setDeadlineText] = useState('10')
  const [rateInverted, setRateInverted] = useState(false)
  const [openingDecayActive, setOpeningDecayActive] = useState(false)
  const launchTs = launchFeeWindow?.launchTimestamp ?? null
  const decaySec = launchFeeWindow?.decayDurationSeconds ?? null
  const startBps = launchFeeWindow?.startFeeBps ?? null
  const minBps = launchFeeWindow?.minFeeBps ?? null
  useEffect(() => {
    if (launchTs == null || decaySec == null || startBps == null || minBps == null) {
      setOpeningDecayActive(false)
      return
    }
    const schedule: LaunchFeeWindow = {
      launchTimestamp: launchTs,
      decayDurationSeconds: decaySec,
      startFeeBps: startBps,
      minFeeBps: minBps,
    }
    // Cap each setTimeout step at signed 32-bit max (~24.85d) so an owner-configured long
    // decayDurationSeconds never overflows into a 1ms timeout, and re-check Date.now() on wake.
    const MAX_TIMEOUT_MS = 2_147_483_647
    let id: ReturnType<typeof setTimeout> | undefined
    const sync = () => {
      const remainingMs = msUntilLaunchFeeDecayEnds(schedule, Date.now())
      if (remainingMs == null) {
        setOpeningDecayActive(false)
        return
      }
      setOpeningDecayActive(true)
      id = setTimeout(sync, Math.min(remainingMs, MAX_TIMEOUT_MS))
    }
    sync()
    return () => {
      if (id !== undefined) clearTimeout(id)
    }
  }, [launchTs, decaySec, startBps, minBps])
  useClearOnConfirmed(tx.display, () => setAmount(''))

  // Shared pre-signature confirmation: embedded wallets review here, external wallets
  // execute straight into their own prompt (the hook routes on the wallet kind).
  const confirm = useTxConfirm(locale, tx)
  const [snapshot, setSnapshot] = useState<SwapSnapshot | null>(null)

  // Wallet-provider balance probe: fills the supply-side Balance rows the SSR
  // leaves slotted — accountless server payload, personal values client-side only. Without a
  // connected wallet the probe returns null and the SSR samples stay. Re-reads when a swap confirms here.
  const [settleTick] = useSettleTick(tx.display)
  const walletBalances = useVerseBalances({
    verseId,
    uAssetSymbol: uAssetSymbol ?? undefined,
    chainId: viewChain,
    refreshKey: settleTick,
  })
  const displayMemecoinBalance = walletBalances?.memecoin ?? memecoinBalance
  const displayUAssetBalance = walletBalances?.uAsset ?? uAssetBalance
  const displayReserveBalance = walletBalances?.reserve ?? reserveBalance
  const displayPolBalance = walletBalances?.pol ?? null
  const displayPtBalance = walletBalances?.pt ?? null
  // Exact wallet reads win over the float aliases whenever the probe landed (float64 can
  // round a real balance upward — a Max prefill re-parsed from it would trip the gate);
  // non-executable legs (reserves on real builds) carry no exact read.
  const exactMemecoin = walletBalances?.exact.memecoin ?? null
  const exactUAsset = walletBalances?.exact.uAsset ?? null

  // Stable-side candidates: raise uAsset + PSM-paired reserves. Every reserve listed here is
  // routable on real builds (the PSM bridges it to the verse uAsset in the same batch), so no
  // row is disabled for lack of a route; a build without the PSM pair simply lists none.
  const realMode = center.source === 'real'
  const reserveId = (reserve: { id: string; symbol: string }): string =>
    reserve.id.startsWith('0x') ? reserve.id : reserve.symbol
  const stableOptions: SwapTokenOption[] = [
    {
      id: uAssetLabel,
      symbol: uAssetLabel,
      name: copy.mintSideUasset,
      balance: displayUAssetBalance,
      exact: exactUAsset,
      // Unresolved raise asset: listed but unpickable (no deployment-table contracts behind it)
      unavailable: uAssetSymbol == null ? true : undefined,
    },
    ...reserves.map((reserve) => ({
      id: reserveId(reserve),
      symbol: reserve.symbol,
      name: reserve.name ?? reserve.symbol,
      balance: displayReserveBalance,
      exact: walletBalances?.exact.reserve ?? null,
    })),
  ]
  // uAsset price per 1 token: reserves=par 1; POL=POL/uAsset pool price (sample);
  // PT=PT/POL pool price×POL pool price
  // (YT not on this card; its implied price lives in pol-flash-swap-dialog)
  const polSymbol = `POL-${memecoinSymbol}`
  const ptSymbol = `PT-${memecoinSymbol}`
  const polPrice = pol ? pol.marketPricePerPol : null
  const memeOptions: SwapTokenOption[] = [
    {
      id: 'meme',
      symbol: memecoinSymbol,
      name: memecoinName,
      balance: displayMemecoinBalance,
      exact: exactMemecoin,
    },
    {
      id: 'pol',
      symbol: polSymbol,
      name: copy.polTag,
      balance: displayPolBalance,
      exact: walletBalances?.exact.pol ?? null,
    },
    {
      id: 'pt',
      symbol: ptSymbol,
      name: copy.ptFullName,
      balance: displayPtBalance,
      exact: walletBalances?.exact.pt ?? null,
    },
  ]
  const priceInUAsset = new Map<string, number | null>([
    [uAssetLabel, 1],
    ...reserves.map((reserve) => [reserveId(reserve), 1] as const),
    ['meme', price > 0 ? price : null],
    ['pol', polPrice],
    ['pt', pol?.marketPricePerPt ?? null],
  ])

  const stableSide = stableOptions.find((token) => token.id === stableId) ?? stableOptions[0]
  const memeSide = memeOptions.find((token) => token.id === memeId) ?? memeOptions[0]
  const sellToken = direction === 'stable-to-meme' ? stableSide : memeSide
  const buyToken = direction === 'stable-to-meme' ? memeSide : stableSide
  const sellBalance = sellToken.balance
  const buyBalance = buyToken.balance
  const sellExact = sellToken.exact ?? null
  // The selling leg's Asset decimals when that side is a PSM reserve (undefined on the
  // protocol legs, which are 18-dec by deployment — swap-amount.ts owns the fallback).
  const sellReserveDecimals = reserves.find(
    (reserve) => reserveId(reserve) === sellToken.id,
  )?.decimals
  const parsed = Number(amount)
  // Never float-only: sub-unit dust stays invalid, or the quote layer resolves the request to
  // no context and the card strands on its pending spinner.
  const valid = cardAmountValid(amount, {
    exactDecimals: sellExact?.decimals ?? null,
    reserveDecimals: sellReserveDecimals,
  })
  // Shared balance gate (amount-input.ts, the family single source): the exact read wins,
  // the float sample is the fallback, and an unknown balance (probe in flight or failed)
  // fails closed — an unread balance must never arm the CTA. The `valid &&` conjunction is
  // display-layer only: a float sample's dust corner must not paint the insufficient-balance
  // error on an amount that is already invalid at its decimals.
  const amountGate = evaluateAmountBalance(amount, sellBalance, sellExact)
  const overBalance = valid && amountGate.overBalance
  // A reserve selection keeps the pool leg on memecoin↔uAsset and bridges the difference
  // through the PSM; the quote layer needs to know which side it is pricing.
  const stableIsReserve = stableOptions.slice(1).some((token) => token.id === stableSide.id)
  // Hard protocol ceiling: past int128 the router refuses to quote or execute at all
  // (AmountNotRepresentable), so the card states it instead of spending a doomed round trip.
  // Measured on the POOL leg (a reserve buy spends the PSM's 18-dec face), never the card leg.
  const aboveSwapLimit =
    valid &&
    exceedsSwapLimit({
      amount,
      direction,
      stableIsReserve,
      exactDecimals: sellExact?.decimals ?? null,
      reserveDecimals: sellReserveDecimals,
    })
  const sellPrice = priceInUAsset.get(sellToken.id) ?? null
  const buyPrice = priceInUAsset.get(buyToken.id) ?? null
  // Per-unit spot of the pair (sell price ÷ buy price) — the Rate row's no-quote value only.
  // It is never multiplied by the typed amount: the product is a linear extrapolation that
  // ignores pool depth, so a large input yields an output the pool could not possibly pay.
  const pairRate =
    sellPrice != null && buyPrice != null && buyPrice > 0 ? sellPrice / buyPrice : null
  // While slippage is out of bounds, no (1−s/100) derivation (s>100 yields negative tokens);
  // min received/max slippage rows fall back to slots
  const slippage = slippageToNumber(slippageText)
  const slippageIssue = getSlippageIssue(slippage)
  const deadlineValid = isDeadlineValid(deadlineText)
  const slippageBps = Math.round(slippage * 100)
  // Onchain execution. Every listed pair is routable: uAsset↔meme directly, a reserve↔meme
  // through the PSM in the same batch. Everything resolves through the wallet provider: verse
  // registry → pool key → quote → allowance → session batch. No page prop threading: verseId
  // comes from the route.
  const verseIdValid = verseId != null
  const pairExecutable = !stableSide.unavailable && !memeSide.unavailable
  // A reserve selection keeps the pool leg on memecoin↔uAsset and bridges the difference
  // through the PSM; the quote layer needs to know which side it is pricing.
  const stableToken = stableIsReserve
    ? ({ kind: 'reserve', address: stableSide.id as Hex } as const)
    : ({ kind: 'uasset' } as const)
  const executionReady =
    realMode &&
    connected &&
    center.address != null &&
    verseIdValid &&
    pairExecutable
  // Layer 2: build this swap (and measure its fee) while the draft is still. The click on
  // the same draft reuses the product; anything else builds at click time as before.
  const activeProvider = useActiveEip1193Provider()
  const prewarm = useWritePrewarm({
    enabled:
      executionReady &&
      valid &&
      !amountGate.blocked &&
      !aboveSwapLimit &&
      slippageIssue == null &&
      deadlineValid &&
      !arming &&
      !resolving &&
      !confirm.preparing &&
      !confirm.open,
    draftKey: `${verseId}:${direction}:${sellToken.symbol}:${buyToken.symbol}:${amount}:${slippageBps}:${deadlineText}`,
    account: center.address as string | null,
    // The spec carries the quote's floors: reuse only inside the quote's own freshness.
    maxAgeMs: 3_000,
    chainId: execChain,
    provider: activeProvider,
    build: async () => {
      const prepared = await prepareSwap()
      if (prepared != null) confirm.prewarm(prepared.spec)
      return prepared
    },
  })
  const live = useSwapLiveQuote({
    // A dust amount has no request to quote (the context resolves to null): disarming keeps
    // the card off its pending spinner and stops the 10s retry loop for a request that can
    // never succeed.
    active: executionReady && valid && !aboveSwapLimit,
    eoa: center.address as Hex | null,
    chainId: execChain,
    verseId,
    direction,
    memeTokenId: memeId,
    uAssetSymbol,
    stableToken,
    amount,
  })
  // The output is the executable quote or nothing. Spot × input is never echoed as a fill:
  // it ignores pool depth (a large input extrapolates to orders of magnitude more tokens than
  // the pool holds), so a card without a usable quote shows the slot empty — pending while the
  // request is in flight, '--' once the read failed — never a fabricated amount.
  const liveQuote = live.value
  const liveUsable = executionReady && liveQuote != null && liveQuote.amount === amount
  const quotePending = executionReady && valid && !aboveSwapLimit && !liveUsable && !live.failed
  const quoteUnavailable = executionReady && valid && !liveUsable && live.failed
  const liveOutDisplay = liveUsable ? cardOutOf(liveQuote) : null
  // The buy side floors on the CARD's output token; a reserve leg's output decimals differ
  // from the pool leg's, so the quote carries both.
  const cardOutDecimals = liveQuote?.cardDecimalsOut ?? 18
  const liveMinReceived =
    liveUsable && liveQuote && slippageIssue == null
      ? `${fmtTokenAmount(toDisplay(minOutOf(liveQuote.out, slippageBps), cardOutDecimals), locale)} ${buyToken.symbol}`
      : null
  // Impact measures the executable quote against the pool spot captured in the SAME quote
  // pass — never against the page-load reference conversion, whose drift since page load
  // would masquerade as impact. The reference is the spot × input (per-unit spot × total in
  // = total reference); the quote's own fee is subtracted (fee keeps its own row); without a
  // live quote or an unreadable spot there is nothing honest to print.
  const impact =
    liveUsable && liveQuote != null && liveOutDisplay != null
      ? priceImpactOf(spotReferenceOf(liveQuote.spotOutPerIn, Number(liveQuote.amount)), liveOutDisplay, liveQuote.feeBps)
      : null
  const impactToneNow = impactTone(impact)
  // Uniswap's readout: fixed two decimals, and a positive impact that rounds to 0.00 shows
  // "<0.01%" instead of a bare zero — the row must never read as "no measurement".
  let impactText: string | null = null
  if (impact != null) {
    impactText = formatPercent(impact * 100, locale, 2)
    if (impact > 0 && impactText === '0.00') impactText = '<0.01'
  }
  // Fee rate = one row for the whole transaction, as a percentage of the card's input token.
  // The router fee comes from the same quoteSwap / quoteSwapWithReferrer preview execution runs
  // (already net of any active referral discount); on a reserve leg the PSM face-value fee rides
  // along (already converted by the quote layer). Without a live quote there is no honest rate
  // to print (dynamic fee → '--' slot).
  const feeBpsTotal =
    liveUsable && liveQuote != null
      ? swapFeeBps({ quote: liveQuote, cardInBase: toBaseUnits(amount, liveQuote.cardDecimalsIn) })
      : null
  const swapFeeText =
    feeBpsTotal != null ? `${formatPercent(feeBpsTotal / 100, locale, 2)}%` : null
  const swapFeeTip = formatSwapFeeTip({
    locale,
    memeTokenId: memeId,
    launchFeeWindow,
    openingDecayActive,
    copy,
  })

  type SwapPrepared = { spec: WriteSpec; snapshot: SwapSnapshot }

  /**
   * Reads + batch assembly for one swap draft. No chain alignment and no UI state: the
   * click calls it after aligning the wallet, the background prewarm calls it while the
   * user is still typing. Returns null when the draft cannot be built (the click reports
   * the failure; a prewarm stays quiet).
   */
  async function prepareSwap(quoted?: SwapQuoteValue): Promise<SwapPrepared | null> {
    const eoa = center.address as Hex | null
    if (!eoa || verseId == null || !deadlineValid) return null
    const chainId = execChain
    // Static halves (session, pool key, decimals, PT address) come from the shared caches
    // the live quote layer warmed; the click adds only the allowance read beside a
    // cache-checked quote refresh, both in parallel.
    const ctx = await resolveSwapQuoteContext({
      eoa,
      chainId,
      verseId,
      direction,
      memeTokenId: memeId,
      uAssetSymbol,
      stableToken,
      amount,
    })
    if (!ctx) return null
    // Three execution shapes share one quote pipeline:
    //  - uAsset leg: approve the pool input, swap exact-in.
    //  - reserve buy (reserve → mint uAsset → memecoin): approve the reserve to the PSM, mint
    //    (deterministic par output), approve that exact uAsset to the router, then the same
    //    exact-in swap inside the session window.
    //  - reserve sell (memecoin → uAsset → redeem): the router's swapExactInToReserve does
    //    both legs in one call, so the batch is one approval plus one router action.
    const reserve = ctx.reserve
    const isBuy = reserve != null && ctx.tokenIn === reserve.uAsset
    const [quote, allowances] = await Promise.all([
      quoted ?? quoteForContext(ctx, eoa),
      readAllowances(ctx.reader, eoa, swapApprovalLegs(ctx)),
    ])
    const minOut = minOutOf(quote.out, slippageBps)
    const deadlineSecs = deadlineSeconds(deadlineText)
    const hookData = ctx.referrerHint ? encodeReferralHookData(ctx.referrerHint) : undefined
    const plan = buildSwapPlan({
      ctx,
      minOut,
      minUAssetOut:
        reserve != null && !isBuy && quote.psm != null
          ? minOutOf(quote.psm.uAssetAmount, slippageBps)
          : 0n,
      amountIn: ctx.amountIn,
      uAssetIn: quote.psm?.uAssetAmount ?? 0n,
      deadline: deadlineSecs,
      eoa,
      allowances,
      ...(hookData ? { hookData } : {}),
    })
    const { calls, calldata: batch } = buildSessionWrite({
      hook: ctx.hook,
      action: plan.action,
      ...(plan.approvals.length === 1 ? { approval: plan.approvals[0] } : {}),
      ...(plan.approvals.length > 1 ? { approvals: plan.approvals } : {}),
      ...(plan.preActions.length > 0 ? { preActions: plan.preActions } : {}),
      swapSession: true,
    })
    const feePercent = `${formatPercent(swapFeeBps({ quote, cardInBase: ctx.amountIn }) / 100, locale, 2)}%`
    const spec: WriteSpec = {
      review: {
        chainId,
        account: eoa,
        targetContract: plan.target,
        functionName: plan.functionName,
        inputs: `${formatUnits(ctx.amountIn, ctx.cardDecimalsIn)} ${sellToken.symbol}`,
        minOutput: `${formatUnits(minOut, ctx.cardDecimalsOut)} ${buyToken.symbol}`,
        fee: feePercent,
        gasPayer: eoa,
        // The 7702 session batch folds the exact-amount approval into the signed bundle —
        // no separate approval step exists to surface.
        authorizationChange: '—',
        estimatedGas: '—',
        nativeBalance: '—',
      },
      kernel: ctx.kernel,
      expectedChainId: chainId,
      batchCallData: batch,
      calls,
      quoteId: quote.key,
      minOutput: minOut.toString(),
      slippageBps,
      deadline: Number(deadlineSecs),
      manifestVersion: ctx.manifestVersion,
      crossChain: false,
      writeScope: { kind: 'verse', chainId, verseId },
    }
    const legOf = (raw: bigint, decimals: number, symbol: string): SwapLeg => ({
      amount: fmtTokenAmount(toDisplay(raw, decimals), locale),
      symbol,
    })
    // Echo streams price each leg off the receipt's own Transfers. On a reserve card the
    // CARD leg is the reserve token while the pool leg runs memecoin↔uAsset: buying pays
    // the reserve out and receives the pool's meme side; selling receives the reserve.
    const payToken = isBuy && reserve != null ? reserve.reserveToken : ctx.tokenIn
    const receiveToken = reserve != null && !isBuy ? reserve.reserveToken : ctx.tokenOut
    const snapshot: SwapSnapshot = {
      pay: {
        ...legOf(ctx.amountIn, ctx.cardDecimalsIn, sellToken.symbol),
        echo: { eoa, token: payToken, side: 'out', decimals: ctx.cardDecimalsIn },
      },
      receive: {
        ...legOf(quote.out, ctx.cardDecimalsOut, buyToken.symbol),
        echo: { eoa, token: receiveToken, side: 'in', decimals: ctx.cardDecimalsOut },
      },
      minReceived: legOf(minOut, ctx.cardDecimalsOut, buyToken.symbol),
      feePercent,
    }
    return { spec, snapshot }
  }

  async function startSwap(resolvePrepared?: () => Promise<SwapPrepared | null>): Promise<void> {
    if (!executionReady || !valid || amountGate.blocked || aboveSwapLimit || slippageIssue != null || !deadlineValid || resolving) return
    const eoa = center.address as Hex | null
    if (!eoa || verseId == null) return
    const chainId = execChain
    setResolving(true)
    setResolveFailed(false)
    try {
      // Submission-time alignment: the wallet silently moves to the view chain first.
      if (!(await ensureExecutionChain(execChain))) {
        setResolveFailed(true)
        return
      }
      // A spec prewarmed while the draft was still is used as-is; anything else is built
      // now (Layer 1 behaviour).
      // The product is resolved only after this alignment (a cold build must read the
      // chain the send executes on) and is accepted only for the same payer.
      const supplied = resolvePrepared ? await resolvePrepared() : null
      const usable =
        supplied != null && specMatches({ spec: supplied.spec, chainId, account: eoa, verseId })
      const ready = usable ? supplied : await prepareSwap()
      if (ready == null) {
        setResolveFailed(true)
        return
      }
      // The receipt's echo legs are the click-time deal: they must describe THIS spec.
      setSnapshot(ready.snapshot)
      // Embedded: stages the review (fee quote lands inside it). External: executes straight
      // into the wallet's own confirmation.
      // Never sign the quote the window opened with: re-check at Confirm. A moved market
      // stages a spec built from the fresh quote and asks for one more confirmation.
      await confirm.request(ready.spec, {
        revalidate: async () => {
          const ctx = await resolveSwapQuoteContext({
            eoa,
            chainId,
            verseId,
            direction,
            memeTokenId: memeId,
            uAssetSymbol,
            stableToken,
            amount,
          })
          if (!ctx) throw new Error('outrun: swap quote context missing')
          const fresh = await fetchSwapQuote(ctx, eoa)
          if (minOutOf(fresh.out, slippageBps) >= BigInt(ready.spec.minOutput)) return null
          const next = await prepareSwap(fresh)
          if (!next) throw new Error('outrun: swap price refresh failed')
          setSnapshot(next.snapshot)
          return next.spec
        },
      })
    } catch (error) {
      // Dev-only: the UI collapses every prepare failure into one generic line.
      if (process.env.NODE_ENV !== 'production') {
        console.error('[swap] prepare failed', error)
      }
      setResolveFailed(true)
    } finally {
      // Every exit releases the busy button — an alignment refusal must never leave
      // `resolving` stuck.
      setResolving(false)
    }
  }

  // USD conversion: each side's uAsset price × uAssetUsd. The pool-side price rides the
  // quote's own spot read — same pass as the output — so pool drift since page load cannot
  // masquerade as gain or loss in the echo (spotOutPerIn is the pool leg's out-per-in: the
  // meme-side price when selling, its reciprocal when buying). Both echoes need that quote
  // pass: a snapshot price × typed amount is the same linear extrapolation the output slot
  // refuses, so without a live quote there is no USD echo at all. The stable side is the PSM
  // par (1:1 face value), never a pool price.
  // display formatting goes through global/amount-format (fmtUsd/fmtTokenAmount) — raw float
  // products carry precision noise
  const livePoolPrice =
    liveUsable && liveQuote != null && liveQuote.spotOutPerIn != null && liveQuote.spotOutPerIn > 0
      ? direction === 'stable-to-meme'
        ? 1 / liveQuote.spotOutPerIn
        : liveQuote.spotOutPerIn
      : null
  const sellEchoPrice =
    direction === 'meme-to-stable' ? livePoolPrice : sellPrice
  const buyEchoPrice =
    direction === 'stable-to-meme' ? livePoolPrice : buyPrice
  const sellUsd =
    uAssetUsd == null || !valid || livePoolPrice == null || sellEchoPrice == null
      ? null
      : fmtUsd(parsed * sellEchoPrice * uAssetUsd, locale)
  const buyUsd =
    uAssetUsd == null || liveOutDisplay == null || buyEchoPrice == null
      ? null
      : fmtUsd(liveOutDisplay * buyEchoPrice * uAssetUsd, locale)
  // Rate row: the executable quote's own price (received ÷ input — fee and impact included,
  // recomputed as quotes move); the reference pair prices only the no-quote states. Either
  // side unknown → '--' slot. The input-side token sits on the left by default (1 sell ≈ N
  // buy — follows the direction flip); reversible via the flip button. No route row:
  // execution paths are this verse's own pools.
  const executionRate = liveUsable && liveOutDisplay != null && valid ? liveOutDisplay / parsed : null
  // The per-unit spot prices the Rate row whenever no executable quote is on screen: it is a
  // unit price, never multiplied by the typed amount.
  const rateValue = executionRate ?? pairRate
  const rateReady = rateValue != null && rateValue > 0

  // CTA state machine: the button itself states why it cannot fire (market convention; the
  // dead silent-disabled swap button is gone). Disconnected/wrong-chain states live in
  // DialogCta's own branches. `busy` is the click's own chain reads: the button keeps its lit
  // skin and says it is preparing, instead of greying out like an unusable form.
  const cta: { label: string; disabled: boolean; busy?: boolean } = !valid
    ? { label: copy.swapEnterAmount, disabled: true }
    : aboveSwapLimit
      ? { label: copy.swapAmountTooLarge, disabled: true }
      : overBalance
      ? { label: fillTemplate(copy.swapInsufficientBalance, { symbol: sellToken.symbol }), disabled: true }
      : realMode && amountGate.balanceUnknown
        ? { label: copy.swapBalanceUnavailable, disabled: true }
        : slippageIssue != null
          ? { label: copy.swapInvalidSlippage, disabled: true }
          : !deadlineValid
            ? { label: copy.deadlineWholeMinutes, disabled: true }
            : realMode && !pairExecutable
            ? { label: copy.swapPairUnavailable, disabled: true }
            : resolving || arming
              ? { label: copy.swapAction, disabled: true, busy: true }
              : quotePending
                ? { label: copy.swapFetchingQuote, disabled: true }
                : quoteUnavailable
                  ? { label: copy.swapQuoteUnavailable, disabled: true }
                  : confirm.preparing
                    ? { label: copy.swapAction, disabled: true, busy: true }
                    : tx.running || confirm.open
                      ? { label: copy.swapAction, disabled: true }
                      : realMode
                        ? impactToneNow === 'danger'
                          ? { label: copy.swapHighImpact, disabled: true }
                          : { label: copy.swapAction, disabled: false }
                        : { label: copy.swapAction, disabled: true }

  const confirmReview: ConfirmReview = snapshot
    ? {
        kind: 'exchange',
        input: [
          { label: copy.flashYouPay, amount: snapshot.pay.amount, symbol: snapshot.pay.symbol },
        ],
        output: [
          {
            label: copy.mintYouReceive,
            amount: snapshot.receive.amount,
            symbol: snapshot.receive.symbol,
          },
        ],
        min: {
          label: copy.minReceived,
          value: `${snapshot.minReceived.amount} ${snapshot.minReceived.symbol}`,
        },
        rows: [{ label: copy.swapFee, value: snapshot.feePercent }],
      }
    : { kind: 'custom', content: null }

  return (
    <section className="swap-panel ax-glow-card" aria-labelledby="swap-title">
      <div className="swap-panel__head">
        <h2 id="swap-title">{copy.swapTitle}</h2>
        {/* Industry convention: ghost icon gear + popover settings layer (the sole
            implementation=SwapSettings; Esc/outside-click close and focus
            return to the trigger are built into Popover) */}
        <SwapSettings
          locale={locale}
          settingsLabel={copy.settingsTitle}
          slippageTip={copy.slippageTip}
          slippageValue={slippageText}
          onSlippageValue={setSlippageText}
          deadline={{ tip: copy.deadlineTip, value: deadlineText, onValue: setDeadlineText }}
        />
      </div>
      <div className="swap-panel__field">
        <div className="swap-panel__field-head">
          <span>{copy.swapPay}</span>
          <span className="swap-panel__balance">
            {copy.balance}:{' '}
            {sellExact != null ? (
              <span data-numeric>{fmtTokenAmountExact(sellExact.base, sellExact.decimals, locale)}</span>
            ) : sellBalance != null ? (
              <span data-numeric>{formatAmount(sellBalance, locale)}</span>
            ) : (
              '--'
            )}
            <button
              type="button"
              className="swap-panel__max"
              disabled={sellExact != null ? sellExact.base === 0n : sellBalance == null || sellBalance <= 0}
              onClick={() =>
                setAmount(
                  sellExact != null
                    ? trimFractionZeros(formatUnits(sellExact.base, sellExact.decimals))
                    : amountToInputString(sellBalance ?? 0),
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
            value={amount}
            maxLength={AMOUNT_MAX_CHARS}
            onChange={(event) => setAmount(sanitizeAmount(event.target.value))}
            aria-label={`${copy.swapPay} ${sellToken.symbol}`}
            aria-invalid={overBalance || undefined}
          />
          <SwapTokenSelectDialog
            locale={locale}
            selectedId={sellToken.id}
            options={direction === 'stable-to-meme' ? stableOptions : memeOptions}
            unavailableNote={copy.swapPairUnavailable}
            onSelect={(id) => {
              if (direction === 'stable-to-meme') setStableId(id)
              else setMemeId(id as MemeTokenId)
            }}
          />
        </div>
        {sellUsd != null ? <span className="swap-panel__field-usd">≈ ${sellUsd}</span> : null}
      </div>
      <button
        type="button"
        className="swap-panel__flip"
        onClick={() => setDirection(direction === 'stable-to-meme' ? 'meme-to-stable' : 'stable-to-meme')}
        aria-label={`${sellToken.symbol} ⇄ ${buyToken.symbol}`}
      >
        <ArrowUpDown aria-hidden="true" size={18} />
      </button>
      <div className="swap-panel__field" role="group" aria-labelledby={buyLabelId}>
        <div className="swap-panel__field-head">
          <span id={buyLabelId}>{copy.swapReceive}</span>
          <span>
            {copy.balance}:{' '}
            {buyToken.exact != null ? (
              <span data-numeric>{fmtTokenAmountExact(buyToken.exact.base, buyToken.exact.decimals, locale)}</span>
            ) : buyBalance != null ? (
              <span data-numeric>{formatAmount(buyBalance, locale)}</span>
            ) : (
              '--'
            )}
          </span>
        </div>
        <div className="swap-panel__field-row">
          <output
            className="swap-panel__output numeric-input"
            data-numeric
            aria-busy={quotePending || undefined}
            aria-label={`${copy.swapReceive} ${buyToken.symbol}`}
          >
            {/* Empty input keeps the card's resting 0.00; any typed amount without a usable
                quote is an unknown output ('--'), never a linear estimate. */}
            {liveOutDisplay != null ? fmtTokenAmount(liveOutDisplay, locale) : amount.trim() === '' ? '0.00' : '--'}
            {quotePending ? <span className="swap-panel__pending-spinner" aria-hidden="true" /> : null}
          </output>
          <SwapTokenSelectDialog
            locale={locale}
            selectedId={buyToken.id}
            options={direction === 'stable-to-meme' ? memeOptions : stableOptions}
            unavailableNote={copy.swapPairUnavailable}
            onSelect={(id) => {
              if (direction === 'stable-to-meme') setMemeId(id as MemeTokenId)
              else setStableId(id)
            }}
          />
        </div>
        {buyUsd != null ? <span className="swap-panel__field-usd">≈ ${buyUsd}</span> : null}
      </div>
      <dl className="swap-panel__details">
        <div>
          <dt>{copy.swapRate}</dt>
          <dd className="swap-panel__rate">
            <span data-numeric>
              {rateReady
                ? rateInverted
                  ? `1 ${buyToken.symbol} ≈ ${fmtTokenAmount(1 / (rateValue as number), locale)} ${sellToken.symbol}`
                  : `1 ${sellToken.symbol} ≈ ${fmtTokenAmount(rateValue as number, locale)} ${buyToken.symbol}`
                : '--'}
            </span>
            <button
              type="button"
              className="swap-panel__rate-flip"
              onClick={() => setRateInverted((v) => !v)}
              disabled={!rateReady}
              aria-label={copy.swapRateFlip}
            >
              <ArrowLeftRight aria-hidden="true" size={12} />
            </button>
          </dd>
        </div>
        <div>
          <dt>{copy.priceImpact}</dt>
          <dd>
            {impactText != null ? (
              <span data-numeric data-tone={impactToneNow ?? undefined}>
                {impactText}%
              </span>
            ) : (
              '--'
            )}
          </dd>
        </div>
        <div>
          <dt>{copy.minReceived}</dt>
          <dd data-numeric>{liveMinReceived ?? '--'}</dd>
        </div>
        <div>
          <dt>
            {copy.swapFee}
            <InfoTip text={swapFeeTip} />
          </dt>
          <dd data-numeric>{swapFeeText ?? '--'}</dd>
        </div>
      </dl>
      <DialogCta
        locale={locale}
        connected={connected}
        onConnect={toggle}
        onAction={() => {
          if (arming || resolving) return
          setArming(true)
          void (async () => {
            try {
              // A prewarmed spec for this draft and chain is used as-is; anything else is
              // built now inside startSwap(). A failed prewarm never blocks the click.
              // Resolved after startSwap aligned the wallet: a cold build must read the
              // chain the send executes on.
              await startSwap(() => prewarm.resolve())
            } finally {
              setArming(false)
            }
          })()
        }}
        label={cta.label}
        disabled={cta.disabled}
        busy={cta.busy}
        connectLabel={copy.swapCta}
      />
      {resolveFailed ? (
        <FieldError>{common.degrade.errorBody}</FieldError>
      ) : null}
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.swapConfirmTitle}
        confirmLabel={copy.swapConfirmTitle}
        review={confirmReview}
      />
      {/* Feedback pair (dialog stacking discipline): progress = its own button-less dialog
          stacked on the confirm dialog (always second-to-last); confirmed yields to the
          generic receipt dialog, the last one. Receipt legs read the click-time snapshot
          (the form's amount clears on landing). */}
      <TxProgressDialog
        locale={locale}
        title={copy.swapConfirmTitle}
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
        title={copy.swapDoneTitle}
        lead={copy.swapDoneLead}
        accent={copy.swapDoneAccent}
        rows={
          snapshot
            ? swapReceiptRows(snapshot, { pay: copy.flashYouPay, receive: copy.swapReceived })
            : []
        }
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        receiptLogs={receipt?.logs ?? null}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          // The hook already clears the staged spec on confirmed; this covers a receipt
          // dismissed without a confirmation transition (defensive).
          if (!next) confirm.reset()
        }}
      />
    </section>
  )
}
