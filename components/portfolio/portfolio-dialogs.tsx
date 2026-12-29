'use client'

/**
 * Portfolio action dialog family: bridge send / PSM mint / CDP redeem / USR deposit-withdraw.
 * The shell and field primitives (ActionDialogShell/AmountField/DetailRows/
 * DialogCta) live in components/global/action-dialogs.tsx, shared with the verse tx dialog
 * family (CSS language unchanged); CTAs follow the same semantics as VaultActions: disconnected =
 * a clickable Connect Wallet toggles connection, connected = the action arms the real
 * pipeline (prepare → Type-4 / wallet_sendCalls), disabled until execution
 * conditions hold (connection, chain, balance/allowance predicates).
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Info, X } from 'lucide-react'
import type { Locale, PsmPair } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useAccountCenter } from '../global/use-account-center'
import { usePageChain } from '../global/page-chain-provider'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { usePsmSwap } from '../global/use-psm-swap'
import { useWritePrewarm, specMatches } from '../global/write-prewarm'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { useRecordBridgeTransfer } from '../global/cross-chain-transfers'
import type { BridgeTransferDraft } from '@/lib/web3/cross-chain-transfer-journal'
import { TxConfirmDialog, useTxConfirm, type ConfirmReview } from '../global/tx-confirm-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import {
  readAllowances,
  readErc20Meta,
  readStaticCall,
  type ContractReader,
} from '@/lib/web3/execution-reads'
import { getTokenDecimals } from '../global/write-session'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import { executionChainId, getClientChainConfig } from '@/lib/web3/chains'
import { genesisCreditAbi, stakingPositionAbi, uAssetOftAbi } from '@/lib/web3/abis'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import {
  approvalCall,
  buildSessionWrite,
  oftExecutorReceiveOptions,
  oftSendCall,
  stakingRedeemCall,
  usrDepositCall,
  usrRedeemCall,
} from '@/lib/web3/session-actions'
import { oftContractKey } from '@/lib/web3/lz-retry'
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

/** Amount field gate shared by the bridge and PSM-mint dialogs: a typed amount is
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

/** Each mint/redeem direction pays a different token, so a carried-over amount would be read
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

/** Bridge CTA readiness: the portfolio is all-chain, so any selectable From chain is a
 *  valid send target. Readiness is the session alone; submission-time alignment
 *  (ensureExecutionChain) moves the wallet onto the chosen From chain before assembling. */
export function bridgeExecutionReady(center: {
  source: string
  connected: boolean
  address: string | null | undefined
}): boolean {
  return center.source === 'real' && center.connected && center.address != null
}

/** Deployment-table key of the OFT contract a row bridges with: credit rows move GenesisCredit
 * tokens, so they must read and send on the GenesisCredit contract, not the uAsset one. */
export function bridgeOftKey(kind: 'uasset' | 'credit', assetSymbol: string): string {
  return oftContractKey(kind, assetSymbol)
}

/** The exact send shape a journal handoff needs: a confirmed receipt alone cannot tell the
 * journal which OFT, chains and amount the user actually chose. */
type BridgeSendShape = {
  oft: Hex
  amountLD: bigint
  decimals: number
  srcChainId: number
  dstChainId: number
  dstEid: number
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
   *  selectable but Max is unavailable). Legs come from the on-chain balance reads and carry the
   *  same execution chain ids as the chips, so the From pick and Max lookup line up with the
   *  chips. */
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
  const ensureExecutionChain = useEnsureExecutionChain()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // The send shape snapshotted once the quote resolves: a confirmed receipt alone cannot tell the
  // journal which OFT, chains and amount the user actually chose.
  const sent = useRef<BridgeSendShape | null>(null)
  const [resolving, setResolving] = useState(false)
  // Locks the CTA while the click resolves the prewarmed spec (before startBridgeReview locks it).
  const [arming, setArming] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  useClearOnConfirmed(tx.display, () => setAmount(''))
  const executionReady = bridgeExecutionReady(center)
  // The review rendered by TxConfirmDialog is the live form, while the spec is snapshotted at
  // click. Lock the chips/input during the prewarm resolve, alignment and the pre-open gas quote
  // so a second edit cannot make the confirmation describe a different chain/amount than the
  // signed spec.
  const formLocked = arming || resolving || confirm.preparing || confirm.open
  // Live bridge fee, create-form's registration-quote discipline (contract: fee quotes are
  // form-shaped panel data — the row renders once a real quote lands, no post-click backfill):
  // debounced re-quote whenever the send shape moves, gated on the dialog being open so a
  // closed dialog never spends RPC. The quote rides the wallet provider — only meaningful on
  // the from chain, the same gate that arms execution. The click path re-quotes and funds
  // msg.value with that fresh quote only.
  const [bridgeOpen, setBridgeOpen] = useState(false)
  // Sibling guard from MintDialog moves down with fromBalance (TDZ): the CTA is reachable on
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
  // The fee is a network read (debounced quoteSend): the row and the CTA must say it is working.
  const [bridgeQuoting, setBridgeQuoting] = useState(false)
  // What the fee preview last read for a token on a chain: its decimals, reused by the click
  // path. Keyed by chain too — the same token address can be deployed on several chains, and
  // only the deployment that was actually read may be reused.
  const decimalsSeen = useRef<{ chainId: number; token: Hex; decimals: number } | null>(null)
  useEffect(() => {
    if (!bridgeOpen || !executionReady || !valid) {
      setBridgeFee(null)
      setBridgeQuoting(false)
      return
    }
    // A new shape invalidates the standing value immediately; the row turns into the pending face.
    setBridgeFee(null)
    setBridgeQuoting(true)
    let cancelled = false
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const srcChainId = executionChainId(fromChain)
          const resolvedSrc = getClientChainConfig(srcChainId)
          if (
            resolvedSrc.status !== 'ok' ||
            resolvedSrc.config.contracts.status !== 'deployed'
          ) {
            // Same discipline as the dst guard below: an unquotable source shape drops
            // any row standing for the previous send shape.
            if (!cancelled) setBridgeFee(null)
            return
          }
          const uAsset = resolvedSrc.config.contracts.addresses[
            bridgeOftKey(kind, assetSymbol)
          ] as Hex | undefined
          const oftAbi = kind === 'credit' ? genesisCreditAbi : uAssetOftAbi
          const dst = getClientChainConfig(executionChainId(toChain))
          if (uAsset == null || dst.status !== 'ok' || dst.config.contracts.status !== 'deployed') {
            // A guard hit leaves the current send shape unquotable: drop any fee row quoted
            // for the previous shape instead of letting it dangle (the row renders only
            // while a real quote stands for the current shape).
            if (!cancelled) setBridgeFee(null)
            return
          }
          // Preview reads the chosen source chain through the credential-free browser RPC:
          // the wallet may still sit on another chain, and the quote must not depend on it.
          const client = getBrowserReadClient(srcChainId)
          if (client == null) {
            if (!cancelled) setBridgeFee(null)
            return
          }
          const reader: ContractReader = {
            read: (readParams) => client.readContract(readParams) as Promise<unknown>,
          }
          const { decimals } = await readErc20Meta(reader, uAsset)
          if (!cancelled) decimalsSeen.current = { chainId: srcChainId, token: uAsset, decimals }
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
            abi: oftAbi,
            functionName: 'quoteSend',
            args: [sendParam, false],
          })) as unknown as { nativeFee: bigint }
          if (!cancelled) {
            setBridgeFee(
              nativeFee > 0n
                ? {
                    nativeFee,
                    symbol: resolvedSrc.config.viemChain.nativeCurrency.symbol,
                  }
                : null,
            )
          }
        } catch {
          if (!cancelled) setBridgeFee(null)
        } finally {
          if (!cancelled) setBridgeQuoting(false)
        }
      })()
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [bridgeOpen, executionReady, valid, fromChain, toChain, amount, assetSymbol, kind, center.address])

  // Layer 2: build this send (and measure its fee) while the draft is still. The click on the
  // same draft reuses the product; anything else builds at click time.
  const activeProvider = useActiveEip1193Provider()
  const prewarm = useWritePrewarm({
    enabled:
      bridgeOpen &&
      executionReady &&
      valid &&
      !overBalance &&
      !bridgeQuoting &&
      !arming &&
      !resolving &&
      !confirm.preparing &&
      !confirm.open,
    draftKey: `${fromChain}:${toChain}:${assetSymbol}:${kind}:${amount}`,
    account: center.address as string | null,
    // The spec signs the quoted `msg.value` verbatim (no headroom): reuse only while that
    // quote is fresh.
    maxAgeMs: 3_000,
    chainId: executionChainId(fromChain),
    provider: activeProvider,
    build: async () => {
      const prepared = await prepareBridge()
      if (prepared != null) confirm.prewarm(prepared.spec)
      return prepared
    },
  })

  type BridgePrepared = { spec: WriteSpec; sent: BridgeSendShape }

  /**
   * Reads + batch assembly for one send draft. No chain alignment and no UI state: the click
   * calls it after aligning the wallet, the background prewarm calls it while the user is
   * still typing. Returns null when the deployment cannot serve this send.
   */
  async function prepareBridge(): Promise<BridgePrepared | null> {
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    // The send executes on the chosen From chain — the portfolio is not scoped to the
    // header page chain; the wallet silently follows at submission time.
    const chainId = executionChainId(fromChain)
    if (!provider || !eoa) return null
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null
    const contracts = resolved.config.contracts.addresses
    const uAsset = contracts[bridgeOftKey(kind, assetSymbol)] as Hex | undefined
    const oftAbi = kind === 'credit' ? genesisCreditAbi : uAssetOftAbi
    const hook = contracts.MemeverseUniswapHook as Hex | undefined
    const kernel = resolved.config.kernel7702Implementation as Hex
    const dst = getClientChainConfig(executionChainId(toChain))
    if (!uAsset || !hook || dst.status !== 'ok' || dst.config.contracts.status !== 'deployed') {
      return null
    }
    const client = createPublicClient({
      chain: resolved.config.viemChain,
      transport: custom({ request: provider.request }),
    })
    const reader: ContractReader = {
      read: (readParams) => client.readContract(readParams) as Promise<unknown>,
    }
    // Decimals are a static fact the fee preview read for this very token moments ago; a
    // second read here only held the review card back by another round trip.
    const decimals =
      decimalsSeen.current?.chainId === chainId && decimalsSeen.current.token === uAsset
        ? decimalsSeen.current.decimals
        : (await readErc20Meta(reader, uAsset)).decimals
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
      abi: oftAbi,
      functionName: 'quoteSend',
      args: [sendParam, false],
    })) as unknown as { nativeFee: bigint }
    const sentShape: BridgeSendShape = {
      oft: uAsset,
      amountLD,
      decimals,
      srcChainId: chainId,
      dstChainId: executionChainId(toChain),
      dstEid: dst.config.layerZeroEid,
    }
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
    return { spec, sent: sentShape }
  }

  async function startBridgeReview(
    resolvePrepared?: () => Promise<BridgePrepared | null>,
  ): Promise<void> {
    if (!executionReady || !valid || resolving || bridgeQuoting) return
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    // The send executes on the chosen From chain — the portfolio is not scoped to the
    // header page chain; the wallet silently follows at submission time.
    const chainId = executionChainId(fromChain)
    if (!provider || !eoa) return
    // Locked and visibly busy from this line: the alignment below is a chain round trip too,
    // and a second click must not stage a parallel alignment.
    setResolving(true)
    setResolveFailed(false)
    try {
      if (!(await ensureExecutionChain(chainId))) {
        setResolveFailed(true)
        return
      }
      // A spec prewarmed while the draft was still is resolved only after this alignment
      // (a cold build must read the chain the send executes on) and accepted only for the
      // same chain and payer.
      const supplied = resolvePrepared ? await resolvePrepared() : null
      const usable =
        supplied != null && specMatches({ spec: supplied.spec, chainId, account: eoa })
      const ready = usable ? supplied : await prepareBridge()
      if (ready == null) {
        setResolveFailed(true)
        return
      }
      // The journal handoff reads the shape that was actually sent, not the form.
      sent.current = ready.sent
      // Never sign the bridge fee the window opened with: re-quote at Confirm. A higher fee
      // stages the fresh spec so the send carries enough native value for the hub.
      await confirm.request(ready.spec, {
        revalidate: async () => {
          const next = await prepareBridge()
          if (!next) throw new Error('outrun: bridge fee refresh failed')
          if ((next.spec.value ?? 0n) <= (ready.spec.value ?? 0n)) return null
          sent.current = next.sent
          return next.spec
        },
      })
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  // Source-chain confirmation only starts the crossing: record the send and let the status
  // window (mounted by the assets zone) narrate it until the destination chain executes.
  const handoffDraft: BridgeTransferDraft | null =
    successOpen && receipt?.hash != null && center.address != null && sent.current != null
      ? {
          srcTxHash: receipt.hash as Hex,
          account: center.address as Hex,
          ...sent.current,
          token: sent.current.oft,
          symbol: assetSymbol,
          tokenKind: kind,
          typedAmountLD: sent.current.amountLD,
          receiptLogs: receipt.logs ?? null,
          now: Date.now(),
        }
      : null
  useRecordBridgeTransfer(handoffDraft)
  // The receipt has been handed to the store: drop the gate so a later send's progress dialog is
  // not suppressed by a flag that no dialog owns any more.
  useEffect(() => {
    if (handoffDraft != null) setSuccessOpen(false)
  }, [handoffDraft, setSuccessOpen])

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
          // Closing discards the typed amount and any failed-attempt alert so a reopen starts
          // clean; From keeps the user's chain pick (the header page chain has no say here).
          // An in-flight alignment/write keeps its state: clearing it here would make a
          // late-opening confirmation describe the empty form instead of the staged spec.
          if (!open && !formLocked && !tx.running) {
            setAmount('')
            setResolveFailed(false)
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
              disabled={formLocked}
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
                disabled={formLocked}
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
          onValue={(next) => {
            if (!formLocked) setAmount(next)
          }}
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
        {bridgeQuoting || bridgeFee != null ? (
          <div className="create-fee" data-pending={bridgeQuoting || undefined}>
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
              {bridgeQuoting ? (
                <span className="create-fee__pending" role="status" aria-live="polite">
                  <span className="swap-panel__pending-spinner" aria-hidden="true" />
                  {copy.bridgeFeePending}
                </span>
              ) : (
                <span className="create-fee__value" data-numeric>
                  {formatBaseUnits(bridgeFee!.nativeFee, 18, locale)} {bridgeFee!.symbol}
                </span>
              )}
            </div>
          </div>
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
                // is built now inside startBridgeReview(). A failed prewarm never blocks.
                // Resolved after startBridgeReview aligned the wallet: a cold build must
                // read the chain the send executes on.
                await startBridgeReview(() => prewarm.resolve())
              } finally {
                setArming(false)
              }
            })()
          }}
          // The blocking reason rides the CTA's text (unified swap-panel convention).
          label={
            bridgeQuoting
              ? copy.bridgeFeePending
              : overBalance
                ? getCopy(locale).common.insufficientBalanceCta
                : copy.bridgeSend
          }
          busy={arming || resolving || confirm.preparing}
          disabled={
            !valid ||
            overBalance ||
            !executionReady ||
            bridgeQuoting ||
            arming ||
            resolving ||
            tx.running ||
            confirm.preparing ||
            confirm.open
          }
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
      {/* Feedback pair: progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). Bridge
          done = source-chain send confirmed; arrival follows separately. */}
      <TxProgressDialog
        locale={locale}
        title={copy.bridgeTitle}
        state={tx.display}
        txHash={tx.context.txHash}
        txChainId={tx.context.chainId}
        errorKind={tx.context.errorKind}
        submitted={tx.context.submitted}
        open={tx.active && !successOpen}
        onDismiss={tx.reset}
      />
    </>
  )
}

// ---------------------------------------------------------------------------
// PSM mint (mechanism is a 1:1 swap; the title omits "1:1".
// Arrival is post-fee; the headroom row appears only on the Mint card)
// ---------------------------------------------------------------------------

export function MintDialog({
  locale,
  triggerLabel,
  uAssetSymbol,
  reserveSymbol,
  chains,
  psmByChain,
  uAssetBalanceByChain,
  reserveBalancesByChain,
  defaultChainId,
}: {
  locale: Locale
  triggerLabel: string
  uAssetSymbol: string
  /** Fallback reserve symbol while the selected chain's pair has not landed */
  reserveSymbol: string
  /** Selectable chains (deployed testnets) */
  chains: Array<{ chainId: number; name: string }>
  /** PSM pair per chain for this uAsset family; null/absent = no readable pair there */
  psmByChain: Record<number, PsmPair | null>
  /** Wallet's balance of this uAsset per chain; null = unknown */
  uAssetBalanceByChain: Record<number, number | null>
  /** Wallet's reserve-token balances per chain, by symbol */
  reserveBalancesByChain: Record<number, Record<string, number>>
  /** Initial chain (the stored page chain, matching the wallet's silent-follow default) */
  defaultChainId: number
}) {
  const copy = getCopy(locale).portfolio.assets
  // The portfolio is all-chain: Mint picks its own chain here (the header selector is
  // absent on /portfolio) and every read/execution follows that pick. Prefer the default
  // chain's pair, else the first chain whose pair has landed.
  const [chainId, setChainId] = useState(() => {
    if (psmByChain[defaultChainId] != null) return defaultChainId
    return chains.find((chain) => psmByChain[chain.chainId] != null)?.chainId ?? defaultChainId
  })
  const pair = psmByChain[chainId] ?? null
  const activeReserveSymbol = pair?.reserveSymbol ?? reserveSymbol
  const psm = usePsmSwap(locale, uAssetSymbol, chainId)
  const { connected, toggle } = psm
  const { tx, executionReady, resolving } = psm
  // Same live-review/spec snapshot discipline as Bridge: freeze chain/direction/amount while
  // the wallet aligns and the pre-open gas quote runs.
  // Locks the CTA while the click resolves the prewarmed spec (before psm.start locks it).
  const [arming, setArming] = useState(false)
  const formLocked = resolving || arming || psm.confirm.preparing || psm.confirm.open
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click (the amount clears on landing).
  const [mintRows, setMintRows] = useState<TxSuccessRow[]>([])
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
  // A chain move changes both balance legs and the pair — the carried amount belongs to the
  // previous chain, so it clears like a direction switch.
  const switchChain = (next: number) => {
    if (next === chainId) return
    setChainId(next)
    setAmount('')
  }
  useClearOnConfirmed(tx.display, () => setAmount(''))
  const fee = pair == null ? null : mode === 'mint' ? pair.feeIn : pair.feeOut
  const headroom = pair?.headroom ?? null
  const balance =
    mode === 'mint'
      ? pair == null
        ? null
        : reserveBalancesByChain[chainId]?.[pair.reserveSymbol] ?? null
      : uAssetBalanceByChain[chainId] ?? null
  const balanceSymbol = mode === 'mint' ? activeReserveSymbol : uAssetSymbol
  const { parsed, valid, overBalance } = amountGate(amount, balance)
  const mintBlocked = mintBlockedByHeadroom(mode, headroom)
  // Layer 2: build this mint/redeem (and measure its fee) while the draft is still. The
  // click on the same draft reuses the product; anything else builds at click time.
  const activeProvider = useActiveEip1193Provider()
  const prewarmLabels = {
    paySymbol: balanceSymbol,
    outSymbol: mode === 'mint' ? uAssetSymbol : activeReserveSymbol,
    feeText: fee != null ? `${formatPercent(fee * 100, locale)}%` : '—',
  }
  const prewarm = useWritePrewarm({
    enabled:
      valid &&
      !mintBlocked &&
      !overBalance &&
      executionReady &&
      !arming &&
      !resolving &&
      !psm.confirm.preparing &&
      !psm.confirm.open,
    // The key must identify the asset too: every uAsset row mounts its own MintDialog and
    // the prewarm cache is shared across them.
    draftKey: `${chainId}:${uAssetSymbol}:${mode}:${amount}`,
    account: psm.center.address,
    // The spec also freezes the allowance decision: same freshness bound as the market hosts.
    maxAgeMs: 3_000,
    chainId,
    provider: activeProvider,
    build: async () => {
      const prepared = await psm.prepare(mode === 'mint' ? 'mint' : 'redeem', amount, prewarmLabels, {
        previewQuote: false,
      })
      if (prepared != null) psm.confirm.prewarm(prepared.spec)
      return prepared
    },
  })
  const chainName = chains.find((chain) => chain.chainId === chainId)?.name ?? '—'
  // An unlanded pair has no fee to net out; showing the full face amount would overstate
  // the receive. The detail rows already render '--' in that state.
  const receiveDisplay =
    fee == null ? '--' : `≈ ${formatAmount(parsed * (1 - fee), locale)}`

  const commonCopy = getCopy(locale).common
  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input: [
      { label: commonCopy.txYouPaid, amount: formatAmount(parsed, locale), symbol: balanceSymbol },
    ],
    output: [
      {
        label: commonCopy.txReceived,
        amount: receiveDisplay,
        symbol: mode === 'mint' ? uAssetSymbol : activeReserveSymbol,
      },
    ],
    rows: [
      { label: copy.mintChain, value: chainName },
      { label: copy.mintRate, value: `1 ${uAssetSymbol} = 1 ${activeReserveSymbol}` },
      ...(fee != null
        ? [{ label: copy.mintFee, value: `${formatPercent(fee * 100, locale)}%` }]
        : []),
    ],
  }

  // Receipt legs at click time; the echo stream needs the pair's token addresses/decimals.
  // The pair is null until the pre-read lands, hence the same builder runs again from
  // onResolvedPair with the pair this click resolved.
  const mintRowsWith = (
    pair: {
      reserveToken: Hex
      uAsset: Hex
      reserveDecimals: number
      uAssetDecimals: number
    } | null,
  ): TxSuccessRow[] => {
    const eoa = psm.center.address as Hex | null
    const echo =
      eoa != null && pair != null
        ? mode === 'mint'
          ? {
              pay: {
                eoa,
                token: pair.reserveToken,
                side: 'out' as const,
                decimals: pair.reserveDecimals,
              },
              receive: {
                eoa,
                token: pair.uAsset,
                side: 'in' as const,
                decimals: pair.uAssetDecimals,
              },
            }
          : {
              pay: {
                eoa,
                token: pair.uAsset,
                side: 'out' as const,
                decimals: pair.uAssetDecimals,
              },
              receive: {
                eoa,
                token: pair.reserveToken,
                side: 'in' as const,
                decimals: pair.reserveDecimals,
              },
            }
        : null
    return [
      {
        label: getCopy(locale).common.txYouPaid,
        value: formatAmount(parsed, locale),
        symbol: balanceSymbol,
        echo: echo?.pay,
      },
      {
        label: getCopy(locale).common.txReceived,
        value: receiveDisplay,
        symbol: mode === 'mint' ? uAssetSymbol : activeReserveSymbol,
        echo: echo?.receive,
      },
    ]
  }

  // Named after the direction that is showing, with the asset it delivers: the PSM's mint is a
  // mint, its redeem a redeem — one "convert" word for both read as neither.
  const flowTitle = `${mode === 'mint' ? copy.mintTitle : copy.redeemTitle} · ${
    mode === 'mint' ? uAssetSymbol : activeReserveSymbol
  }`
  const flowVerb = mode === 'mint' ? copy.mintSubmit : copy.redeemSubmit

  return (
    <>
      <Dialog>
      <DialogTrigger data-slot="button" render={<Button variant="outline" size="xs" />}>
        {triggerLabel}
      </DialogTrigger>
      <ActionDialogShell title={flowTitle} closeLabel={getCopy(locale).common.close}>
        {chains.length > 1 ? (
          <div className="pf-dialog__chips" role="group" aria-label={copy.mintChain}>
            {chains.map((chain) => (
              <button
                key={chain.chainId}
                type="button"
                data-selected={chainId === chain.chainId || undefined}
                aria-pressed={chainId === chain.chainId}
                disabled={formLocked}
                onClick={() => switchChain(chain.chainId)}
              >
                <ChainLogoMark chainId={chain.chainId} size={14} aria-hidden="true" /> {chain.name}
              </button>
            ))}
          </div>
        ) : null}
        <div className="pf-dialog__chips" role="group">
          <button
            type="button"
            data-selected={mode === 'mint' || undefined}
            aria-pressed={mode === 'mint'}
            disabled={formLocked}
            onClick={() => switchMode('mint')}
          >
            {copy.mintIn.replace('{u}', uAssetSymbol)}
          </button>
          <button
            type="button"
            data-selected={mode === 'redeem' || undefined}
            aria-pressed={mode === 'redeem'}
            disabled={formLocked}
            onClick={() => switchMode('redeem')}
          >
            {copy.redeemOut.replace('{r}', activeReserveSymbol)}
          </button>
        </div>
        <AmountField
          locale={locale}
          label={copy.amount}
          balance={balance}
          balanceLabel={copy.balance}
          maxLabel={copy.max}
          value={amount}
          onValue={(next) => {
            if (!formLocked) setAmount(next)
          }}
          tokenSymbol={balanceSymbol}
          ariaLabel={`${copy.amount} (${balanceSymbol})`}
        />
        <DetailRows
          rows={[
            [
              copy.mintRate,
              <span key="rate" data-numeric>
                1 {uAssetSymbol} = 1 {activeReserveSymbol}
              </span>,
            ],
            [
              copy.mintFee,
              fee == null ? (
                '--'
              ) : (
                <span key="fee" data-numeric>
                  {formatPercent(fee * 100, locale)}%
                </span>
              ),
            ],
            [
              copy.mintYouReceive,
              valid && fee != null ? (
                <span key="receive" data-numeric>
                  {formatAmount(parsed * (1 - fee), locale)}{' '}
                  {mode === 'mint' ? uAssetSymbol : activeReserveSymbol}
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
                    copy.mintHeadroom,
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
            if (arming || resolving) return
            // Echo legs ride the click-time rows: the receipt's Transfers replace the
            // quoted pay/receive figures. Until the pre-read lands the pair is absent, so
            // the hook hands the click-resolved pair back for the same rows.
            setMintRows(mintRowsWith(psm.pair))
            setArming(true)
            void (async () => {
              try {
                // A prewarmed spec for this draft and chain is used as-is; anything else is
                // built now inside psm.start(). A failed prewarm never blocks the click.
                // Resolved after psm.start aligned the wallet: a cold build must read the
                // chain the send executes on.
                await psm.start(
                  mode === 'mint' ? 'mint' : 'redeem',
                  amount,
                  prewarmLabels,
                  {
                    onResolvedPair: (pair) => setMintRows(mintRowsWith(pair)),
                    // The card already shows the receive figure it computes itself: a second
                    // quote pair on the click only delayed the review card by two round trips.
                    previewQuote: false,
                    resolvePrepared: () => prewarm.resolve(),
                  },
                )
              } finally {
                setArming(false)
              }
            })()
          }}
          // The blocking reason rides the CTA's text (unified swap-panel convention).
          label={overBalance ? getCopy(locale).common.insufficientBalanceCta : flowVerb}
          busy={arming || resolving || psm.confirm.preparing}
          disabled={!valid || mintBlocked || overBalance || !executionReady || tx.running || psm.confirm.open}
        />
        {psm.resolveFailed ? (
          <p role="alert">{getCopy(locale).common.degrade.errorBody}</p>
        ) : null}
      </ActionDialogShell>
      </Dialog>
      <TxConfirmDialog
        locale={locale}
        confirm={psm.confirm}
        title={flowTitle}
        confirmLabel={flowVerb}
        review={confirmReview}
      />
      {/* Feedback pair: progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={flowTitle}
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
        title={mode === 'mint' ? copy.mintDoneTitle : copy.redeemDoneTitle}
        lead={mode === 'mint' ? copy.mintDoneLead : copy.redeemDoneLead}
        accent={copy.mintDoneAccent}
        rows={mintRows}
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        receiptLogs={receipt?.logs ?? null}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) psm.confirm.reset()
        }}
      />
    </>
  )
}

/** Chain a chain-bound dialog executes on: the row's chain when its zone passed one (the
 *  portfolio is all-chain — a CDP position or USR vault lives on one chain), else the page
 *  chain. Pure — pinned by the suite. */
export function executionChainOf(
  rowChainId: number | undefined,
  pageChainId: number | null | undefined,
): number | null {
  return rowChainId ?? pageChainId ?? null;
}

/** Position standing from a `positions(id)` read. The function declares five named outputs
 *  (owner, syStaked, principalDebt, accruedInterest, lastRate): viem hands back a positional
 *  array here, so the fields are read BY POSITION (named access on that array reads undefined
 *  and the BigInt math downstream throws). Pure — pinned by the suite. */
export function cdpStandingOf(value: unknown): {
  syStaked: bigint;
  principalDebt: bigint;
  accruedInterest: bigint;
} {
  const tuple = (
    Array.isArray(value) ? value : value !== null && typeof value === 'object' ? Object.values(value) : []
  ) as readonly unknown[];
  return {
    syStaked: BigInt(String(tuple[1] ?? 0n)),
    principalDebt: BigInt(String(tuple[2] ?? 0n)),
    accruedInterest: BigInt(String(tuple[3] ?? 0n)),
  };
}

/** SY to burn for an ENTERED repayment. Partial legs pro-rate ceil per the state machine (§3);
 *  an entered amount past the standing debt takes the whole position (an amount equal to it
 *  resolves to the whole standing through the pro-rata anyway). Pure — pinned by the suite. */
export function cdpRedeemShape(input: {
  amount: string;
  syStaked: bigint;
  principalDebt: bigint;
  accruedInterest: bigint;
  decimals: number;
}): { syRedeemed: bigint; totalDebt: bigint } {
  const totalDebt = input.principalDebt + input.accruedInterest;
  // Full-repay classification ceils the display estimate of the ENTERED amount: only when even
  // the rounded-UP entry fits the on-chain standing is the partial leg certainly ≤ totalDebt.
  const full = estimateBaseUnitsCeil(Number(input.amount), input.decimals) > totalDebt;
  // The repayment numerator parses the raw input string (never its float re-stringified).
  const syRedeemed = full
    ? input.syStaked
    : (toBaseUnits(input.amount, input.decimals) * input.syStaked + totalDebt - 1n) / totalDebt;
  return { syRedeemed, totalDebt };
}

/** Cumulative-rate unit of the staking position's interest math (RAY in the contract). */
const STAKING_RAY = 10n ** 27n;

/** The staking position's per-second duty cap (`OutrunStakingPositionUpgradeable.DUTY_CAP`,
 *  ~15%/yr): the fastest rate `setDuty` can install, so a margin priced at it holds whatever
 *  the live duty is — no rate read, no assumption about governance timing. An upgrade that
 *  lifts the cap has to move this mirror with the ABI manifest. */
const STAKING_DUTY_CAP = 1000000004431822129783699001n;

/** How long a staged redeem spec is priced for: the spec's own one-hour validity plus the
 *  wallet prompt and inclusion after the last allowed confirmation (the confirm window refuses
 *  to send past the spec deadline, so this is the whole exposure). The batch revokes the
 *  approval once the redeem lands, so the width costs nothing beyond one transaction. */
export const CDP_REDEEM_APPROVAL_WINDOW_SECONDS = 4_500;

/** Allowance the redeem needs. `previewRedeem` prices the legs at the read's block while
 *  `redeem` settles them at its own, and pending interest keeps compounding every second — a
 *  quote issued now is already short when the batch lands, and both legs share one allowance.
 *  The margin is the contract's own accrual at its duty cap over the spec window (principal ×
 *  cap^seconds in RAY, rounded up, plus the ceil leg split): the smallest amount that cannot
 *  under-approve, never a blanket headroom and never unlimited. The caller revokes it in the
 *  same batch, so no allowance outlives the redeem.
 *  Pure — pinned by the suite. */
export function cdpRedeemApprovalOf(input: {
  pullAmount: bigint;
  principalDebt: bigint;
  seconds?: number;
}): bigint {
  const seconds = BigInt(input.seconds ?? CDP_REDEEM_APPROVAL_WINDOW_SECONDS);
  if (seconds <= 0n || input.principalDebt <= 0n) return input.pullAmount;
  const growth = rpowRay(STAKING_DUTY_CAP, seconds) - STAKING_RAY;
  return input.pullAmount + (input.principalDebt * growth + STAKING_RAY - 1n) / STAKING_RAY;
}

/** Compounding factor in RAY: the contract's `_rpow` step for step (half-up per squaring), so
 *  the margin is the accrual the executor will apply and not an approximation of it. */
function rpowRay(x: bigint, n: bigint): bigint {
  let z = STAKING_RAY;
  let base = x;
  let exp = n;
  while (exp > 0n) {
    if (exp & 1n) z = (z * base + STAKING_RAY / 2n) / STAKING_RAY;
    base = (base * base + STAKING_RAY / 2n) / STAKING_RAY;
    exp >>= 1n;
  }
  return z;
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
  chainId: rowChainId,
  open,
  onOpenChange,
}: {
  locale: Locale
  /** Trigger label for uncontrolled mode; omitted when the parent owns the row triggers. */
  triggerLabel?: string
  uAssetSymbol: string
  collateralSymbol: string
  collateralAmount: number
  debt: number
  uAssetBalance: number | null
  /** The chain this row's position lives on (the portfolio is all-chain): the redeem executes
   *  on it and the wallet follows silently. Absent = the page chain. */
  chainId?: number
  /** Onchain position id (uint256): unresolved until user-position plumbing lands — none onchain. */
  positionId?: number
  /** Staking-position contract for this row: same plumbing gate as positionId. */
  spAddress?: Hex
  /** Controlled mode: omit the built-in trigger and let the parent drive visibility. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const copy = getCopy(locale).portfolio.positions
  const center = useAccountCenter()
  const { pageChainId } = usePageChain()
  const ensureExecutionChain = useEnsureExecutionChain()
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
  // Over-balance rides the CTA (unified swap-panel convention): the repay leg pays the
  // wallet's own uAsset, so the balance gate belongs on the button with the debt bound.
  const { overBalance } = amountGate(amount, uAssetBalance)
  // Position identity is still unplumbed (no onchain enumeration; needs graph user-positions
  // → adapter → zone). The dialog builds and executes the moment both props arrive.
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    positionId != null &&
    spAddress != null
  // The confirmation renders the live form while the spec is snapshotted at the click: lock the
  // field during alignment and the pre-open gas quote so a second edit cannot make it describe a
  // different amount than the signed batch (Bridge/Mint hold the same line).
  const formLocked = resolving || confirm.preparing || confirm.open

  async function startCdpRedeemReview(): Promise<void> {
    if (!executionReady || !valid || resolving || positionId == null || spAddress == null) return
    const repaidDisplay = formatAmount(parsed, locale)
    setRedeemRows([
      {
        label: getCopy(locale).common.txYouRepaid,
        value: repaidDisplay,
        symbol: uAssetSymbol,
      },
    ])
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = executionChainOf(rowChainId, pageChainId)
    if (!provider || !eoa || chainId == null) return
    // Locked and visibly busy from here: the alignment below is a chain round trip too, and a
    // second click must not start a second preparation. Every exit past this point releases it.
    setResolving(true)
    setResolveFailed(false)
    try {
      if (!(await ensureExecutionChain(chainId))) {
        setResolveFailed(true)
        return
      }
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
      const client = createPublicClient({
        chain: resolved.config.viemChain,
        transport: custom({ request: provider.request }),
      })
      const reader: ContractReader = {
        read: (readParams) => client.readContract(readParams) as Promise<unknown>,
      }
      // Click-path budget (performance.md · 点击链路 RPC 预算): every amount-independent read
      // goes in ONE parallel round — the position, the uAsset decimals (chain+token cache),
      // the SY address (deployment constant) and the allowance. Only previewRedeem depends on
      // the entered amount, so it is the single second round.
      const [positionValue, decimals, sy, allowances] = await Promise.all([
        reader.read({
          address: spAddress,
          abi: stakingPositionAbi,
          functionName: 'positions',
          args: [BigInt(positionId)],
        }),
        getTokenDecimals(reader, chainId, uAsset),
        readStaticCall<Hex>(reader, chainId, {
          address: spAddress,
          abi: stakingPositionAbi,
          functionName: 'SY',
        }),
        readAllowances(reader, eoa, [{ token: uAsset, spender: spAddress }]),
      ]);
      const position = cdpStandingOf(positionValue)
      const totalDebt = position.principalDebt + position.accruedInterest
      if (totalDebt <= 0n) throw new Error('outrun: empty position')
      // Echo stream resolvable now: the same click-time display re-sets with the uAsset
      // address so the receipt's real Transfer replaces the quote on the success dialog.
      setRedeemRows([
        {
          label: getCopy(locale).common.txYouRepaid,
          value: repaidDisplay,
          symbol: uAssetSymbol,
          echo: { eoa, token: uAsset, side: 'out' as const, decimals },
        },
      ])
      // Partial legs pro-rate ceil per the state machine (§3); full takes the whole standing.
      const { syRedeemed } = cdpRedeemShape({
        amount,
        syStaked: position.syStaked,
        principalDebt: position.principalDebt,
        accruedInterest: position.accruedInterest,
        decimals,
      })
      // tokenOut = SY direct (no oracle, no slippage leg); minTokenOut = exact passes §4.
      const [principalPortion, interestPortion] = (await reader.read({
        address: spAddress,
        abi: stakingPositionAbi,
        functionName: 'previewRedeem',
        args: [BigInt(positionId), syRedeemed, sy],
      })) as unknown as [bigint, bigint]
      const pullAmount = principalPortion + interestPortion
      // The quote is priced at this block; the redeem settles at its own, so the approval covers
      // the accrual to inclusion (see cdpRedeemApprovalOf) and is revoked once the redeem lands.
      const approvalAmount = cdpRedeemApprovalOf({
        pullAmount,
        principalDebt: position.principalDebt,
      })
      const allowance = allowances[0] ?? 0n
      const approval =
        allowance < approvalAmount
          ? approvalCall(uAsset, spAddress, approvalAmount)
          : undefined
      const action = stakingRedeemCall(spAddress, {
        positionId: BigInt(positionId),
        syRedeemed,
        receiver: eoa,
        tokenOut: sy,
        minTokenOut: syRedeemed,
      })
      // Approval → redeem → approve(0) in one batch: the margin above is only a within-
      // transaction cap, so no allowance outlives the redeem (the swap flows' cleanup leg).
      const { calls, calldata: batch } = buildSessionWrite({
        hook,
        action,
        approval,
        ...(approval ? { postActions: [approvalCall(uAsset, spAddress, 0n)] } : {}),
      })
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
          // Net effect of the batch is zero: the approve and its revoke ride the same
          // transaction (the flash-swap flows' reporting convention).
          authorizationChange: '—',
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

  const controlled = open !== undefined
  return (
    <>
      <Dialog
        {...(controlled ? { open, onOpenChange } : {})}
      >
      {!controlled ? (
        <DialogTrigger data-slot="button" render={<Button variant="outline" size="xs" />}>
          {triggerLabel ?? copy.cdpRedeem}
        </DialogTrigger>
      ) : null}
      <ActionDialogShell title={`${copy.cdpRedeem} · ${uAssetSymbol}`} closeLabel={getCopy(locale).common.close}>
        <AmountField
          locale={locale}
          label={copy.amount}
          balance={uAssetBalance}
          balanceLabel={copy.balance}
          maxLabel={copy.max}
          value={amount}
          onValue={(next) => {
            if (!formLocked) setAmount(next)
          }}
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
          label={overBalance ? getCopy(locale).common.insufficientBalanceCta : copy.cdpRedeem}
          busy={resolving || confirm.preparing}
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
        title={`${copy.cdpRedeem} · ${uAssetSymbol}`}
        confirmLabel={copy.cdpRedeem}
        review={confirmReview}
      />
      {/* Feedback pair: progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={`${copy.cdpRedeem} · ${uAssetSymbol}`}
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
        title={copy.cdpRedeemDoneTitle}
        lead={copy.cdpRedeemDoneLead}
        accent={copy.cdpRedeemDoneAccent}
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
  chainId: rowChainId,
}: {
  locale: Locale
  triggerLabel: string
  mode: 'deposit' | 'withdraw'
  /** The chain this card's vault lives on (the portfolio is all-chain): the deposit/withdraw
   *  executes on it and the wallet follows silently. Absent = the page chain. */
  chainId?: number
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
  const { pageChainId } = usePageChain()
  const ensureExecutionChain = useEnsureExecutionChain()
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
  // The balance the typed amount is spent from (deposit pays uAsset, withdraw pays shares);
  // its over-balance rides the CTA (unified swap-panel convention) instead of a field row.
  const payBalance = mode === 'deposit' ? uAssetBalance : vault.myShares
  const { overBalance } = amountGate(amount, payBalance)
  const index = vault.myShares > 0 ? vault.myAssets / vault.myShares : 1
  const vaultKey = `OutrunUSRVault.${vault.uAssetSymbol}`
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null
  // The confirmation renders the live form while the spec is snapshotted at the click: lock the
  // field during alignment and the pre-open gas quote so a second edit cannot make it describe a
  // different amount than the signed batch (Bridge/Mint hold the same line).
  const formLocked = resolving || confirm.preparing || confirm.open

  async function startUsrReview(): Promise<void> {
    if (!executionReady || !valid || resolving) return
    // Receipt rows for the savings echo: `streams` enriches both legs once the decimals
    // resolve (null on the early click call — the confirm stage paints quotes only).
    const movedDisplay = formatAmount(parsed, locale)
    const convertedDisplay = `≈ ${formatAmount(shareAmount(parsed, index, mode), locale)}`
    const savingsRowsWith = (
      streams: null | {
        eoa: Hex
        uAsset: Hex
        uAssetDecimals: number
        vault: Hex
        shareDecimals: number
      },
    ): TxSuccessRow[] => [
      {
        label:
          mode === 'deposit'
            ? getCopy(locale).common.txYouDeposited
            : getCopy(locale).common.txYouWithdrew,
        value: movedDisplay,
        symbol: mode === 'deposit' ? vault.uAssetSymbol : vault.shareSymbol,
        ...(streams
          ? {
              echo:
                mode === 'deposit'
                  ? {
                      eoa: streams.eoa,
                      token: streams.uAsset,
                      side: 'out' as const,
                      decimals: streams.uAssetDecimals,
                    }
                  : {
                      eoa: streams.eoa,
                      token: streams.vault,
                      side: 'out' as const,
                      decimals: streams.shareDecimals,
                    },
            }
          : {}),
      },
      {
        label: getCopy(locale).common.txReceived,
        value: convertedDisplay,
        symbol: mode === 'deposit' ? vault.shareSymbol : vault.uAssetSymbol,
        ...(streams
          ? {
              echo:
                mode === 'deposit'
                  ? {
                      eoa: streams.eoa,
                      token: streams.vault,
                      side: 'in' as const,
                      decimals: streams.shareDecimals,
                    }
                  : {
                      eoa: streams.eoa,
                      token: streams.uAsset,
                      side: 'in' as const,
                      decimals: streams.uAssetDecimals,
                    },
            }
          : {}),
      },
    ]
    setSavingsRows(savingsRowsWith(null))
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = executionChainOf(rowChainId, pageChainId)
    if (!provider || !eoa || chainId == null) return
    // Locked and visibly busy from here: the alignment below is a chain round trip too, and a
    // second click must not start a second preparation. Every exit past this point releases it.
    setResolving(true)
    setResolveFailed(false)
    try {
      if (!(await ensureExecutionChain(chainId))) {
        setResolveFailed(true)
        return
      }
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
      const client = createPublicClient({
        chain: resolved.config.viemChain,
        transport: custom({ request: provider.request }),
      })
      const reader: ContractReader = {
        read: (readParams) => client.readContract(readParams) as Promise<unknown>,
      }
      // Click-path budget: both decimals ride the chain+token cache (read once per chain), and
      // the allowance — deposit only, it never depends on the amount — joins the same round.
      const [uAssetDecimals, shareDecimals, allowance] = await Promise.all([
        getTokenDecimals(reader, chainId, uAssetAddr),
        getTokenDecimals(reader, chainId, vaultAddr),
        mode === 'deposit'
          ? readAllowances(reader, eoa, [{ token: uAssetAddr, spender: vaultAddr }]).then(
              ([value]) => value ?? 0n,
            )
          : Promise.resolve(0n),
      ])
      // Echo streams resolvable now: the same click-time displays re-set with addresses
      // so the receipt's real Transfers replace the quotes on the success dialog.
      setSavingsRows(
        savingsRowsWith({
          eoa,
          uAsset: uAssetAddr,
          uAssetDecimals,
          vault: vaultAddr,
          shareDecimals,
        }),
      )
      const amountBase =
        mode === 'deposit' ? toBaseUnits(amount, uAssetDecimals) : toBaseUnits(amount, shareDecimals)
      if (amountBase === 0n) throw new Error('typed amount below one base unit')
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
          balance={payBalance}
          balanceLabel={copy.balance}
          maxLabel={copy.max}
          value={amount}
          onValue={(next) => {
            if (!formLocked) setAmount(next)
          }}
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
          label={
            overBalance
              ? getCopy(locale).common.insufficientBalanceCta
              : mode === 'deposit'
                ? copy.depositCta
                : copy.withdrawCta
          }
          busy={resolving || confirm.preparing}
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
        title={`${copy.badge} · ${vault.uAssetSymbol}`}
        confirmLabel={mode === 'deposit' ? copy.depositCta : copy.withdrawCta}
        review={confirmReview}
      />
      {/* Feedback pair: progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={`${copy.badge} · ${vault.uAssetSymbol}`}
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
        title={mode === 'deposit' ? copy.depositDoneTitle : copy.withdrawDoneTitle}
        lead={mode === 'deposit' ? copy.depositDoneLead : copy.withdrawDoneLead}
        accent={copy.savingsDoneAccent}
        rows={savingsRows}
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

// ---------------------------------------------------------------------------
// Asset bottom action panel (mobile asset rows carry no inline buttons): triggered by a full-row
// hit layer, chain distribution detail + CTA row (children = the Mint/Bridge dialog triggers).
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
  /** CTA row (Mint/Bridge dialog triggers) */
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
