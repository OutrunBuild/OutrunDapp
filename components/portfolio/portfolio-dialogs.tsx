'use client'

/**
 * Portfolio action dialog family: bridge send / PSM convert / CDP redeem / USR deposit-withdraw.
 * The shell and field primitives (ActionDialogShell/AmountField/DetailRows/
 * DialogCta) live in components/global/action-dialogs.tsx, shared with the verse tx dialog
 * family (CSS language unchanged); CTAs follow the same semantics as VaultActions: disconnected =
 * a clickable Connect Wallet toggles connection, connected = the action arms the real
 * pipeline (prepare → Type-4 / wallet_sendCalls), disabled until execution
 * conditions hold (connection, chain, balance/allowance predicates).
 */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Info, X } from 'lucide-react'
import type { Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useAccountCenter } from '../global/use-account-center'
import { usePsmSwap } from '../global/use-psm-swap'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { TxConfirmDialog, useTxConfirm, type ConfirmReview } from '../global/tx-confirm-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import {
  readAllowances,
  readErc20Meta,
  type ContractReader,
} from '../global/execution-reads'
import { executionChainId, getClientChainConfig } from '@/lib/web3/chains'
import { stakingPositionAbi, uAssetOftAbi, usrVaultAbi } from '@/lib/web3/abis'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import {
  approvalCall,
  buildSessionWrite,
  oftExecutorReceiveOptions,
  oftSendCall,
  stakingRedeemCall,
  usrDepositCall,
  usrRedeemCall,
} from '@/lib/web3/session-actions'
import { createPublicClient, custom, formatUnits, padHex, type Hex } from 'viem'
import { estimateBaseUnitsCeil, formatBaseUnits, toBaseUnits } from '@/lib/web3/base-units'
import { ChainLogoMark } from '../global/chain-icons'
import { formatAmount, formatPercent } from '../global/signal-ui'
import { ActionDialogShell, AmountField, DetailRows, DialogCta } from '../global/action-dialogs'
import { useCrossChainBalancesFor } from './cross-chain-balances'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { Sheet, SheetClose, SheetContent, SheetTrigger, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** Amount field gate shared by the bridge and PSM-convert dialogs: a typed amount is
 *  actionable only when finite/positive, and an over-balance entry must never reach the wallet
 *  (it would only revert on-chain). */
export function amountGate(
  amount: string,
  balance: number | null,
): { parsed: number; valid: boolean; overBalance: boolean } {
  const parsed = Number(amount)
  const valid = Number.isFinite(parsed) && parsed > 0
  const overBalance = balance != null && Number.isFinite(parsed) && parsed > balance
  return { parsed, valid, overBalance }
}

/** Each convert direction pays a different token, so a carried-over amount would be read
 *  against the other side's balance and fee — switching clears the field. */
export function modeSwitch(
  current: 'mint' | 'redeem',
  next: 'mint' | 'redeem',
): { mode: 'mint' | 'redeem'; clearAmount: boolean } {
  return next === current ? { mode: current, clearAmount: false } : { mode: next, clearAmount: true }
}

/** From-side balance table for the Bridge dialog: probe legs (balancesByChain) always
 *  win; chains the base table lacks get a leg only when the browser-RPC read landed — a null
 *  read adds no leg (the '--' slot stays), 0 is a real onchain read and renders. */
export function mergeBridgeBalances(
  base: Array<{ chainId: number; name: string; amount: number }>,
  chains: Array<{ chainId: number; name: string }>,
  live: Record<number, number | null>,
): Array<{ chainId: number; name: string; amount: number }> {
  const merged = [...base]
  for (const chain of chains) {
    if (merged.some((row) => row.chainId === chain.chainId)) continue
    const amount = live[chain.chainId]
    if (amount != null) merged.push({ chainId: chain.chainId, name: chain.name, amount })
  }
  return merged
}

/** Mint headroom is a hard stop: a depleted credit line disables the CTA; redeem is unaffected. */
export function mintBlockedByHeadroom(mode: 'mint' | 'redeem', headroom: number | null): boolean {
  return mode === 'mint' && headroom != null && headroom <= 0
}

/** USR vault share conversion: deposit divides assets by the share index, withdraw multiplies. */
export function shareAmount(parsed: number, index: number, mode: 'deposit' | 'withdraw'): number {
  return mode === 'deposit' ? parsed / index : parsed * index
}

// ---------------------------------------------------------------------------
// Bridge send (a pure transfer in two phases: send → arrival; send ≠ done, the done color
// belongs only to the arrival terminal state)
// ---------------------------------------------------------------------------

/** Bridge CTA readiness: the OFT send executes on the wallet chain, so the selected
 *  from-chain must resolve onto the wallet's execution chain. Callers pass the execution
 *  family (deployed testnets) where the mapping is the identity; mainnet-family ids still
 *  route through executionChainId, so the comparison holds across both id domains. */
export function bridgeExecutionReady(
  center: {
    source: string
    connected: boolean
    chainSupported: boolean
    chainId: number | null | undefined
    address: string | null | undefined
  },
  fromChain: number,
): boolean {
  return (
    center.source === 'real' &&
    center.connected &&
    center.chainSupported &&
    center.chainId != null &&
    center.address != null &&
    center.chainId === executionChainId(fromChain)
  )
}

export function BridgeDialog({
  locale,
  triggerLabel,
  assetSymbol,
  kind,
  chains,
  balancesByChain,
}: {
  locale: Locale
  triggerLabel: string
  assetSymbol: string
  /** Balance family the cross-chain legs read: credit rows read the GenesisCredit contracts,
   *  hardwiring uasset would mislabel their other-chain amounts. */
  kind: 'uasset' | 'credit';
  /** Selectable chains (execution family: the deployed testnets) */
  chains: Array<{ chainId: number; name: string }>;
  /** This asset's per-chain balances (source for the From-side Max; chains without balance are
   *  selectable but Max is unavailable). Rows carry the same execution ids as the chips — the
   *  sample repository re-homes samples onto the twins and the wallet probe reads the wallet
   *  chain directly — so the From pick and Max lookup line up with the chips. */
  balancesByChain: Array<{ chainId: number; name: string; amount: number }>;
}) {
  const copy = getCopy(locale).portfolio.assets
  const chainNameOf = (chainId: number): string | undefined =>
    chains.find((chain) => chain.chainId === chainId)?.name ??
    balancesByChain.find((row) => row.chainId === chainId)?.name
  const [fromChain, setFromChain] = useState(balancesByChain[0]?.chainId ?? chains[0]?.chainId ?? 1)
  const [toChain, setToChain] = useState(
    chains.find((chain) => chain.chainId !== (balancesByChain[0]?.chainId ?? 1))?.chainId ??
      chains[1]?.chainId ??
      1,
  )
  const [amount, setAmount] = useState('')
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click (the amount clears on landing); bridge done =
  // source-chain send confirmed, arrival is a separate later event.
  const [bridgeRows, setBridgeRows] = useState<TxSuccessRow[]>([])
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  useClearOnConfirmed(tx.display, () => setAmount(''))
  const executionReady = bridgeExecutionReady(center, fromChain)
  // Live bridge fee, create-form's registration-quote discipline (contract: fee quotes are
  // form-shaped panel data — the row renders once a real quote lands, no post-click backfill):
  // debounced re-quote whenever the send shape moves, gated on the dialog being open so a
  // closed dialog never spends RPC. The quote rides the wallet provider — only meaningful on
  // the from chain, the same gate that arms execution. The click path re-quotes and funds
  // msg.value with that fresh quote only.
  const [bridgeOpen, setBridgeOpen] = useState(false)
  // Sibling guard from ConvertDialog moves down with fromBalance (TDZ): the CTA is reachable on
  // testnet twins now, so an over-balance typed amount must not reach the wallet.
  const crossBalances = useCrossChainBalancesFor({
    symbol: assetSymbol,
    kind,
    chainIds: chains.map((chain) => chain.chainId),
    enabled: bridgeOpen,
  })
  const mergedBalances = mergeBridgeBalances(balancesByChain, chains, crossBalances)
  const fromBalance = mergedBalances.find((row) => row.chainId === fromChain)?.amount ?? null
  const { parsed, valid, overBalance } = amountGate(amount, fromBalance)
  // Structured fee (value + payment coin) so the render formats it locale-aware, the same
  // shape the create form's quote card carries
  const [bridgeFee, setBridgeFee] = useState<{ nativeFee: bigint; symbol: string } | null>(null)
  useEffect(() => {
    if (!bridgeOpen || !executionReady || !valid) {
      setBridgeFee(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const provider = getActiveEip1193Provider()
          const src = center.chainId != null ? getClientChainConfig(center.chainId) : null
          if (provider == null || src?.status !== 'ok' || src.config.contracts.status !== 'deployed') {
            // Same discipline as the dst guard below: an unquotable source shape drops
            // any row standing for the previous send shape.
            if (!cancelled) setBridgeFee(null)
            return
          }
          const uAsset = src.config.contracts.addresses[`UAsset.${assetSymbol}`] as Hex | undefined
          const dst = getClientChainConfig(executionChainId(toChain))
          if (uAsset == null || dst.status !== 'ok' || dst.config.contracts.status !== 'deployed') {
            // A guard hit leaves the current send shape unquotable: drop any fee row quoted
            // for the previous shape instead of letting it dangle (the row renders only
            // while a real quote stands for the current shape).
            if (!cancelled) setBridgeFee(null)
            return
          }
          const client = createPublicClient({
            chain: src.config.viemChain,
            transport: custom({ request: provider.request }),
          })
          const reader: ContractReader = {
            read: (readParams) => client.readContract(readParams) as Promise<unknown>,
          }
          const { decimals } = await readErc20Meta(reader, uAsset)
          const amountLD = toBaseUnits(amount, decimals)
          if (amountLD === 0n) {
            if (!cancelled) setBridgeFee(null)
            return
          }
          const sendParam = {
            dstEid: dst.config.layerZeroEid,
            to: padHex(center.address as Hex, { size: 32 }),
            amountLD,
            minAmountLD: amountLD,
            extraOptions: oftExecutorReceiveOptions(),
            composeMsg: '0x' as Hex,
            oftCmd: '0x' as Hex,
          }
          // quoteSend returns the MessagingFee struct (a single named tuple) — viem decodes
          // it to { nativeFee, lzTokenFee }; a positional destructure reads undefined off
          // the struct object.
          const { nativeFee } = (await reader.read({
            address: uAsset,
            abi: uAssetOftAbi,
            functionName: 'quoteSend',
            args: [sendParam, false],
          })) as unknown as { nativeFee: bigint }
          if (!cancelled) {
            setBridgeFee(
              nativeFee > 0n
                ? {
                    nativeFee,
                    symbol: src.config.viemChain.nativeCurrency.symbol,
                  }
                : null,
            )
          }
        } catch {
          if (!cancelled) setBridgeFee(null)
        }
      })()
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [bridgeOpen, executionReady, valid, fromChain, toChain, amount, assetSymbol, center.chainId, center.address])

  async function startBridgeReview(): Promise<void> {
    if (!executionReady || !valid || resolving) return
    setBridgeRows([
      { label: copy.bridgeFrom, value: chainNameOf(fromChain) ?? '—' },
      { label: copy.bridgeTo, value: chainNameOf(toChain) ?? '—' },
      {
        label: getCopy(locale).common.txSent,
        value: formatAmount(parsed, locale),
        symbol: assetSymbol,
      },
    ])
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = center.chainId
    if (!provider || !eoa || chainId == null) return
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
      setResolveFailed(true)
      return
    }
    const contracts = resolved.config.contracts.addresses
    const uAsset = contracts[`UAsset.${assetSymbol}`] as Hex | undefined
    const hook = contracts.MemeverseUniswapHook as Hex | undefined
    const kernel = resolved.config.kernel7702Implementation as Hex
    const dst = getClientChainConfig(executionChainId(toChain))
    if (!uAsset || !hook || dst.status !== 'ok' || dst.config.contracts.status !== 'deployed') {
      setResolveFailed(true)
      return
    }
    setResolving(true)
    setResolveFailed(false)
    try {
      const client = createPublicClient({
        chain: resolved.config.viemChain,
        transport: custom({ request: provider.request }),
      })
      const reader: ContractReader = {
        read: (readParams) => client.readContract(readParams) as Promise<unknown>,
      }
      const { decimals } = await readErc20Meta(reader, uAsset)
      const amountLD = toBaseUnits(amount, decimals)
      if (amountLD === 0n) throw new Error('typed amount below one base unit')
      const toBytes32 = padHex(eoa, { size: 32 })
      const sendParam = {
        dstEid: dst.config.layerZeroEid,
        to: toBytes32,
        amountLD,
        minAmountLD: amountLD,
        extraOptions: oftExecutorReceiveOptions(),
        composeMsg: '0x' as Hex,
        oftCmd: '0x' as Hex,
      }
      // OFT approvalRequired() is false (token() = address(this)): no approval leg.
      const { nativeFee } = (await reader.read({
        address: uAsset,
        abi: uAssetOftAbi,
        functionName: 'quoteSend',
        args: [sendParam, false],
      })) as unknown as { nativeFee: bigint }
      const action = oftSendCall(uAsset, sendParam, nativeFee, eoa, nativeFee)
      const { calls, calldata: batch } = buildSessionWrite({ hook, action })
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: uAsset,
          functionName: 'send',
          inputs: `${formatUnits(amountLD, decimals)} ${assetSymbol}`,
          minOutput: `${formatUnits(amountLD, decimals)} ${assetSymbol}`,
          fee: `${formatUnits(nativeFee, 18)} ${resolved.config.viemChain.nativeCurrency.symbol}`,
          gasPayer: eoa,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel,
        expectedChainId: chainId,
        batchCallData: batch,
        calls,
        value: nativeFee,
        quoteId: `bridge:${fromChain}:${toChain}:${amountLD}`,
        minOutput: amountLD.toString(),
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: true,
        writeScope: { kind: 'portfolio', chainId },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  const commonCopy = getCopy(locale).common
  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [
      { label: commonCopy.txSent, amount: formatAmount(parsed, locale), symbol: assetSymbol },
    ],
    output: [
      { label: commonCopy.txReceived, amount: formatAmount(parsed, locale), symbol: assetSymbol },
    ],
    rows: [
      { label: copy.bridgeFrom, value: chainNameOf(fromChain) ?? '—' },
      { label: copy.bridgeTo, value: chainNameOf(toChain) ?? '—' },
      ...(bridgeFee != null
        ? [
            {
              label: copy.bridgeFee,
              value: `${formatBaseUnits(bridgeFee.nativeFee, 18, locale)} ${bridgeFee.symbol}`,
            },
          ]
        : []),
    ],
  }

  return (
    <>
      <Dialog
        open={bridgeOpen}
        onOpenChange={(open) => {
          setBridgeOpen(open)
          // Opening re-anchors From to the wallet chain (the chain the send executes on) so
          // the balance row, Max and the fee quote arm without a manual re-pick after the
          // live probe swaps the SSR rows; To re-picks on collision
          if (!open) return
          const wallet = center.chainId
          if (wallet == null || !chains.some((chain) => chain.chainId === wallet)) return
          setFromChain(wallet)
          if (toChain === wallet) {
            const next = chains.find((chain) => chain.chainId !== wallet)
            if (next) setToChain(next.chainId)
          }
        }}
      >
      <DialogTrigger data-slot="button" render={<Button variant="outline" size="xs" />}>
        {triggerLabel}
      </DialogTrigger>
      <ActionDialogShell title={copy.bridgeTitle} closeLabel={getCopy(locale).common.close}>
        <div className="pf-dialog__chips" role="group" aria-label={copy.bridgeFrom}>
          {chains.map((chain) => (
            <button
              key={chain.chainId}
              type="button"
              data-selected={fromChain === chain.chainId || undefined}
              onClick={() => {
                setFromChain(chain.chainId)
                if (toChain === chain.chainId) {
                  const next = chains.find((item) => item.chainId !== chain.chainId)
                  if (next) setToChain(next.chainId)
                }
              }}
            >
              {copy.bridgeFrom} <ChainLogoMark chainId={chain.chainId} size={14} aria-hidden="true" /> {chain.name}
            </button>
          ))}
        </div>
        <div className="pf-dialog__chips" role="group" aria-label={copy.bridgeTo}>
          {chains
            .filter((chain) => chain.chainId !== fromChain)
            .map((chain) => (
              <button
                key={chain.chainId}
                type="button"
                data-selected={toChain === chain.chainId || undefined}
                onClick={() => setToChain(chain.chainId)}
              >
                {copy.bridgeTo} <ChainLogoMark chainId={chain.chainId} size={14} aria-hidden="true" /> {chain.name}
              </button>
            ))}
        </div>
        <AmountField
          locale={locale}
          label={copy.amount}
          balance={fromBalance}
          balanceLabel={copy.balance}
          maxLabel={copy.max}
          value={amount}
          onValue={setAmount}
          tokenSymbol={assetSymbol}
          ariaLabel={`${copy.amount} (${assetSymbol})`}
        />
        <DetailRows
          rows={[
            [
              copy.bridgeEstimate,
              valid ? (
                <span data-numeric>
                  {formatAmount(parsed, locale)} {assetSymbol}
                </span>
              ) : (
                '--'
              ),
            ],
          ]}
        />
        {/* Cross-chain fee block mirrors the create form's quote card: LayerZero mark + label +
            provenance ⓘ on the left, the native-coin value on the right; it renders only while
            a real quote stands for the current send shape (no placeholder, no backfill) */}
        {bridgeFee != null ? (
          <div className="create-fee">
            <div className="create-fee__row">
              <span className="create-fee__title">
                <span className="create-fee__label">
                  {/* Official LayerZero mark as a CSS mask over the cyan token — same asset
                      discipline as the create form (never redrawn) */}
                  <span className="create-fee__mark" aria-hidden="true" />
                  {copy.bridgeFee}
                </span>
                <Tooltip>
                  <TooltipTrigger
                    className="create-info create-fee__info"
                    aria-label={copy.bridgeFeeInfoTitle}
                  >
                    <Info aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent data-fee-tooltip="">
                    <div className="create-fee__tooltip">
                      <strong>{copy.bridgeFeeInfoTitle}</strong>
                      <p>{copy.bridgeFeeInfoBody}</p>
                      <span className="create-fee__powered">
                        {copy.bridgeFeePoweredBy}
                        <img
                          src="/brand/layerzero-wordmark.png"
                          alt={getCopy(locale).common.brandLayerZero}
                          width={46}
                          height={12}
                        />
                        {copy.bridgeFeePoweredSuffix}
                      </span>
                    </div>
                  </TooltipContent>
                </Tooltip>
              </span>
              <span className="create-fee__value" data-numeric>
                {formatBaseUnits(bridgeFee.nativeFee, 18, locale)} {bridgeFee.symbol}
              </span>
            </div>
          </div>
        ) : null}
        <DialogCta
          locale={locale}
          connected={connected}
          onConnect={toggle}
          onAction={() => void startBridgeReview()}
          label={copy.bridgeSend}
          disabled={!valid || overBalance || !executionReady || resolving || tx.running || confirm.preparing || confirm.open}
        />
        {resolveFailed ? (
          <p role="alert">{getCopy(locale).common.degrade.errorBody}</p>
        ) : null}
      </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.bridgeTitle}
        confirmLabel={copy.bridgeSend}
        review={confirmReview}
      />
      {/* Feedback pair (2026-10-26 弹窗序列纪律): progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). Bridge
          done = source-chain send confirmed; arrival follows separately. */}
      <TxProgressDialog
        locale={locale}
        title={copy.bridgeTitle}
        state={tx.display}
        open={tx.active && !successOpen}
        onDismiss={tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={copy.bridgeDoneTitle}
        lead={copy.bridgeDoneLead}
        accent={copy.bridgeDoneAccent}
        rows={bridgeRows}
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

// ---------------------------------------------------------------------------
// PSM convert (mechanism is a 1:1 swap; the title omits "1:1".
// Arrival is post-fee; the headroom row appears only on the Mint card)
// ---------------------------------------------------------------------------

export function ConvertDialog({
  locale,
  triggerLabel,
  uAssetSymbol,
  reserveSymbol,
  feeIn,
  feeOut,
  headroom,
  uAssetBalance,
  reserveBalance,
}: {
  locale: Locale
  triggerLabel: string
  uAssetSymbol: string
  reserveSymbol: string
  /** Mint fee (ratio); null = no pair sample → the headroom/fee rows fall back to slots */
  feeIn: number | null
  feeOut: number
  headroom: number | null
  uAssetBalance: number | null
  reserveBalance: number | null
}) {
  const copy = getCopy(locale).portfolio.assets
  const psm = usePsmSwap(locale, uAssetSymbol)
  const { connected, toggle } = psm
  const { tx, executionReady, resolving } = psm
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click (the amount clears on landing).
  const [convertRows, setConvertRows] = useState<TxSuccessRow[]>([])
  const [mode, setMode] = useState<'mint' | 'redeem'>('mint')
  const [amount, setAmount] = useState('')
  // Each mode pays a different token, so a carried-over amount would be read against the
  // other side's balance and fee; switching direction clears the field.
  const switchMode = (next: 'mint' | 'redeem') => {
    const effect = modeSwitch(mode, next)
    if (!effect.clearAmount) return
    setMode(effect.mode)
    setAmount('')
  }
  useClearOnConfirmed(tx.display, () => setAmount(''))
  const fee = mode === 'mint' ? feeIn : feeOut
  const balance = mode === 'mint' ? reserveBalance : uAssetBalance
  const balanceSymbol = mode === 'mint' ? reserveSymbol : uAssetSymbol
  const { parsed, valid, overBalance } = amountGate(amount, balance)
  const mintBlocked = mintBlockedByHeadroom(mode, headroom)

  const commonCopy = getCopy(locale).common
  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [
      { label: commonCopy.txYouPaid, amount: formatAmount(parsed, locale), symbol: balanceSymbol },
    ],
    output: [
      {
        label: commonCopy.txReceived,
        amount: `≈ ${formatAmount(parsed * (1 - (fee ?? 0)), locale)}`,
        symbol: mode === 'mint' ? uAssetSymbol : reserveSymbol,
      },
    ],
    rows: [
      { label: copy.convertRate, value: `1 ${uAssetSymbol} = 1 ${reserveSymbol}` },
      ...(fee != null
        ? [{ label: copy.convertFee, value: `${formatPercent(fee * 100, locale)}%` }]
        : []),
    ],
  }

  return (
    <>
      <Dialog>
      <DialogTrigger data-slot="button" render={<Button variant="outline" size="xs" />}>
        {triggerLabel}
      </DialogTrigger>
      <ActionDialogShell title={`${copy.convertTitle} · ${uAssetSymbol}`} closeLabel={getCopy(locale).common.close}>
        <div className="pf-dialog__chips" role="group">
          <button type="button" data-selected={mode === 'mint' || undefined} onClick={() => switchMode('mint')}>
            {copy.convertIn.replace('{u}', uAssetSymbol)}
          </button>
          <button type="button" data-selected={mode === 'redeem' || undefined} onClick={() => switchMode('redeem')}>
            {copy.convertOut.replace('{r}', reserveSymbol)}
          </button>
        </div>
        <AmountField
          locale={locale}
          label={copy.amount}
          balance={balance}
          balanceLabel={copy.balance}
          maxLabel={copy.max}
          value={amount}
          onValue={setAmount}
          tokenSymbol={balanceSymbol}
          ariaLabel={`${copy.amount} (${balanceSymbol})`}
        />
        <DetailRows
          rows={[
            [
              copy.convertRate,
              <span key="rate" data-numeric>
                1 {uAssetSymbol} = 1 {reserveSymbol}
              </span>,
            ],
            [
              copy.convertFee,
              fee == null ? (
                '--'
              ) : (
                <span key="fee" data-numeric>
                  {formatPercent(fee * 100, locale)}%
                </span>
              ),
            ],
            [
              copy.convertYouReceive,
              valid && fee != null ? (
                <span key="receive" data-numeric>
                  {formatAmount(parsed * (1 - fee), locale)}{' '}
                  {mode === 'mint' ? uAssetSymbol : reserveSymbol}
                </span>
              ) : (
                '--'
              ),
            ],
            // Mint cap headroom constrains only the Mint direction (PSM mint cap); not shown on the
            // Redeem card
            ...(mode === 'mint'
              ? ([
                  [
                    copy.convertHeadroom,
                    headroom == null ? (
                      '--'
                    ) : (
                      <span key="headroom" data-numeric>
                        {formatAmount(headroom, locale)} {uAssetSymbol}
                      </span>
                    ),
                  ],
                ] as [string, ReactNode][])
              : []),
          ]}
        />
        <DialogCta
          locale={locale}
          connected={connected}
          onConnect={toggle}
          onAction={() => {
            setConvertRows([
              {
                label: getCopy(locale).common.txYouPaid,
                value: formatAmount(parsed, locale),
                symbol: balanceSymbol,
              },
              {
                label: getCopy(locale).common.txReceived,
                value: `≈ ${formatAmount(parsed * (1 - (fee ?? 0)), locale)}`,
                symbol: mode === 'mint' ? uAssetSymbol : reserveSymbol,
              },
            ])
            void psm.start(mode === 'mint' ? 'mint' : 'redeem', amount, {
              paySymbol: balanceSymbol,
              outSymbol: mode === 'mint' ? uAssetSymbol : reserveSymbol,
              feeText: fee != null ? `${formatPercent(fee * 100, locale)}%` : '—',
            })
          }}
          label={copy.convertSubmit}
          disabled={!valid || mintBlocked || overBalance || !executionReady || resolving || tx.running || psm.confirm.preparing || psm.confirm.open}
        />
        {psm.resolveFailed ? (
          <p role="alert">{getCopy(locale).common.degrade.errorBody}</p>
        ) : null}
      </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={psm.confirm}
        title={`${copy.convertTitle} · ${uAssetSymbol}`}
        confirmLabel={copy.convertSubmit}
        review={confirmReview}
      />
      {/* Feedback pair (2026-10-26 弹窗序列纪律): progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={`${copy.convertTitle} · ${uAssetSymbol}`}
        state={tx.display}
        open={tx.active && !successOpen}
        onDismiss={tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={copy.convertDoneTitle}
        lead={copy.convertDoneLead}
        accent={copy.convertDoneAccent}
        rows={convertRows}
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) psm.confirm.reset()
        }}
      />
    </>
  )
}

// ---------------------------------------------------------------------------
// CDP redeem (the only debt-reducing path; returns the borrowed uAsset, collateral
// goes back to the wallet)
// ---------------------------------------------------------------------------

export function CdpRedeemDialog({
  locale,
  triggerLabel,
  uAssetSymbol,
  collateralSymbol,
  collateralAmount,
  debt,
  uAssetBalance,
  positionId,
  spAddress,
}: {
  locale: Locale
  triggerLabel: string
  uAssetSymbol: string
  collateralSymbol: string
  collateralAmount: number
  debt: number
  uAssetBalance: number | null
  /** Onchain position id (uint256): unresolved until user-position plumbing lands — none onchain. */
  positionId?: number
  /** Staking-position contract for this row: same plumbing gate as positionId. */
  spAddress?: Hex
}) {
  const copy = getCopy(locale).portfolio.positions
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt leg snapshotted at the click (the amount clears on landing).
  const [redeemRows, setRedeemRows] = useState<TxSuccessRow[]>([])
  const [amount, setAmount] = useState('')
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  useClearOnConfirmed(tx.display, () => setAmount(''))
  const parsed = Number(amount)
  const valid = Number.isFinite(parsed) && parsed > 0 && parsed <= debt
  // Position identity is still unplumbed (no onchain enumeration; needs graph user-positions
  // → adapter → zone). The dialog builds and executes the moment both props arrive.
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.chainSupported &&
    center.chainId != null &&
    center.address != null &&
    positionId != null &&
    spAddress != null

  async function startCdpRedeemReview(): Promise<void> {
    if (!executionReady || !valid || resolving || positionId == null || spAddress == null) return
    setRedeemRows([
      {
        label: getCopy(locale).common.txYouRepaid,
        value: formatAmount(parsed, locale),
        symbol: uAssetSymbol,
      },
    ])
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = center.chainId
    if (!provider || !eoa || chainId == null) return
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return
    const contracts = resolved.config.contracts.addresses
    const hook = contracts.MemeverseUniswapHook as Hex | undefined
    const kernel = resolved.config.kernel7702Implementation as Hex
    const uAsset = contracts[`UAsset.${uAssetSymbol}`] as Hex | undefined
    if (!hook || !uAsset) {
      setResolveFailed(true)
      return
    }
    setResolving(true)
    setResolveFailed(false)
    try {
      const client = createPublicClient({
        chain: resolved.config.viemChain,
        transport: custom({ request: provider.request }),
      })
      const reader: ContractReader = {
        read: (readParams) => client.readContract(readParams) as Promise<unknown>,
      }
      const position = (await reader.read({
        address: spAddress,
        abi: stakingPositionAbi,
        functionName: 'positions',
        args: [BigInt(positionId)],
      })) as unknown as {
        syStaked: bigint
        principalDebt: bigint
        accruedInterest: bigint
      }
      const totalDebt = position.principalDebt + position.accruedInterest
      if (totalDebt <= 0n) throw new Error('outrun: empty position')
      const { decimals } = await readErc20Meta(reader, uAsset)
      // full-repay classification ceils the display estimate: only when even the rounded-UP
      // debt fits the on-chain standing is the estimate certainly ≤ totalDebt
      const full = estimateBaseUnitsCeil(debt, decimals) <= totalDebt
      // Partial legs pro-rate ceil per the state machine (§3); full takes the whole standing.
      // The repayment numerator parses the raw input string (never its float re-stringified).
      const syRedeemed = full
        ? position.syStaked
        : (toBaseUnits(amount, decimals) * position.syStaked + totalDebt - 1n) / totalDebt
      // tokenOut = SY direct (no oracle, no slippage leg); minTokenOut = exact passes §4.
      const sy = (await reader.read({
        address: spAddress,
        abi: stakingPositionAbi,
        functionName: 'SY',
      })) as Hex
      const [principalPortion, interestPortion] = (await reader.read({
        address: spAddress,
        abi: stakingPositionAbi,
        functionName: 'previewRedeem',
        args: [BigInt(positionId), syRedeemed, sy],
      })) as unknown as [bigint, bigint]
      const pullAmount = principalPortion + interestPortion
      const [allowance] = await readAllowances(reader, eoa, [{ token: uAsset, spender: spAddress }])
      const approval =
        allowance < pullAmount
          ? approvalCall(uAsset, spAddress, pullAmount)
          : undefined
      const action = stakingRedeemCall(spAddress, {
        positionId: BigInt(positionId),
        syRedeemed,
        receiver: eoa,
        tokenOut: sy,
        minTokenOut: syRedeemed,
      })
      const { calls, calldata: batch } = buildSessionWrite({ hook, action, approval })
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: spAddress,
          functionName: 'redeem',
          inputs: `${formatUnits(pullAmount, decimals)} ${uAssetSymbol}`,
          minOutput: '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange: approval
              ? `${formatUnits(pullAmount, decimals)} ${uAssetSymbol}`
              : '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel,
        expectedChainId: chainId,
        batchCallData: batch,
        calls,
        quoteId: `cdp-redeem:${positionId}:${syRedeemed}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
        writeScope: { kind: 'portfolio', chainId },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  const commonCopy = getCopy(locale).common
  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [
      {
        label: commonCopy.txYouRepaid,
        amount: formatAmount(parsed, locale),
        symbol: uAssetSymbol,
      },
    ],
    output: [],
    rows: [
      { label: copy.cdpBorrowed, value: `${formatAmount(debt, locale)} ${uAssetSymbol}` },
      {
        label: copy.cdpCollateral,
        value: `${formatAmount(collateralAmount, locale)} ${collateralSymbol}`,
      },
      ...(positionId != null ? [{ label: 'Position', value: `#${positionId}` }] : []),
    ],
  }

  return (
    <>
      <Dialog>
      <DialogTrigger data-slot="button" render={<Button variant="outline" size="xs" />}>
        {triggerLabel}
      </DialogTrigger>
      <ActionDialogShell title={`${copy.cdpRedeem} · ${uAssetSymbol}`} closeLabel={getCopy(locale).common.close}>
        <AmountField
          locale={locale}
          label={copy.amount}
          balance={uAssetBalance}
          balanceLabel={copy.balance}
          maxLabel={copy.max}
          value={amount}
          onValue={setAmount}
          tokenSymbol={uAssetSymbol}
          ariaLabel={`${copy.amount} (${uAssetSymbol})`}
          // Redeem is a repay: the fill can't exceed the outstanding debt (the CTA gate
          // already rejects above-debt inputs — Max must prefill inside the same bound)
          maxValue={debt}
        />
        <DetailRows
          rows={[
            [
              copy.cdpBorrowed,
              <span key="debt" data-numeric>
                {formatAmount(debt, locale)} {uAssetSymbol}
              </span>,
            ],
            [
              copy.cdpCollateral,
              <span key="collateral" data-numeric>
                {formatAmount(collateralAmount, locale)} {collateralSymbol}
              </span>,
            ],
          ]}
        />
        <DialogCta
          locale={locale}
          connected={connected}
          onConnect={toggle}
          onAction={() => void startCdpRedeemReview()}
          label={copy.cdpRedeem}
          disabled={!valid || !executionReady || resolving || tx.running || confirm.preparing || confirm.open}
        />
        {resolveFailed ? (
          <p role="alert">{getCopy(locale).common.degrade.errorBody}</p>
        ) : null}
      </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={`${copy.cdpRedeem} · ${uAssetSymbol}`}
        confirmLabel={copy.cdpRedeem}
        review={confirmReview}
      />
      {/* Feedback pair (2026-10-26 弹窗序列纪律): progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={`${copy.cdpRedeem} · ${uAssetSymbol}`}
        state={tx.display}
        open={tx.active && !successOpen}
        onDismiss={tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={copy.cdpRedeemDoneTitle}
        lead={copy.cdpRedeemDoneLead}
        accent={copy.cdpRedeemDoneAccent}
        rows={redeemRows}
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

// ---------------------------------------------------------------------------
// USR deposit/withdraw (share-index conversion: deposit uAsset to get shares; withdraw shares to
// get uAsset)
// ---------------------------------------------------------------------------

export function UsrSavingsDialog({
  locale,
  triggerLabel,
  mode,
  vault,
  uAssetBalance,
}: {
  locale: Locale
  triggerLabel: string
  mode: 'deposit' | 'withdraw'
  vault: {
    shareSymbol: string
    uAssetSymbol: string
    rate: number
    rateActive: boolean
    myShares: number
    myAssets: number
  }
  uAssetBalance: number | null
}) {
  const copy = getCopy(locale).portfolio.savings
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click (the amount clears on landing): the moved amount
  // plus its share-index conversion on the other side.
  const [savingsRows, setSavingsRows] = useState<TxSuccessRow[]>([])
  const [amount, setAmount] = useState('')
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  useClearOnConfirmed(tx.display, () => setAmount(''))
  const parsed = Number(amount)
  const valid = Number.isFinite(parsed) && parsed > 0
  const index = vault.myShares > 0 ? vault.myAssets / vault.myShares : 1
  const vaultKey = `OutrunUSRVault.${vault.uAssetSymbol}`
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.chainSupported &&
    center.chainId != null &&
    center.address != null

  async function startUsrReview(): Promise<void> {
    if (!executionReady || !valid || resolving) return
    setSavingsRows([
      {
        label:
          mode === 'deposit'
            ? getCopy(locale).common.txYouDeposited
            : getCopy(locale).common.txYouWithdrew,
        value: formatAmount(parsed, locale),
        symbol: mode === 'deposit' ? vault.uAssetSymbol : vault.shareSymbol,
      },
      {
        label: getCopy(locale).common.txReceived,
        value: `≈ ${formatAmount(shareAmount(parsed, index, mode), locale)}`,
        symbol: mode === 'deposit' ? vault.shareSymbol : vault.uAssetSymbol,
      },
    ])
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = center.chainId
    if (!provider || !eoa || chainId == null) return
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return
    const contracts = resolved.config.contracts.addresses
    const vaultAddr = contracts[vaultKey] as Hex | undefined
    const uAssetAddr = contracts[`UAsset.${vault.uAssetSymbol}`] as Hex | undefined
    const hook = contracts.MemeverseUniswapHook as Hex | undefined
    const kernel = resolved.config.kernel7702Implementation as Hex
    if (!hook || !vaultAddr || !uAssetAddr) {
      setResolveFailed(true)
      return
    }
    setResolving(true)
    setResolveFailed(false)
    try {
      const client = createPublicClient({
        chain: resolved.config.viemChain,
        transport: custom({ request: provider.request }),
      })
      const reader: ContractReader = {
        read: (readParams) => client.readContract(readParams) as Promise<unknown>,
      }
      const [uAssetDecimals, shareDecimals] = await Promise.all([
        readErc20Meta(reader, uAssetAddr).then((meta) => meta.decimals),
        reader
          .read({ address: vaultAddr, abi: usrVaultAbi, functionName: 'decimals' })
          .then((value) => Number(value)),
      ])
      const amountBase =
        mode === 'deposit' ? toBaseUnits(amount, uAssetDecimals) : toBaseUnits(amount, shareDecimals)
      if (amountBase === 0n) throw new Error('typed amount below one base unit')
      const allowance =
        mode === 'deposit'
          ? ((await readAllowances(reader, eoa, [{ token: uAssetAddr, spender: vaultAddr }]))[0] ??
            0n)
          : 0n
      const approval =
        mode === 'deposit' && allowance < amountBase
          ? approvalCall(uAssetAddr, vaultAddr, amountBase)
          : undefined
      const action =
        mode === 'deposit'
          ? usrDepositCall(vaultAddr, amountBase, eoa)
          : usrRedeemCall(vaultAddr, amountBase, eoa, eoa)
      const { calls, calldata: batch } = buildSessionWrite({ hook, action, approval })
      const tokenSymbol = mode === 'deposit' ? vault.uAssetSymbol : vault.shareSymbol
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: vaultAddr,
          functionName: mode === 'deposit' ? 'deposit' : 'redeem',
          inputs: `${formatUnits(amountBase, mode === 'deposit' ? uAssetDecimals : shareDecimals)} ${tokenSymbol}`,
          minOutput: '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange:
            mode === 'deposit'
              ? approval
                  ? `${formatUnits(amountBase, uAssetDecimals)} ${vault.uAssetSymbol}`
                  : '—'
              : '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel,
        expectedChainId: chainId,
        batchCallData: batch,
        calls,
        quoteId: `usr:${vault.uAssetSymbol}:${mode}:${amountBase}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
        writeScope: { kind: 'portfolio', chainId },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  const commonCopy = getCopy(locale).common
  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [
      {
        label: mode === 'deposit' ? commonCopy.txYouDeposited : commonCopy.txYouWithdrew,
        amount: formatAmount(parsed, locale),
        symbol: mode === 'deposit' ? vault.uAssetSymbol : vault.shareSymbol,
      },
    ],
    output: [
      {
        label: commonCopy.txReceived,
        amount: `≈ ${formatAmount(shareAmount(parsed, index, mode), locale)}`,
        symbol: mode === 'deposit' ? vault.shareSymbol : vault.uAssetSymbol,
      },
    ],
  }

  return (
    <>
      <Dialog>
      <DialogTrigger data-slot="button" render={<Button variant="outline" />}>
        {triggerLabel}
      </DialogTrigger>
      <ActionDialogShell
        title={`${copy.badge} · ${vault.uAssetSymbol}`}
        closeLabel={getCopy(locale).common.close}
      >
        <AmountField
          locale={locale}
          label={copy.amount}
          balance={mode === 'deposit' ? uAssetBalance : vault.myShares}
          balanceLabel={copy.balance}
          maxLabel={copy.max}
          value={amount}
          onValue={setAmount}
          tokenSymbol={mode === 'deposit' ? vault.uAssetSymbol : vault.shareSymbol}
          ariaLabel={`${copy.amount} (${mode === 'deposit' ? vault.uAssetSymbol : vault.shareSymbol})`}
        />
        <DetailRows
          rows={[
            [
              copy.apy,
              <span key="rate" data-numeric data-state={vault.rateActive ? 'active' : 'inactive'}>
                {formatPercent(vault.rate * 100, locale)}%
              </span>,
            ],
            [
              copy.myDeposit,
              <span key="deposit" data-numeric>
                {formatAmount(vault.myAssets, locale)} {vault.uAssetSymbol}
              </span>,
            ],
          ]}
        />
        {valid ? (
          <p className="panel-note" data-numeric>
            {mode === 'deposit'
              ? `≈ ${formatAmount(shareAmount(parsed, index, 'deposit'), locale)} ${vault.shareSymbol}`
              : `≈ ${formatAmount(shareAmount(parsed, index, 'withdraw'), locale)} ${vault.uAssetSymbol}`}
          </p>
        ) : null}
        <DialogCta
          locale={locale}
          connected={connected}
          onConnect={toggle}
          onAction={() => void startUsrReview()}
          label={mode === 'deposit' ? copy.depositCta : copy.withdrawCta}
          disabled={!valid || !executionReady || resolving || tx.running || confirm.preparing || confirm.open}
        />
        {resolveFailed ? (
          <p role="alert">{getCopy(locale).common.degrade.errorBody}</p>
        ) : null}
      </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={`${copy.badge} · ${vault.uAssetSymbol}`}
        confirmLabel={mode === 'deposit' ? copy.depositCta : copy.withdrawCta}
        review={confirmReview}
      />
      {/* Feedback pair (2026-10-26 弹窗序列纪律): progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={`${copy.badge} · ${vault.uAssetSymbol}`}
        state={tx.display}
        open={tx.active && !successOpen}
        onDismiss={tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={mode === 'deposit' ? copy.depositDoneTitle : copy.withdrawDoneTitle}
        lead={mode === 'deposit' ? copy.depositDoneLead : copy.withdrawDoneLead}
        accent={copy.savingsDoneAccent}
        rows={savingsRows}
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

// ---------------------------------------------------------------------------
// Asset bottom action panel (mobile asset rows carry no inline buttons): triggered by a full-row
// hit layer, chain distribution detail + CTA row (children = the Convert/Bridge dialog triggers).
// Tapping a CTA does NOT collapse the panel — the nested dialog opens via its own base-ui Portal
// stacked above the panel. Only the ≤54rem hit layer is visible;
// desktop inline buttons stay the action path (the trigger cannot serve double duty, two independent
// instances open/close independently).
// ---------------------------------------------------------------------------

export function AssetActionsSheet({
  locale,
  title,
  triggerLabel,
  chains,
  children,
}: {
  locale: Locale
  title: string
  /** Hit layer accessible name (symbol + the asset-actions label, joined by a middle dot) */
  triggerLabel: string
  chains: Array<{ chainId: number; name: string; amount: number }>
  /** CTA row (Convert/Bridge dialog triggers) */
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        nativeButton={false}
        render={<div className="pf-asset-row__hit" />}
        aria-label={triggerLabel}
      />
      <SheetContent className="pf-asset-sheet">
        <div className="pol-mint ax-glow-card">
          <header className="pol-mint__head">
            <SheetTitle className="pol-mint__title">{title}</SheetTitle>
            <div className="pol-mint__controls">
              <SheetClose
                render={<button type="button" className="pol-mint__close" aria-label={getCopy(locale).common.close} />}
              >
                <X aria-hidden="true" size={17} />
              </SheetClose>
            </div>
          </header>
          <ul className="pf-asset-sheet__chains">
            {chains.map((chain) => (
              <li key={chain.chainId}>
                <span className="pf-asset-sheet__chain">
                  <ChainLogoMark chainId={chain.chainId} size={20} aria-hidden="true" />
                  <span>{chain.name}</span>
                </span>
                <span data-numeric>{formatAmount(chain.amount, locale, true)}</span>
              </li>
            ))}
          </ul>
          {/* CTA row = nested dialog triggers: the task dialog's Portal mounts stacked above the
              panel (iOS stack style); the panel keeps carrying the context — the panel must not
              collapse on click, the dialog tree unmounts with the panel content */}
          <div className="pf-asset-sheet__cta">{children}</div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
