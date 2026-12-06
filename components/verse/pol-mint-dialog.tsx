'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { ArrowDown, ArrowLeftRight } from 'lucide-react'

import type { Locale, PolPosition, Verse } from '@/lib/data/site-data'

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
import { readAllowances, readLiquidityQuote } from '@/lib/web3/execution-reads'
import { getTokenDecimals, getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOn } from '../global/use-verse-session-prefetch'
import { specMatches, useWritePrewarm, type PrewarmBuildCaller } from '../global/write-prewarm'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import {
  approvalCall,
  buildSessionWrite,
  mintPolCall,
} from '@/lib/web3/session-actions'
import { useParams } from 'next/navigation'
import { formatUnits, type Hex } from 'viem'
import { toBaseUnits } from '@/lib/web3/base-units'
import { mintPolEstimateFromPrice, mintPolTargetFromQuote } from '@/lib/web3/mint-pol'
import { SwapSettings } from '../global/swap-settings'
import { formatAmount } from '../global/signal-ui'
import { AMOUNT_MAX_CHARS, amountToInputString, derivedAmountToInputString, sanitizeAmount, trimFractionZeros, typedAmountPositive } from '../global/amount-input'
import { fmtTokenAmount, fmtTokenAmountExact, fmtUsd } from '../global/amount-format'
import { getSlippageIssue, slippageToNumber } from '../global/slippage-input'
import { parseVerseIdParam } from '../global/routes'
import { useVerseExecChain } from './view-exec-chain'
import { usePoolMintQuote } from './pool-mint-quote'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

/**
 * Mint POL dialog (functional structure mirrors a dual-token supply
 * dialog, visuals adapted to this site's brand). Mechanism: uAsset + memecoin supplied at the
 * main-pool ratio, POL minted 1:1 against the amount actually added to the pool
 * (mintPOLToken carries both sides' desired/min +
 * deadline; POL:main-pool LP=1:1).
 * Output estimate: the uAsset leg per POL at the main-pool price (sqrt(price) at 18 decimals),
 * not `uAssetPerPol` — that field is the PT backing ratio recorded once at settlement and only
 * equals the current conversion at the settlement price.
 * Submitted target: the router's quote at click time (`quoteExactAmountsForLiquidity`), so the
 * exact-mode mint can never ask for more than the typed budgets after the pool moves; meta copy
 * such as "illustrative" or "reads on-chain values" never enters the UI — no disclaimers needed.
 * The CTA arms the real pipeline (disconnected=Connect Wallet clickable to toggle connection;
 * connected=Mint runs prepare → Type-4 / wallet_sendCalls).
 */
export function PolMintDialog({
  locale,
  verse,
  pol,
  price,
  uAssetUsd,
}: {
  locale: Locale
  verse: Verse
  pol: PolPosition
  /** Main-pool price: 1 memecoin = price uAsset (derived from the sample candle close); null=no sample */
  price: number | null
  /** uAsset USD sample price; null=hide the USD conversion row */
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
  // Receipt legs snapshotted at the click (both input fields clear on landing).
  const [mintRows, setMintRows] = useState<TxSuccessRow[]>([])
  const params = useParams()
  const rawVerseId = params?.verseId
  const verseId = parseVerseIdParam(rawVerseId)
  const [memeAmount, setMemeAmount] = useState('')
  const [open, setOpen] = useState(false)
  // Opening the dialog is the use that warms the write's session static half (never page
  // mount: a reader-only visit costs no read); the click then lands on a warm cache.
  useVerseSessionPrefetchOn(open, {
    chainId: execChain,
    verseId: verseId != null ? BigInt(verseId) : null,
  })
  const receiveLabelId = useId()
  const [uAmount, setUAmount] = useState('')
  // The settings-layer controlled value is stored as a string and shown verbatim
  // (keep the trailing dot instead of swallowing it, inline error for non-whole minutes),
  // numeric derivation goes through slippageToNumber
  const [slippageText, setSlippageText] = useState('0.5')
  const [deadlineText, setDeadlineText] = useState('10')
  const [rateInverted, setRateInverted] = useState(false)
  // Which field the user typed last: the live ratio refresh re-derives the OTHER side only.
  const lastEdited = useRef<'meme' | 'u' | null>(null)
  const memeRef = useRef(memeAmount)
  const uRef = useRef(uAmount)
  memeRef.current = memeAmount
  uRef.current = uAmount
  const [resolving, setResolving] = useState(false)
  // Locks the CTA while the click resolves the prewarmed spec (before startMintReview locks it).
  const [arming, setArming] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  useClearOnConfirmed(tx.display, () => {
    setMemeAmount('')
    setUAmount('')
  })

  // Wallet-provider balances: fills the supply-side Balance rows the SSR leaves
  // slotted; re-reads when a mint confirms here. Unconnected renders keep the SSR samples.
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
    uAssetSymbol: verse.raiseAsset ?? undefined,
    chainId: verse.chainId,
    refreshKey: settleTick,
  })
  const myMemecoinLive = live?.memecoin ?? pol.myMemecoin
  const myUAssetLive = live?.uAsset ?? pol.myUAsset
  const myPolLive = live?.pol ?? pol.myPol
  // Exact wallet reads win over the float aliases whenever the probe landed (float64 can
  // round a real balance upward — a Max prefill re-parsed from it would trip the gate)
  const memeExact = live?.exact.memecoin ?? null
  const uExact = live?.exact.uAsset ?? null

  const polSymbol = `POL-${verse.symbol}`
  const memeVal = Number(memeAmount)
  const uVal = Number(uAmount)
  const valid = typedAmountPositive(memeAmount, memeExact) && typedAmountPositive(uAmount, uExact)
  // A null balance (accountless slot) never triggers the over error row — the chain enforces
  // real holdings at execution. The submit gate is separately fail-closed: both reads missing
  // on a leg (probe not landed/failed, no sample) leaves the amount unverifiable, and the
  // early-exit/CTA below stay closed — submitting would only revert on-chain for gas.
  const memeOver =
    memeExact != null
      ? Number.isFinite(memeVal) && toBaseUnits(memeAmount, memeExact.decimals) > memeExact.base
      : myMemecoinLive != null && memeVal > myMemecoinLive
  const uOver =
    uExact != null
      ? Number.isFinite(uVal) && toBaseUnits(uAmount, uExact.decimals) > uExact.base
      : myUAssetLive != null && uVal > myUAssetLive
  const memeUnknown = memeExact == null && myMemecoinLive == null
  const uUnknown = uExact == null && myUAssetLive == null
  // POL output = the uAsset side ÷ the uAsset leg per POL at the current main-pool price.
  // uAssetPerPol would only hold at the settlement price and overstates the mint afterwards.
  // Estimate-lane decimals for the probe-absent/sample lane only (the probe fails closed on
  // core legs, and the write path re-reads exact decimals at execution); 18 is sample parity,
  // not a protocol invariant — uAsset calibration is operational (arbitrary decimals allowed).
  const uAssetDecimals = uExact?.decimals ?? 18
  const memecoinDecimals = memeExact?.decimals ?? 18
  // The page `price` is a snapshot; the launcher quotes the pool's exact composition at
  // execution. Read it live while the dialog is open so the linked side, the POL estimate
  // and the confirm all describe the same settlement.
  const liveMint = usePoolMintQuote({
    verseId,
    chainId: execChain,
    enabled: open,
  })
  const livePrice = liveMint.quote?.ratio ?? price
  // The live ratio moves while the dialog sits open; re-derive the side the user did not
  // type so the displayed pair never drifts from the price execution will use.
  useEffect(() => {
    if (livePrice == null || livePrice <= 0) return
    const meme = Number(memeRef.current)
    const u = Number(uRef.current)
    if (lastEdited.current === 'meme' && Number.isFinite(meme) && meme > 0) {
      setUAmount(derivedAmountToInputString(meme * livePrice, uAssetDecimals))
    } else if (lastEdited.current === 'u' && Number.isFinite(u) && u > 0) {
      setMemeAmount(derivedAmountToInputString(u / livePrice, memecoinDecimals))
    }
  }, [livePrice, uAssetDecimals, memecoinDecimals])
  const livePolOut =
    valid && liveMint.quote != null
      ? (() => {
          const uRaw = toBaseUnits(uAmount, uAssetDecimals)
          const memeRaw = toBaseUnits(memeAmount, memecoinDecimals)
          const lpFromU = (uRaw * liveMint.quote.reference) / liveMint.quote.quotedUAsset
          const lpFromMeme =
            (memeRaw * liveMint.quote.reference) / liveMint.quote.quotedMemecoin
          const achievable = lpFromU < lpFromMeme ? lpFromU : lpFromMeme
          return Number(achievable) / 10 ** liveMint.quote.polDecimals
        })()
      : null
  const polOut =
    livePolOut ??
    (valid && price != null && price > 0
      ? mintPolEstimateFromPrice({ uAssetAmount: uVal, price, uAssetDecimals, memecoinDecimals })
      : null)
  // Slippage validation (see getSlippageIssue/slippageToNumber in global/slippage-input):
  // while out of bounds, protected-value derivation falls back to the '--' slot
  const slippage = slippageToNumber(slippageText)
  const slippageIssue = getSlippageIssue(slippage)
  const minPol = polOut != null && slippageIssue == null ? polOut * (1 - slippage / 100) : null
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    verseId != null
  // Layer 2: build this mint (and measure its fee) while the draft is still. The click on
  // the same draft reuses the product; anything else builds at click time as before.
  const activeProvider = useActiveEip1193Provider()
  const prewarm = useWritePrewarm({
    enabled:
      open &&
      executionReady &&
      valid &&
      !memeOver &&
      !uOver &&
      !memeUnknown &&
      !uUnknown &&
      slippageIssue == null &&
      !arming &&
      !resolving &&
      !confirm.preparing &&
      !confirm.open,
    draftKey: `${verseId}:${memeAmount}:${uAmount}:${slippage}:${deadlineText}`,
    account: center.address as string | null,
    // The spec carries the pool quote's target: reuse only inside the quote's freshness.
    maxAgeMs: 3_000,
    chainId: execChain,
    provider: activeProvider,
    build: async (caller) => {
      const prepared = await prepareMint(caller)
      if (prepared != null) confirm.prewarm(prepared.spec)
      return prepared
    },
  })

  type MintPrepared = {
    spec: WriteSpec
    rows: TxSuccessRow[]
    usedUAsset: string
    usedMemecoin: string
    /** Exact-mode POL target the batch was built for (the comparison point at Confirm). */
    outBase: bigint
  }

  /**
   * Reads + batch assembly for the current draft. No chain alignment and no form/UI writes:
   * the click calls it after aligning the wallet, the background prewarm calls it while the
   * user is still typing. Returns null when the draft cannot be built (the click reports the
   * failure; a prewarm stays quiet).
   */
  async function prepareMint(caller?: PrewarmBuildCaller): Promise<MintPrepared | null> {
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
    const launcher = session.launcher
    const [memeDecimals, uDecimals, polDecimals] = await Promise.all([
      getTokenDecimals(session.reader, chainId, session.verse.memecoin),
      getTokenDecimals(session.reader, chainId, session.verse.uAsset),
      getTokenDecimals(session.reader, chainId, session.verse.pol),
    ])
    const memeDesired = toBaseUnits(memeAmount, memeDecimals)
    const uDesired = toBaseUnits(uAmount, uDecimals)
    if (memeDesired === 0n || uDesired === 0n) throw new Error('typed amount below one base unit')
    const slippageBps = Math.round(slippage * 100)
    // Exact-mode target from the pool's current composition (the launcher re-quotes it and
    // rejects any budget shortfall); 1 POL of reference liquidity keeps the quote precise.
    // Runs alongside the allowance legs: both must be fresh at the click.
    const router = session.contracts.MemeverseSwapRouter as Hex | undefined
    if (!router) throw new Error('outrun: mint POL router missing')
    const referenceLiquidity = 10n ** BigInt(polDecimals)
    const [quote, [memeAllow, uAllow]] = await Promise.all([
      readLiquidityQuote(
        session.reader,
        router,
        session.verse.uAsset,
        session.verse.memecoin,
        referenceLiquidity,
      ),
      readAllowances(session.reader, eoa, [
        { token: session.verse.memecoin, spender: launcher },
        { token: session.verse.uAsset, spender: launcher },
      ]),
    ])
    const outDesired = mintPolTargetFromQuote({
      uAssetDesired: uDesired,
      memecoinDesired: memeDesired,
      referenceLiquidity,
      quotedUAsset: quote.amountA,
      quotedMemecoin: quote.amountB,
      slippageBps,
    })
    // Execute the ratio-matched budgets behind the target, not the typed over-supply:
    // the launcher pulls `amountIn*Desired`, and a desired-side floor could sit above the
    // amount the exact quote actually uses (the same TooMuchSlippage class Add fixed).
    const usedUAsset =
      (outDesired * quote.amountA + referenceLiquidity - 1n) / referenceLiquidity
    const usedMemecoin =
      (outDesired * quote.amountB + referenceLiquidity - 1n) / referenceLiquidity
    const uMin = (usedUAsset * BigInt(10000 - slippageBps)) / 10000n
    const memeMin = (usedMemecoin * BigInt(10000 - slippageBps)) / 10000n
    const deadlineSecs = BigInt(Math.floor(Date.now() / 1000) + (Number(deadlineText) || 10) * 60)
    const approvals = [
      ...(memeAllow < usedMemecoin
        ? [approvalCall(session.verse.memecoin, launcher, usedMemecoin)]
        : []),
      ...(uAllow < usedUAsset
        ? [approvalCall(session.verse.uAsset, launcher, usedUAsset)]
        : []),
    ]
    const action = mintPolCall(launcher, {
      verseId: BigInt(verseId),
      amountInUAssetDesired: usedUAsset,
      amountInMemecoinDesired: usedMemecoin,
      amountInUAssetMin: uMin,
      amountInMemecoinMin: memeMin,
      amountOutDesired: outDesired,
      deadline: deadlineSecs,
    })
    const { calls, calldata: batch } = buildSessionWrite({
      hook: session.hook,
      approvals,
      action,
    })
    const spec: WriteSpec = {
      review: {
        chainId,
        account: eoa,
        targetContract: launcher,
        functionName: 'mintPOLToken',
        inputs: `${formatUnits(usedMemecoin, memeDecimals)} ${verse.symbol} + ${formatUnits(usedUAsset, uDecimals)} ${verse.raiseAsset ?? ''}`,
        minOutput: outDesired > 0n ? `${formatUnits(outDesired, polDecimals)} ${polSymbol}` : '—',
        fee: '—',
        gasPayer: eoa,
        authorizationChange:
          approvals.length > 0 ? `${verse.symbol} + ${verse.raiseAsset ?? ''}` : '—',
        // 审阅面板不渲染 gas 字段（网络费行来自 useGasQuote），点击链路不预估
        estimatedGas: '—',
        nativeBalance: '—',
      },
      kernel: session.kernel,
      expectedChainId: chainId,
      batchCallData: batch,
      calls,
      quoteId: `mint:${verseId}:${usedMemecoin}:${usedUAsset}`,
      minOutput: outDesired.toString(),
      slippageBps,
      deadline: Number(deadlineSecs),
      manifestVersion: session.manifestVersion,
      crossChain: false,
      writeScope: { kind: 'verse', chainId, verseId },
    }
    // Receipt legs snapshotted at the click (both input fields clear on landing); the
    // received leg is the quoted exact-mode target, not the form's price-derived estimate.
    const quotedOut = outDesired > 0n ? Number(formatUnits(outDesired, polDecimals)) : null
    const rows: TxSuccessRow[] = [
      {
        label: common.txYouSupplied,
        value: fmtTokenAmount(Number(formatUnits(usedMemecoin, memeDecimals)), locale),
        symbol: verse.symbol,
        echo: { eoa, token: session.verse.memecoin, side: 'out' as const, decimals: memeDecimals },
      },
      {
        label: common.txYouSupplied,
        value: fmtTokenAmount(Number(formatUnits(usedUAsset, uDecimals)), locale),
        symbol: verse.raiseAsset ?? undefined,
        echo: { eoa, token: session.verse.uAsset, side: 'out' as const, decimals: uDecimals },
      },
      ...(quotedOut != null
        ? [
            {
              label: common.txReceived,
              value: `≈ ${fmtTokenAmount(quotedOut, locale)}`,
              symbol: polSymbol,
              echo: { eoa, token: session.verse.pol, side: 'in' as const, decimals: polDecimals },
            },
          ]
        : []),
    ]
    return {
      spec,
      rows,
      usedUAsset: trimFractionZeros(formatUnits(usedUAsset, uDecimals)),
      usedMemecoin: trimFractionZeros(formatUnits(usedMemecoin, memeDecimals)),
      outBase: outDesired,
    }
  }

  async function startMintReview(
    resolvePrepared?: (caller?: PrewarmBuildCaller) => Promise<MintPrepared | null>,
  ): Promise<void> {
    if (!executionReady || !valid || memeOver || uOver || memeUnknown || uUnknown || slippageIssue != null || resolving) return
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
      const ready = usable ? supplied : await prepareMint({ aligned: true })
      if (ready == null) {
        setResolveFailed(true)
        return
      }
      // The form shows the ratio-matched budgets the batch actually pulls.
      setUAmount(ready.usedUAsset)
      setMemeAmount(ready.usedMemecoin)
      setMintRows(ready.rows)
      // Never sign the pool quote the window opened with: re-price at Confirm. A lower
      // target stages the fresh spec (and its normalized inputs) for one more confirmation.
      await confirm.request(ready.spec, {
        revalidate: async () => {
          const next = await prepareMint()
          if (!next) throw new Error('outrun: mint price refresh failed')
          if (next.outBase >= ready.outBase) return null
          setUAmount(next.usedUAsset)
          setMemeAmount(next.usedMemecoin)
          setMintRows(next.rows)
          return next.spec
        },
      })
    } catch (error) {
      // Dev-only: the UI collapses every prepare failure into one generic line.
      if (process.env.NODE_ENV !== 'production') {
        console.error('[pol-mint] prepare failed', error)
      }
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  // Two-side linkage: both sides equal in value across the main pool's full range;
  // the other side is back-computed at the price ratio. Derived side formats at its own token
  // decimals (derivedAmountToInputString) — a low-priced pair pushes the linked amount below
  // 1e-6, where the Max-prefill formatter's empty string would blank a real figure.
  const onMemeInput = (raw: string) => {
    setMemeAmount(raw)
    lastEdited.current = 'meme'
    const value = Number(raw)
    setUAmount(
      livePrice != null && livePrice > 0 && value > 0
        ? derivedAmountToInputString(value * livePrice, uAssetDecimals)
        : '',
    )
  }
  const onUInput = (raw: string) => {
    setUAmount(raw)
    lastEdited.current = 'u'
    const value = Number(raw)
    setMemeAmount(
      livePrice != null && livePrice > 0 && value > 0
        ? derivedAmountToInputString(value / livePrice, memecoinDecimals)
        : '',
    )
  }

  // display formatting goes through global/amount-format (fmtUsd/fmtTokenAmount) — raw float
  // products carry precision noise
  const memeUsd =
    uAssetUsd == null || !valid || livePrice == null || livePrice <= 0
      ? null
      : fmtUsd(memeVal * livePrice * uAssetUsd, locale)
  const uUsd = uAssetUsd == null || !valid ? null : fmtUsd(uVal * uAssetUsd, locale)

  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [
      {
        label: common.txYouSupplied,
        amount: fmtTokenAmount(Number(memeAmount), locale),
        symbol: verse.symbol,
      },
      {
        label: common.txYouSupplied,
        amount: fmtTokenAmount(Number(uAmount), locale),
        symbol: verse.raiseAsset ?? '',
      },
    ],
    output: [
      {
        label: common.txReceived,
        amount: polOut != null ? `≈ ${fmtTokenAmount(polOut, locale)}` : '—',
        symbol: polSymbol,
      },
    ],
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
      {/* data-slot pinned back to button: base-ui Trigger's render merge overwrites the rendered
          element's data-slot, while the theme bridge (skins like the tab area's "cyan console")
          matches on [data-slot='button'] — without pinning it back the skin diverges from the
          Redeem/Split buttons in the same row */}
      <DialogTrigger data-slot="button" render={<Button variant="outline" size="sm" />}>
        {copy.mintPol}
      </DialogTrigger>
      <ActionDialogShell
        title={copy.mintDialogTitle}
        closeLabel={common.close}
        toolbar={
          <SwapSettings
            locale={locale}
            settingsLabel={copy.mintSettingsTitle}
            slippageTip={copy.mintSlippageTip}
            slippageValue={slippageText}
            onSlippageValue={setSlippageText}
            deadline={{ tip: copy.mintDeadlineTip, value: deadlineText, onValue: setDeadlineText }}
          />
        }
      >

          <span className="pol-mint__label">{copy.mintSupply}</span>
          <div className="swap-panel__field">
            <div className="swap-panel__field-head">
              <span>{verse.symbol || copy.mintSideMeme}</span>
              <span className="swap-panel__balance">
                {copy.balance}:{' '}
                {memeExact != null ? (
                  <span data-numeric>{fmtTokenAmountExact(memeExact.base, memeExact.decimals, locale)}</span>
                ) : myMemecoinLive != null ? (
                  <span data-numeric>{formatAmount(myMemecoinLive, locale)}</span>
                ) : (
                  '--'
                )}
                <button
                  type="button"
                  className="swap-panel__max"
                  disabled={memeExact != null ? memeExact.base === 0n : myMemecoinLive == null || myMemecoinLive <= 0}
                  onClick={() =>
                    onMemeInput(
                      memeExact != null
                        ? trimFractionZeros(formatUnits(memeExact.base, memeExact.decimals))
                        : amountToInputString(myMemecoinLive ?? 0),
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
                value={memeAmount}
                maxLength={AMOUNT_MAX_CHARS}
                onChange={(event) => onMemeInput(sanitizeAmount(event.target.value))}
                aria-label={`${copy.mintSupply} ${verse.symbol}`}
                aria-invalid={memeOver || undefined}
              />
              <div className="swap-panel__token">
                <strong>{verse.symbol}</strong>
              </div>
            </div>
            {memeUsd != null ? <span className="swap-panel__field-usd">≈ ${memeUsd}</span> : null}
          </div>
          <div className="swap-panel__field">
            <div className="swap-panel__field-head">
              <span>{verse.raiseAsset || copy.mintSideUasset}</span>
              <span className="swap-panel__balance">
                {copy.balance}:{' '}
                {uExact != null ? (
                  <span data-numeric>{fmtTokenAmountExact(uExact.base, uExact.decimals, locale)}</span>
                ) : myUAssetLive != null ? (
                  <span data-numeric>{formatAmount(myUAssetLive, locale)}</span>
                ) : (
                  '--'
                )}
                <button
                  type="button"
                  className="swap-panel__max"
                  disabled={uExact != null ? uExact.base === 0n : myUAssetLive == null || myUAssetLive <= 0}
                  onClick={() =>
                    onUInput(
                      uExact != null
                        ? trimFractionZeros(formatUnits(uExact.base, uExact.decimals))
                        : amountToInputString(myUAssetLive ?? 0),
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
                value={uAmount}
                maxLength={AMOUNT_MAX_CHARS}
                onChange={(event) => onUInput(sanitizeAmount(event.target.value))}
                aria-label={`${copy.mintSupply} ${verse.raiseAsset ?? ''}`}
                aria-invalid={uOver || undefined}
              />
              <div className="swap-panel__token">
                <strong>{verse.raiseAsset}</strong>
              </div>
            </div>
            {uUsd != null ? <span className="swap-panel__field-usd">≈ ${uUsd}</span> : null}
          </div>

          <span className="pol-mint__arrow" aria-hidden="true">
            <ArrowDown size={16} />
          </span>

          <div className="swap-panel__field" role="group" aria-labelledby={receiveLabelId}>
            <div className="swap-panel__field-head">
              <span id={receiveLabelId}>{copy.mintYouReceive}</span>
              <span>
                {copy.balance}:{' '}
                {myPolLive != null ? (
                  <>
                    <span data-numeric>{formatAmount(myPolLive, locale)}</span> {polSymbol}
                  </>
                ) : (
                  '--'
                )}
              </span>
            </div>
            <div className="swap-panel__field-row">
              <output
                className="swap-panel__output numeric-input"
                data-numeric
                aria-label={`${copy.mintYouReceive} ${polSymbol}`}
              >
                {polOut != null ? fmtTokenAmount(polOut, locale) : '0.00'}
              </output>
              <div className="swap-panel__token">
                <strong>{polSymbol}</strong>
              </div>
            </div>
          </div>

          {valid ? (
            <dl className="swap-panel__details">
              <div>
                <dt>{copy.swapRate}</dt>
                <dd className="swap-panel__rate">
                  <span data-numeric>
                    {livePrice != null && livePrice > 0
                      ? rateInverted
                        ? `1 ${verse.raiseAsset ?? ''} ≈ ${fmtTokenAmount(1 / livePrice, locale)} ${verse.symbol}`
                        : `1 ${verse.symbol} ≈ ${fmtTokenAmount(livePrice, locale)} ${verse.raiseAsset ?? ''}`
                      : '--'}
                  </span>
                  <button
                    type="button"
                    className="swap-panel__rate-flip"
                    onClick={() => setRateInverted((v) => !v)}
                    disabled={!(livePrice != null && livePrice > 0)}
                    aria-label={copy.swapRateFlip}
                  >
                    <ArrowLeftRight aria-hidden="true" size={12} />
                  </button>
                </dd>
              </div>
              <div>
                <dt>{copy.minReceived}</dt>
                <dd data-numeric>
                  {minPol != null ? `${fmtTokenAmount(minPol, locale)} ${polSymbol}` : '--'}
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
                  // is built now inside startMintReview(). A failed prewarm never blocks.
                  // Resolved after startMintReview aligned the wallet: a cold build must
                  // read the chain the send executes on.
                  await startMintReview((caller) => prewarm.resolve(caller))
                } finally {
                  setArming(false)
                }
              })()
            }}
            // The blocking reason rides the CTA's text (unified swap-panel convention).
            label={memeOver || uOver ? common.insufficientBalanceCta : copy.mintPol}
            connectLabel={copy.swapCta}
            busy={arming || resolving || confirm.preparing}
            disabled={!valid || memeOver || uOver || memeUnknown || uUnknown || slippageIssue != null || !executionReady || resolving || tx.running || confirm.preparing || confirm.open}
          />
          {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.mintDialogTitle}
        confirmLabel={copy.mintPol}
        review={confirmReview}
      />
      {/* Feedback pair: progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={copy.mintDialogTitle}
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
        title={copy.mintDoneTitle}
        lead={copy.mintDoneLead}
        accent={copy.mintDoneAccent}
        rows={mintRows}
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
