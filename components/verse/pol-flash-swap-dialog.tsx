'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { ArrowDown, ArrowLeftRight } from 'lucide-react'

import type { Locale, Verse } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useVerseBalances } from './trade-balances'
import { useAccountCenter } from '../global/use-account-center'
import { ActionDialogShell, DialogCta } from '../global/action-dialogs'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { getVerseSession } from '../global/write-session'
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
import { useParams } from 'next/navigation'
import { parseVerseIdParam } from '../global/routes'
import { useVerseExecChain } from '../global/switch-chain-cta'
import { formatUnits, type Hex } from 'viem'
import { toBaseUnits } from '@/lib/web3/base-units'
import { SettingsTip, SwapSettings } from '../global/swap-settings'
import { formatPercent } from '../global/signal-ui'
import { AMOUNT_MAX_CHARS, sanitizeAmount, trimFractionZeros } from '../global/amount-input'
import { fmtTokenAmount, fmtTokenAmountExact, fmtUsd } from '../global/amount-format'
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
}: {
  locale: Locale
  verse: Verse
  /** uAsset USD sample price; null=hide the USD conversion row */
  uAssetUsd: number | null
}) {
  const copy = getCopy(locale).verseDesk
  const common = getCopy(locale).common
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const { execChain, wrongChain, switchChain } = useVerseExecChain(verse.governanceChain)
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  const params = useParams()
  const rawVerseId = params?.verseId
  const verseId = parseVerseIdParam(rawVerseId)
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'buy' | 'sell'>('buy')
  const [asset, setAsset] = useState<FlashAsset>('uasset')
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const legLabelId = useId()
  const balanceErrorId = useId()
  const [amount, setAmount] = useState('')
  // The settings-layer controlled value is stored as a string and shown verbatim
  // (keep the trailing dot; numeric derivation goes through slippageToNumber)
  const [slippageText, setSlippageText] = useState('0.5')
  const [rateInverted, setRateInverted] = useState(false)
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
    governanceChain: verse.governanceChain,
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
  const uAssetSymbol = verse.raiseAsset ?? ''
  const clean = (raw: string) => setAmount(sanitizeAmount(raw))

  const slippage = slippageToNumber(slippageText)
  const slippageIssue = getSlippageIssue(slippage)
  const slippageBps = slippageIssue == null ? Math.round(slippage * 100) : 0

  const executionReady =
    center.source === 'real' &&
    connected &&
    center.chainSupported &&
    !wrongChain &&
    center.chainId != null &&
    center.address != null &&
    verseId != null

  const flash = useFlashQuote({
    verseId,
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
        )} ${asset === 'pol' ? polSymbol : uAssetSymbol}`

  const residue = quote == null ? null : mode === 'buy' ? quote.maxPolIn! - quote.polCost! : quote.polOut! - quote.minPolOut!
  const residueText =
    residue == null || residue <= 0n || decimals == null
      ? null
      : `${fmtTokenAmountExact(residue, decimals.pol, locale)} ${polSymbol}`

  const feeText = quote == null ? '--' : `${formatPercent(Number(quote.feeBps) / 100, locale)}%`
  const routeText =
    asset === 'uasset'
      ? mode === 'buy'
        ? `${uAssetSymbol} → ${polSymbol} → ${ytSymbol}`
        : `${ytSymbol} → ${polSymbol} → ${uAssetSymbol}`
      : mode === 'buy'
        ? `${polSymbol} → ${ytSymbol}`
        : `${ytSymbol} → ${polSymbol}`

  const uAssetUsdText =
    uAssetUsd == null || asset !== 'uasset' || payNumber == null || receiveNumber == null
      ? null
      : fmtUsd((mode === 'buy' ? payNumber : receiveNumber) * uAssetUsd, locale)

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
    const freshResidue =
      fresh.mode === 'buy' ? fresh.maxPolIn! - fresh.polCost! : fresh.polOut! - fresh.minPolOut!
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
        rows: [
          { label: copy.flashFeeLabel, value: `${formatPercent(Number(fresh.feeBps) / 100, locale)}%` },
          ...(fresh.asset === 'uasset'
            ? [
                {
                  label: copy.flashResidue,
                  value: `${fmtTokenAmountExact(freshResidue, decimals?.pol ?? 0, locale)} ${polSymbol}`,
                },
              ]
            : []),
        ],
      },
      rows: [
        {
          label: common.txYouPaid,
          value: fmt(freshLegs.pay),
          symbol: symbolOf(freshLegs.pay.symbol),
        },
        {
          label: common.txReceived,
          value: fmt(freshLegs.receive),
          symbol: symbolOf(freshLegs.receive.symbol),
        },
        ...(fresh.asset === 'uasset'
          ? [
              {
                label: copy.flashResidue,
                value: `${fmtTokenAmountExact(freshResidue, decimals?.pol ?? 0, locale)} ${polSymbol}`,
              },
            ]
          : []),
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
    const chainId = center.chainId
    if (!provider || !account || chainId == null || verseId == null) return
    setResolving(true)
    setResolveFailed(false)
    try {
      // Click-time re-read: the review, the calls and the receipt all come from this quote.
      const fresh = await flash.read()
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
          fee: feeText,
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

          {/* Quote-side asset: what you pay (buy) or receive (sell). */}
          <ToggleGroup
            className="vault-actions__bar"
            aria-label={mode === 'buy' ? copy.flashYouPay : copy.youReceive}
            disabled={resolving}
            value={[asset]}
            onValueChange={(value) => {
              const next = value[0] as FlashAsset | undefined
              if (!next) return
              setAsset(next)
            }}
          >
            <ToggleGroupItem value="uasset">{uAssetSymbol || 'uAsset'}</ToggleGroupItem>
            <ToggleGroupItem value="pol">{polSymbol}</ToggleGroupItem>
          </ToggleGroup>

          {/* Upper block = YT-driven input: shared by buy/sell (both directions specify the
              YT amount), Sell gets Max, Buy does not */}
          <div className="swap-panel__field">
            <div className="swap-panel__field-head">
              <span>YT</span>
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
                aria-invalid={overBalance || undefined}
                aria-describedby={overBalance ? balanceErrorId : undefined}
              />
              <div className="swap-panel__token">
                <strong>{ytSymbol}</strong>
              </div>
            </div>
            {overBalance ? (
              <FieldError id={balanceErrorId}>{common.insufficientBalance}</FieldError>
            ) : null}
          </div>

          <span className="pol-mint__arrow" aria-hidden="true">
            <ArrowDown size={16} />
          </span>

          {/* Lower block = the selected asset: Buy=You pay, Sell=You receive. Buy shows the
              slipped cap (`uAssetMax`/`maxPolIn`), sell the guaranteed floor. */}
          <div className="swap-panel__field" role="group" aria-labelledby={legLabelId}>
            <div className="swap-panel__field-head">
              <span id={legLabelId}>
                {mode === 'buy' ? copy.flashYouPay : copy.youReceive}
              </span>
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
                aria-label={`${mode === 'buy' ? copy.flashYouPay : copy.youReceive} ${
                  asset === 'pol' ? polSymbol : uAssetSymbol
                }`}
              >
                {legs != null
                  ? formatLeg(mode === 'buy' ? legs.pay : legs.receive)
                  : '--'}
              </output>
              <div className="swap-panel__token">
                <strong>{asset === 'pol' ? polSymbol : uAssetSymbol}</strong>
              </div>
            </div>
            {uAssetUsdText != null ? (
              <span className="swap-panel__field-usd">≈ ${uAssetUsdText}</span>
            ) : null}
          </div>

          <dl className="swap-panel__details">
            <div>
              <dt>
                {copy.swapRate}
                <SettingsTip text={copy.flashRateTip} />
              </dt>
              <dd className="swap-panel__rate">
                <span data-numeric>
                  {perYt != null && perYt > 0
                    ? rateInverted
                      ? `1 ${asset === 'pol' ? polSymbol : uAssetSymbol} ≈ ${fmtTokenAmount(
                          1 / perYt,
                          locale,
                        )} ${ytSymbol}`
                      : `1 ${ytSymbol} ≈ ${fmtTokenAmount(perYt, locale)} ${
                          asset === 'pol' ? polSymbol : uAssetSymbol
                        }`
                    : '--'}
                </span>
                <button
                  type="button"
                  className="swap-panel__rate-flip"
                  onClick={() => setRateInverted((v) => !v)}
                  disabled={!(perYt != null && perYt > 0)}
                  aria-label={copy.swapRateFlip}
                >
                  <ArrowLeftRight aria-hidden="true" size={12} />
                </button>
              </dd>
            </div>
            <div>
              <dt>{mode === 'buy' ? copy.maxPaid : copy.minReceived}</dt>
              <dd data-numeric>{boundText}</dd>
            </div>
            <div>
              <dt>
                {copy.flashFeeLabel}
                <SettingsTip text={copy.flashFeeNote} />
              </dt>
              <dd data-numeric>{feeText}</dd>
            </div>
            {asset === 'uasset' ? (
              <div>
                <dt>{copy.flashRoute}</dt>
                <dd>{routeText}</dd>
              </div>
            ) : null}
            {asset === 'uasset' && residueText != null ? (
              <div>
                <dt>{copy.flashResidue}</dt>
                <dd data-numeric>{residueText}</dd>
              </div>
            ) : null}
          </dl>

          <DialogCta
            locale={locale}
            connected={connected}
            onConnect={toggle}
            onAction={() => void startFlashReview()}
            label={mode === 'buy' ? copy.flashBuy : copy.flashSell}
            connectLabel={copy.swapCta}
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
            switchChainTo={
              wrongChain
                ? {
                    execChain,
                    chainName: verse.governanceChainName,
                    onSwitch: switchChain,
                  }
                : undefined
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
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) confirm.reset()
        }}
      />
    </>
  )
}
