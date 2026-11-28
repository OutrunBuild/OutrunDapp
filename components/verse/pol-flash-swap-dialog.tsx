'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'

import type { Locale, Verse } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useVerseBalances } from './trade-balances'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { ActionDialogShell, DialogCta } from '../global/action-dialogs'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import {
  TxSuccessDialog,
  type TxSuccessEcho,
  type TxSuccessRow,
} from '../global/tx-success-dialog'
import type { TransferSide } from '@/lib/web3/transfer-receipt'
import { useTxSuccessGate } from '../global/use-tx-success'
import { getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOn } from '../global/use-verse-session-prefetch'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import { buildSessionWrite } from '@/lib/web3/session-actions'
import {
  buildFlashRouteCalls,
  flashLegs,
  isQuoteCurrent,
  type FlashAsset,
  type FlashLeg,
  type FlashLegs,
  type FlashQuote,
} from '@/lib/web3/flash-route'
import { useFlashQuote } from './pol-flash-quote'
import { SwapTokenSelectDialog, type SwapTokenOption } from './swap-token-select-dialog'
import { useParams } from 'next/navigation'
import { parseVerseIdParam } from '../global/routes'
import { useVerseExecChain } from './view-exec-chain'
import { formatUnits, type Hex } from 'viem'
import { toBaseUnits } from '@/lib/web3/base-units'
import { SettingsTip, SwapSettings } from '../global/swap-settings'
import { AMOUNT_MAX_CHARS, sanitizeAmount, trimFractionZeros } from '../global/amount-input'
import { fmtPrice, fmtTokenAmount, fmtTokenAmountExact, fmtUsd } from '../global/amount-format'
import { getSlippageIssue, slippageToNumber } from '../global/slippage-input'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

/**
 * Flash Swap action dialog: YT's dedicated tool, living on the Tokenization page's YT well.
 * Mechanism (see docs/superpowers/specs/2026-11-01-flash-swap-dual-asset-design.md):
 * the flash router reuses PT/POL liquidity and both directions specify the YT amount —
 * buy=receive y YT and pay y−R POL, sell=pay y YT and receive y−Q POL.
 *
 * Quote side is selectable: uAsset (default) or POL. uAsset mode composes a POL/uAsset
 * wrapper leg with the PT/POL flash leg in one atomic session batch; both legs' bounds come
 * from live `quoteSwap` reads. The user's slippage is applied ONCE, to the amount they
 * actually pay (buy) or receive (sell); the other leg's amount is the exact quote at that
 * slipped size. POL left over between the two legs (the unused part of the tolerance) is
 * returned to the wallet and shown as an estimate.
 *
 * Both legs are auxiliary pools, i.e. static base fee (dynamic fees are enabled on the main
 * memecoin/uAsset pool only), and both were created in the same bootstrap transaction, so
 * the two fee rates are identical and the Fee row shows one rate.
 *
 * Gate is locked only (well-bottom gating; after unlock split/merge closes and Flash Swap
 * becomes unavailable with it, moving to settlement redemption). Settings keep only
 * slippage: the flash router's deadline is pinned to now + 600s and its price limit is
 * derived from the swap direction, both enforced on chain.
 */
export function PolFlashSwapDialog({
  locale,
  verse,
  uAssetUsd,
  polPriceUAsset,
  ytNominalUAsset,
}: {
  locale: Locale
  verse: Verse
  /** uAsset USD sample price; null=hide the USD conversion row */
  uAssetUsd: number | null
  /** POL's uAsset market price (POL/uAsset pool); null=no USD echo in POL mode */
  polPriceUAsset: number | null
  /** YT nominal value per unit in uAsset terms (the wells' settlement-residual derivation);
   *  null=no nominal row. Reference info — displayed quietly, never the decision number. */
  ytNominalUAsset: number | null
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
  const [mode, setMode] = useState<'buy' | 'sell'>('buy')
  const [asset, setAsset] = useState<FlashAsset>('uasset')
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const legLabelId = useId()
  const [amount, setAmount] = useState('')
  // The settings-layer controlled value is stored as a string and shown verbatim
  // (keep the trailing dot; numeric derivation goes through slippageToNumber)
  const [slippageText, setSlippageText] = useState('0.5')
  useClearOnConfirmed(tx.display, () => setAmount(''))

  // The click-time snapshot: the confirm window and the receipt both render from it, so the
  // numbers the user approves are the numbers the batch carries.
  const [pendingView, setPendingView] = useState<{
    legs: FlashLegs
    review: ConfirmReview
    rows: TxSuccessRow[]
  } | null>(null)

  // Wallet-provider YT/uAsset/POL balances; re-reads when a flash swap confirms.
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
  // Balances are exact chain reads only: the page-data floats are float64 approximations and
  // the payout gate must never run on a rounded number (a rounded-up balance lets a batch
  // through that the wrapper's transferFrom then reverts).
  const ytExact = live?.exact.yt ?? null
  const uAssetExact = live?.exact.uAsset ?? null
  const polExact = live?.exact.pol ?? null

  const ytSymbol = `YT-${verse.symbol}`
  const polSymbol = `POL-${verse.symbol}`
  // Short forms live ONLY in the details dl (2026-11-07 用户裁定: the rate/bound rows drop
  // the verse-suffix — the freed width fits the dollar paren on the rate line). Fields,
  // selector, review and receipt keep the full symbol (same-day user ruling).
  const ytShort = 'YT'
  const polShort = 'POL'
  const uAssetSymbol = verse.raiseAsset ?? ''
  const clean = (raw: string) => setAmount(sanitizeAmount(raw))

  // Quote-side picker rides the lower field row (Swap-card selector, not tabs); balances ride
  // the exact reads only — no float sample exists on this dialog.
  const assetOptions: SwapTokenOption[] = [
    {
      id: 'uasset',
      symbol: uAssetSymbol || 'uAsset',
      name: copy.mintSideUasset,
      balance: null,
      exact: uAssetExact,
    },
    {
      id: 'pol',
      symbol: polSymbol,
      name: copy.polTag,
      balance: null,
      exact: polExact,
    },
  ]

  const slippage = slippageToNumber(slippageText)
  const slippageIssue = getSlippageIssue(slippage)
  const slippageBps = slippageIssue == null ? Math.round(slippage * 100) : 0

  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    verseId != null

  const flash = useFlashQuote({
    verseId,
    chainId: execChain,
    mode,
    asset,
    ytAmount: amount,
    slippageBps,
    enabled: open && executionReady,
  })
  const decimals = flash.decimals
  const tokens = flash.tokens

  const symbolOf = (symbol: FlashLeg['symbol']): string =>
    symbol === 'yt' ? ytSymbol : symbol === 'uasset' ? uAssetSymbol : polSymbol
  const decimalsOf = (symbol: FlashLeg['symbol']): number | null =>
    symbol === 'yt'
      ? (decimals?.yt ?? null)
      : symbol === 'uasset'
        ? (decimals?.uAsset ?? null)
        : (decimals?.pol ?? null)
  // Echo leg for the receipt backfill: token addresses ride the flash quote's token set.
  const echoLegOf = (leg: FlashLeg, side: TransferSide): TxSuccessEcho | null => {
    const token =
      tokens == null
        ? null
        : leg.symbol === 'yt'
          ? tokens.yt
          : leg.symbol === 'uasset'
            ? tokens.uAsset
            : tokens.pol
    const d = decimalsOf(leg.symbol)
    if (token == null || center.address == null || d == null) return null
    return { eoa: center.address as Hex, token, side, decimals: d }
  }
  const formatLeg = (leg: FlashLeg): string => {
    const d = decimalsOf(leg.symbol)
    return d == null ? '--' : fmtTokenAmountExact(leg.amount, d, locale)
  }

  const ytBase = decimals != null ? toBaseUnits(amount, decimals.yt) : null
  const current =
    flash.quote != null &&
    isQuoteCurrent(flash.quote, { mode, asset, ytAmount: ytBase, slippageBps })
  const quote = current && slippageIssue == null ? flash.quote : null
  const legs = quote != null ? flashLegs({ mode, asset, quote }) : null

  // The click path re-checks the fresh quote against the inputs that are live at that moment
  // (the user can edit while the click-time reads are in flight).
  const liveInputRef = useRef({ mode, asset, ytAmount: ytBase, slippageBps })
  liveInputRef.current = { mode, asset, ytAmount: ytBase, slippageBps }

  // Balance gates: buy checks the asset being paid, sell checks the YT holdings.
  const payLimit =
    quote == null
      ? null
      : mode === 'buy'
        ? asset === 'pol'
          ? quote.maxPolIn
          : quote.uAssetMax
        : ytBase
  const payExact = mode === 'sell' ? ytExact : asset === 'pol' ? polExact : uAssetExact
  const overBalance = payLimit != null && payExact != null && payLimit > payExact.base
  const balanceUnknown = payExact == null
  // The blocking reason rides the CTA's text (unified swap-panel convention). A failed
  // quote read (a leg reverted — pool capacity is the usual cause) outranks the balance
  // gate: with no quote there is no bound to compare against. While a fresh read is in
  // flight the stale reason is dropped and the plain action label shows.
  const ctaLabel =
    flash.failed && !flash.pending
      ? common.insufficientLiquidityCta
      : overBalance
        ? common.insufficientBalanceCta
        : mode === 'buy'
          ? copy.flashBuy
          : copy.flashSell

  // Details: rate, bounds, fee, route, residue — all from the same quote.
  const payLeg = legs?.pay ?? null
  const receiveLeg = legs?.receive ?? null
  const payNumber = payLeg != null && decimalsOf(payLeg.symbol) != null
    ? Number(formatUnits(payLeg.amount, decimalsOf(payLeg.symbol)!))
    : null
  const receiveNumber = receiveLeg != null && decimalsOf(receiveLeg.symbol) != null
    ? Number(formatUnits(receiveLeg.amount, decimalsOf(receiveLeg.symbol)!))
    : null
  const perYt =
    mode === 'buy'
      ? payNumber != null && receiveNumber != null && receiveNumber > 0
        ? payNumber / receiveNumber
        : null
      : payNumber != null && receiveNumber != null && payNumber > 0
        ? receiveNumber / payNumber
        : null

  const boundAmount =
    quote == null
      ? null
      : mode === 'buy'
        ? asset === 'pol'
          ? quote.maxPolIn
          : quote.uAssetMax
        : asset === 'pol'
          ? quote.minPolOut
          : quote.uAssetMin
  const boundText =
    boundAmount == null || decimals == null
      ? '--'
      : `${fmtTokenAmountExact(
          boundAmount,
          asset === 'pol' ? decimals.pol : decimals.uAsset,
          locale,
        )} ${asset === 'pol' ? polShort : uAssetSymbol}`

  // USD echo for the ASSET side, POL mode only (2026-11-06 用户裁定 two rounds: a bare POL
  // figure is unreadable — the dollar value is the comprehension layer; but uAsset IS the
  // dollar-terms asset, so echoing dollars under a UUSD figure is redundancy).
  const assetSideNumber = mode === 'buy' ? payNumber : receiveNumber
  const assetSideUsdPrice =
    uAssetUsd == null || asset !== 'pol' || polPriceUAsset == null
      ? null
      : polPriceUAsset * uAssetUsd
  const uAssetUsdText =
    assetSideNumber != null && assetSideUsdPrice != null
      ? fmtUsd(assetSideNumber * assetSideUsdPrice, locale)
      : null
  // Same price chain folded to the per-YT rate row. UNIT-PRICE formatting (fmtPrice, not
  // fmtUsd): the figure is a per-1-YT price in the thousandths — fmtUsd's 2-decimal money
  // format rounds $0.007417 up to $0.01, a 35% distortion of the actual rate.
  const rateUsdText =
    perYt != null && perYt > 0 && assetSideUsdPrice != null
      ? fmtPrice(perYt * assetSideUsdPrice)
      : null

  const buildView = (fresh: FlashQuote): {
    legs: FlashLegs
    review: ConfirmReview
    rows: TxSuccessRow[]
  } => {
    const freshLegs = flashLegs({ mode: fresh.mode, asset: fresh.asset, quote: fresh })
    const fmt = (leg: FlashLeg) => {
      const d =
        leg.symbol === 'yt'
          ? (decimals?.yt ?? 0)
          : leg.symbol === 'uasset'
            ? (decimals?.uAsset ?? 0)
            : (decimals?.pol ?? 0)
      return fmtTokenAmountExact(leg.amount, d, locale)
    }
    const freshBound =
      fresh.mode === 'buy'
        ? fresh.asset === 'pol'
          ? fresh.maxPolIn
          : fresh.uAssetMax
        : fresh.asset === 'pol'
          ? fresh.minPolOut
          : fresh.uAssetMin
    const boundSymbol = fresh.asset === 'pol' ? polSymbol : uAssetSymbol
    const boundDecimals =
      fresh.asset === 'pol' ? (decimals?.pol ?? 0) : (decimals?.uAsset ?? 0)
    return {
      legs: freshLegs,
      review: {
        kind: 'exchange',
        input: [
          {
            label: common.txYouPaid,
            amount: fmt(freshLegs.pay),
            symbol: symbolOf(freshLegs.pay.symbol),
          },
        ],
        output: [
          {
            label: common.txReceived,
            amount: fmt(freshLegs.receive),
            symbol: symbolOf(freshLegs.receive.symbol),
          },
        ],
        min: {
          label: fresh.mode === 'buy' ? copy.maxPaid : copy.minReceived,
          value:
            freshBound == null
              ? '--'
              : `${fmtTokenAmountExact(freshBound, boundDecimals, locale)} ${boundSymbol}`,
        },
        // No fee/residue rows (2026-11-06/07 用户裁定): the fee rides the PT-leg full
        // notional and reads as noise; the residue is dust nobody decides on.
        rows: [],
      },
      rows: [
        {
          label: common.txYouPaid,
          value: fmt(freshLegs.pay),
          symbol: symbolOf(freshLegs.pay.symbol),
          // Buying YT with uAsset runs a wrapper refund path (a POL residue returns) — the
          // pay stream is not a clean one-way transfer, so that leg keeps its quote.
          echo:
            fresh.mode === 'buy' && fresh.asset === 'uasset'
              ? undefined
              : (echoLegOf(freshLegs.pay, 'out') ?? undefined),
        },
        {
          label: common.txReceived,
          value: fmt(freshLegs.receive),
          symbol: symbolOf(freshLegs.receive.symbol),
          echo: echoLegOf(freshLegs.receive, 'in') ?? undefined,
        },
      ],
    }
  }

  async function startFlashReview(): Promise<void> {
    if (
      !executionReady ||
      quote == null ||
      overBalance ||
      balanceUnknown ||
      slippageIssue != null ||
      resolving
    ) {
      return
    }
    const provider = getActiveEip1193Provider()
    const account = center.address as Hex | null
    const chainId = execChain
    if (!provider || !account || chainId == null || verseId == null) return
    setResolving(true)
    setResolveFailed(false)
    try {
      // Click-time re-read: the review, the calls and the receipt all come from this quote. It
      // rides the browser RPC on the view chain, so it never depends on the wallet's chain and
      // runs beside the submission-time alignment instead of after it (the wallet silently
      // moves to the view chain before anything is read or signed).
      const [fresh, aligned] = await Promise.all([flash.read(), ensureExecutionChain(execChain)])
      if (!aligned) {
        setResolveFailed(true)
        return
      }
      if (fresh == null) {
        setResolveFailed(true)
        return
      }
      // The user can edit while the reads are in flight: a quote that no longer matches the
      // live inputs must never reach the batch.
      const live = liveInputRef.current
      if (!isQuoteCurrent(fresh, live)) {
        setResolveFailed(true)
        return
      }
      if (fresh.asset === 'uasset' && flash.wrapperKey == null) {
        setResolveFailed(true)
        return
      }
      if (tokens == null) {
        setResolveFailed(true)
        return
      }
      // Balance gate against the SUBMITTED bound, not the rendered one.
      if (fresh.mode === 'buy') {
        const bound = fresh.asset === 'pol' ? fresh.maxPolIn : fresh.uAssetMax
        const balance = fresh.asset === 'pol' ? polExact : uAssetExact
        if (bound != null && balance != null && bound > balance.base) {
          setResolveFailed(true)
          return
        }
      } else if (ytBase != null && ytExact != null && ytBase > ytExact.base) {
        setResolveFailed(true)
        return
      }
      const session = await getVerseSession({
        provider,
        chains: [chainId],
        eoa: account,
        verseId: BigInt(verseId),
      })
      const router = session.contracts.MemeverseSwapRouter as Hex | undefined
      const flashRouter = session.contracts.MemeverseYTFlashSwapRouter as Hex | undefined
      if (!router || !flashRouter) throw new Error('outrun: flash routers missing')
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600)
      const routeBase = {
        router,
        flashRouter,
        account,
        verseId: BigInt(verseId),
        yt: tokens.yt,
        pol: tokens.pol,
        deadline,
        quote: fresh,
      }
      const route =
        fresh.asset === 'uasset'
          ? buildFlashRouteCalls({
              ...routeBase,
              asset: 'uasset',
              uAsset: tokens.uAsset,
              wrapperKey: flash.wrapperKey!,
            })
          : buildFlashRouteCalls({ ...routeBase, asset: 'pol' })
      const { calls, calldata } = buildSessionWrite({
        hook: session.hook,
        approvals: route.approvals,
        sessionActions: route.sessionActions,
        action: route.action,
        postSessionActions: route.postSessionActions,
        postActions: route.postActions,
        swapSession: true,
      })
      const view = buildView(fresh)
      setPendingView(view)
      const spec: WriteSpec = {
        review: {
          chainId,
          account,
          targetContract: flashRouter,
          functionName: fresh.mode === 'buy' ? 'swapPOLForExactYT' : 'swapExactYTForPOL',
          inputs: `${fmtTokenAmountExact(fresh.input.ytAmount, decimals?.yt ?? 0, locale)} ${ytSymbol}`,
          minOutput:
            fresh.mode === 'buy'
              ? `${fresh.input.ytAmount} ${ytSymbol}`
              : `${fresh.minPolOut ?? 0n} ${polSymbol}`,
          fee: '—',
          gasPayer: account,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel: session.kernel,
        expectedChainId: chainId,
        batchCallData: calldata,
        calls,
        quoteId: `flash:${verseId}:${fresh.mode}:${fresh.asset}:${fresh.input.ytAmount}`,
        minOutput:
          fresh.mode === 'buy'
            ? fresh.input.ytAmount.toString()
            : (fresh.asset === 'pol' ? fresh.minPolOut! : fresh.uAssetMin!).toString(),
        slippageBps: fresh.input.slippageBps,
        deadline: Number(deadline),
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

  const confirmReview: ConfirmReview =
    pendingView?.review ?? {
      kind: 'exchange',
      input: [],
      output: [],
      rows: [],
    }

  // Row order is fixed — Pay on top, Receive below (Swap-card anatomy); the exact side is
  // always YT, so only the row the input occupies flips with the direction (sell: input on
  // Pay, buy: input on Receive). The asset side carries the token selector wherever it sits.
  const ytField = (
    <div className="swap-panel__field">
      <div className="swap-panel__field-head">
        <span>{mode === 'sell' ? copy.swapPay : copy.swapReceive}</span>
        <span className="swap-panel__balance">
          {copy.balance}:{' '}
          {ytExact != null ? (
            <span data-numeric>
              {fmtTokenAmountExact(ytExact.base, ytExact.decimals, locale)}
            </span>
          ) : (
            '--'
          )}
          {mode === 'sell' ? (
            <button
              type="button"
              className="swap-panel__max"
              disabled={ytExact == null || ytExact.base === 0n}
              onClick={() => {
                if (ytExact == null) return
                clean(trimFractionZeros(formatUnits(ytExact.base, ytExact.decimals)))
              }}
            >
              {copy.max}
            </button>
          ) : null}
        </span>
      </div>
      <div className="swap-panel__field-row">
        <Input
          className="numeric-input"
          inputMode="decimal"
          placeholder="0.00"
          value={amount}
          disabled={resolving}
          maxLength={AMOUNT_MAX_CHARS}
          onChange={(event) => clean(event.target.value)}
          aria-label={`${copy.flashSwap} ${ytSymbol}`}
          aria-invalid={mode === 'sell' && overBalance ? true : undefined}
        />
        <div className="swap-panel__token">
          <strong>{ytSymbol}</strong>
        </div>
      </div>
    </div>
  )
  // The selected quote-side asset: buy=Pay with the slipped cap (`uAssetMax`/`maxPolIn`),
  // sell=Receive with the guaranteed floor. Resting value 0.00 and an in-flight spinner, same
  // as the Swap card; '--' is only for a typed amount the quote cannot cover.
  const assetField = (
    <div className="swap-panel__field" role="group" aria-labelledby={legLabelId}>
      <div className="swap-panel__field-head">
        <span id={legLabelId}>{mode === 'buy' ? copy.swapPay : copy.swapReceive}</span>
        <span className="swap-panel__balance">
          {copy.balance}:{' '}
          {asset === 'pol' ? (
            polExact != null ? (
              <span data-numeric>
                {fmtTokenAmountExact(polExact.base, polExact.decimals, locale)}
              </span>
            ) : (
              '--'
            )
          ) : uAssetExact != null ? (
            <span data-numeric>
              {fmtTokenAmountExact(uAssetExact.base, uAssetExact.decimals, locale)}
            </span>
          ) : (
            '--'
          )}
        </span>
      </div>
      <div className="swap-panel__field-row">
        <output
          className="swap-panel__output numeric-input"
          data-numeric
          aria-busy={flash.pending || undefined}
          aria-label={`${mode === 'buy' ? copy.swapPay : copy.swapReceive} ${
            asset === 'pol' ? polSymbol : uAssetSymbol
          }`}
          aria-invalid={mode === 'buy' && overBalance ? true : undefined}
        >
          {legs != null
            ? formatLeg(mode === 'buy' ? legs.pay : legs.receive)
            : amount.trim() === ''
              ? '0.00'
              : '--'}
          {flash.pending ? (
            <span className="swap-panel__pending-spinner" aria-hidden="true" />
          ) : null}
        </output>
        <SwapTokenSelectDialog
          locale={locale}
          selectedId={asset}
          options={assetOptions}
          onSelect={(id) => {
            if (resolving) return
            setAsset(id as FlashAsset)
          }}
        />
      </div>
      {uAssetUsdText != null ? (
        <span className="swap-panel__field-usd">≈ ${uAssetUsdText}</span>
      ) : null}
    </div>
  )

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger data-slot="button" render={<Button variant="outline" size="sm" />}>
          {copy.flashSwap}
        </DialogTrigger>
        <ActionDialogShell
          title={copy.flashSwap}
          closeLabel={common.close}
          toolbar={
            /* Slippage only: the deadline (now+600s) is chain-enforced and the sqrt price
               limit is derived from the swap direction, so neither is a setting. */
            <SwapSettings
              locale={locale}
              settingsLabel={copy.flashSettingsTitle}
              slippageTip={copy.slippageTip}
              slippageValue={slippageText}
              onSlippageValue={setSlippageText}
            />
          }
        >
          {/* Mode bar: tab-style ToggleGroup same as the vault action cards */}
          <ToggleGroup
            className="vault-actions__bar"
            disabled={resolving}
            value={[mode]}
            onValueChange={(value) => {
              const next = value[0] as 'buy' | 'sell' | undefined
              if (!next) return
              setMode(next)
            }}
          >
            <ToggleGroupItem value="buy">{copy.flashBuy}</ToggleGroupItem>
            <ToggleGroupItem value="sell">{copy.flashSell}</ToggleGroupItem>
          </ToggleGroup>

          {/* Pay on top, Receive below; the input rides the YT side (see ytField note). */}
          {mode === 'sell' ? ytField : assetField}

          <span className="pol-mint__arrow" aria-hidden="true">
            <ArrowDown size={16} />
          </span>

          {mode === 'sell' ? assetField : ytField}

          <dl className="swap-panel__details">
            <div>
              <dt>
                {copy.swapRate}
                <SettingsTip text={copy.flashRateTip} />
              </dt>
              {/* Always YT-direction (2026-11-06 用户裁定: no direction flip). Short
                  symbols (2026-11-07 用户裁定: YT/POL drop the verse-suffix) leave room
                  for the dollar paren ON the line — one composite, no toggle, no sub-line.
                  POL mode carries the dollar (POL is not dollar-terms); uAsset mode does
                  not (UUSD already is). */}
              <dd className="swap-panel__rate">
                <span className="swap-panel__rate-value" data-numeric>
                  {perYt != null && perYt > 0
                    ? `1 ${ytShort} ≈ ${fmtTokenAmount(perYt, locale)} ${
                        asset === 'pol' ? polShort : uAssetSymbol
                      }${asset === 'pol' && rateUsdText != null ? ` (≈ $${rateUsdText})` : ''}`
                    : '--'}
                </span>
              </dd>
            </div>
            {/* YT nominal (2026-11-07 用户裁定, final: sits ADJACENT to the rate — both are
                per-1-YT valuations, read as one pair; the bound row follows. Same ledger
                anatomy as the wells so the number matches what the user just saw there.
                uAsset terms ONLY, no dollar paren — the same-day dollar-paren round was
                reverted by the user viewing it; a second figure on the row reads as
                clutter, uAsset already is the dollar-terms asset. */}
            {ytNominalUAsset != null && ytNominalUAsset > 0 ? (
              <div>
                <dt>
                  {copy.nominalValue}
                  <SettingsTip text={copy.ytNominalTip} />
                </dt>
                <dd data-numeric>
                  {`${fmtTokenAmount(ytNominalUAsset, locale)} ${uAssetSymbol}`}
                </dd>
              </div>
            ) : null}
            {/* No fee/impact rows (2026-11-06 用户裁定): on the flash channel both hinge on
                the PT-leg full notional and read as noise (fee ≈ 100% of the net cost on a
                PT≈1 pool); the rate + bound + input/output legs carry the decision.
                Residue row removed (2026-11-07 用户裁定): not a decision input, dust-sized,
                its comprehension cost outweighs the information. */}
            <div>
              <dt>{mode === 'buy' ? copy.maxPaid : copy.minReceived}</dt>
              <dd data-numeric>{boundText}</dd>
            </div>
          </dl>

          <DialogCta
            locale={locale}
            connected={connected}
            onConnect={toggle}
            onAction={() => void startFlashReview()}
            label={ctaLabel}
            connectLabel={copy.swapCta}
            busy={resolving || confirm.preparing}
            disabled={
              quote == null ||
              payLimit == null ||
              flash.pending ||
              overBalance ||
              balanceUnknown ||
              slippageIssue != null ||
              !executionReady ||
              resolving ||
              tx.running ||
              confirm.preparing ||
              confirm.open
            }
          />
          {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
        </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.flashSwap}
        confirmLabel={mode === 'buy' ? copy.flashBuy : copy.flashSell}
        review={confirmReview}
      />
      {/* Feedback pair (dialog stacking discipline): progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={copy.flashSwap}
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
        title={copy.flashSwapDoneTitle}
        lead={copy.flashSwapDoneLead}
        accent={copy.flashSwapDoneAccent}
        rows={pendingView?.rows ?? []}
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
