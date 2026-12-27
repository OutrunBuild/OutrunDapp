'use client'

import { useEffect, useRef, useState } from 'react'
import { Info, RotateCcw, WalletCards } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Locale, Asset, YieldSource } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { localePath, parseVerseIdParam } from '../global/routes'
import { formatAmount, formatPercent, ProgressMeter, SourceRef } from '../global/signal-ui'
import { AMOUNT_MAX_CHARS, amountToInputString, sanitizeAmount, trimFractionZeros } from '../global/amount-input'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessEcho, type TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { useTxConfirm, TxConfirmDialog } from '../global/tx-confirm-dialog'
import {
  useWritePrewarm,
  specMatches,
  type PrewarmBuildCaller,
} from '../global/write-prewarm'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, type WriteSpec } from '../global/use-tx-center'
import {
  deriveVersePreorderUsed,
  readErc20Meta,
  type ContractReader,
} from '@/lib/web3/execution-reads'
import { buildReserveLeg, mergePullLegs } from './fund-leg'
import {
  participationApprovalPlan,
  participationPullPlan,
  readPullTokenFacts,
  resolveComboCredit,
  ComboCreditResolutionError,
} from './participation-pull-plan'
import { useVerseLive } from './genesis-live'
import {
  getVerseSession,
  prefetchVerseSession,
  primeTokenDecimals,
  probeVerseChain,
  VerseChainError,
  type VerseWriteContext,
} from '../global/write-session'
import {
  executionChainId,
  getClientChainConfig,
} from '@/lib/web3/chains'
import { formatBaseUnits, formatWadPercent, toBaseUnits } from '@/lib/web3/base-units'
import {
  debtHeadroomBase,
  leverageDebtBase,
  leverageGateExceeded,
  preorderCapBase,
  preorderRemainingExceeded,
  psmMintQuote,
  resolveLeverageRateWad,
  stakeMintBase,
} from '@/lib/web3/contract-formulas'
import { erc20ReadAbi } from '@/lib/web3/abis'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import {
  approvalCall,
  buildSessionWrite,
  creditGenesisAndPreorderByPsmCall,
  creditGenesisAndPreorderByUAssetCall,
  fundPsmInput,
  fundStakeInput,
  fundUAssetInput,
  genesisAndPreorderCall,
  genesisByPsmCall,
  genesisByTokenCall,
  genesisCall,
  leveragedGenesisAndPreorderCall,
  leveragedGenesisByPsmCall,
  leveragedGenesisCall,
  leveragedGenesisWithCreditCall,
  preorderByPsmCall,
  preorderCall,
  type BatchExecution,
} from '@/lib/web3/session-actions'
import { useParams } from 'next/navigation'
import { formatUnits, type Hex } from 'viem'

// Preorder is an independent path at the same level as standard/leverage genesis; standard/leverage modes offer one-click preorder
type ParticipationMode = 'standard' | 'leverage' | 'preorder'
// credit=leverage interest paid directly as genesis credits (leverage mode only; one of the two interest payment methods, burned at lock time)
// direct=direct participation: raise uAsset direct payment and reserve-asset par direct swap merged into one path (distinguished by the payment asset dropdown)
type ParticipationRoute = 'direct' | 'stake' | 'credit'

// Preorder capacity formula coefficient (capacity=(standard funds+leverage debt principal)×70%×capacity ratio; one-off ratio, not annualized)
const PREORDER_CAP_RATE = 0.7

/** Help copy template fill: {asset}=selected payment asset, {raise}=this Verse's raise uAsset symbol,
 *  {fee}=PSM mint-side fee rate on the face-value path */
function fill(template: string, values: { asset: string; raise?: string; fee?: string }) {
  return template
    .replace(/\{asset\}/g, values.asset)
    .replace(/\{raise\}/g, values.raise ?? '')
    .replace(/\{fee\}/g, values.fee ?? '')
}

/** Used/capacity needs a positive denominator: a zero-capacity verse (no genesis funds yet, or
 *  a zero configured ratio) has no percentage to show — null is not a fabricated 0%. A known
 *  0% against a positive capacity stays the number 0. */
export function preorderCapacityPercent(cap: number | null, used: number): number | null {
  return cap != null && cap > 0 ? (used / cap) * 100 : null
}

/** Receipt legs for the success dialog: one row per pay leg. The token symbol rides its own
 *  field — an echoed leg's `value` is swapped for the receipt's bare amount once the logs
 *  decode, so a symbol baked into the value string would drop off the row. */
export function participationReceiptRows(
  payRows: readonly { label: string; amountText: string; asset: string }[],
  echoOf: (symbol: string) => TxSuccessEcho | null,
): TxSuccessRow[] {
  return payRows.map((row) => ({
    label: row.label,
    value: row.amountText,
    symbol: row.asset,
    echo: echoOf(row.asset) ?? undefined,
  }))
}

export function ParticipationPanel({
  locale,
  viewChain,
  raiseAsset,
  reserves,
  yieldSourceRegistry,
  creditAsset,
  normalRaised,
  preorderRaised,
  preorderCapacityRatio,
  leverageInterestRate,
  leverageDebtCap,
  leverageInterestRateWad,
  preorderCapRatioBps,
  preorderRemainingBase,
  leverageInterestRaised,
  walletBalances,
  sourceRef,
}: {
  locale: Locale
  /** Chain the page rendered (verse.chainId): participation settles and executes per chain,
   *  so the form reads and submits on THIS chain — the one whose numbers are on screen. */
  viewChain: number
  raiseAsset: Asset | null
  reserves: Asset[]
  yieldSourceRegistry: YieldSource[]
  creditAsset: Asset | null
  normalRaised: number
  preorderRaised: number
  preorderCapacityRatio: number | null
  leverageInterestRate: number | null
  leverageDebtCap: number | null
  /** Exact 18-dec wad of the one-off leverage rate (chain raw); null = unread */
  leverageInterestRateWad: string | null
  /** Exact preorder capacity ratio in bps (chain raw); null = unread */
  preorderCapRatioBps: number | null
  /** Chain `previewPreorderCapacity` remaining, uAsset 18-dec base units; null = unread */
  preorderRemainingBase: string | null
  leverageInterestRaised: number
  /** Sample wallet balances (symbol→cross-chain total, SSR balances; symbols missing from the snapshot are absent from the table → slot state) */
  walletBalances: Record<string, number>
  sourceRef: string
}) {
  const copy = getCopy(locale)
  const [mode, setMode] = useState<ParticipationMode>('standard')
  const [route, setRoute] = useState<ParticipationRoute>('direct')
  const [asset, setAsset] = useState('')
  // One-click preorder payment asset is independent of the main payment asset selection (preorder amount also split into Pay with + amount side by side)
  const [preorderAsset, setPreorderAsset] = useState('')
  const [sourceId, setSourceId] = useState('')
  const [amount, setAmount] = useState('')
  const [preorderEnabled, setPreorderEnabled] = useState(false)
  const [preorderAmount, setPreorderAmount] = useState('')
  const [reviewing, setReviewing] = useState(false)
  // Submission-time alignment failure: the wallet refused the silent move to the page's
  // chain (or the session answered another chain) — the prepare path stops and the
  // wrong-network line explains it. The wallet's prior chain is never read for gating.
  const [liveWrongChain, setLiveWrongChain] = useState(false)
  // Real pipeline: review dialog → wallet popup.
  // Every wired funding combination executes (see the wiredKind matrix below); a route whose
  // pay assets resolve no on-chain target (e.g. a stake source without an SP binding) stays
  // unwired and shows the review note instead of a submit action.
  const center = useAccountCenter()
  const { connected, connectAction } = center
  const tx = useTxCenter()
  // Confirmed → receipt gate: the success dialog is the flow's last dialog, stacked over
  // this review dialog (whose body stays in review form underneath).
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the confirm click (the form clears on landing).
  const [receiptRows, setReceiptRows] = useState<TxSuccessRow[]>([])
  const live = useVerseLive()
  // The rendered page chain decides where participation executes (one screen, one chain);
  // the wallet is silently aligned to it at submission.
  const viewExecChain = executionChainId(viewChain)
  const alignExecutionChain = useEnsureExecutionChain()
  const params = useParams()
  const rawVerseId = params?.verseId
  const verseId = parseVerseIdParam(rawVerseId)
  const [resolving, setResolving] = useState(false)
  // Locks the CTA while the click resolves the prewarmed spec (before startPreparation).
  const [arming, setArming] = useState(false)
  const [resolveFailed, setResolveFailed] = useState<false | 'generic' | 'credit'>(false)
  // Preparation generation: the dialog opens before the reads return, so a closed/re-submitted
  // window must never be handed the previous window's spec (stale amounts would be signed).
  const prepareSeq = useRef(0)
  // Shared confirmation: embedded wallets review here (spec staged, gas row, Confirm);
  // external wallets execute straight into their own prompt.
  const confirm = useTxConfirm(locale, tx)
  // Receipt legs are snapshotted at the Confirm click (the form's amounts clear on landing).
  const receiptSnapshotRef = useRef<TxSuccessRow[]>([])

  // A confirmed participation is the only writer to this panel's aggregate numbers: re-read
  // them through the wallet provider (the same RPC that confirmed the receipt) as soon as the
  // receipt lands. A bare router.refresh() alone replays the pre-tx numbers off the server's
  // 30s/60s SWR caches, so the probe — not a refresh — is what makes the numbers move
  // immediately. afterWrite (not the baseline probe) also bumps writeNonce for the
  // account-scoped readers.
  const { afterWrite } = live
  useEffect(() => {
    if (tx.display === 'confirmed') afterWrite()
  }, [tx.display, afterWrite])

  const [invalid, setInvalid] = useState(false)

  // Pay-asset balances read client-side over the browser read channel, the account riding as a
  // read parameter: personal values never ride SSR — same pattern as the faucet PSM dialog; the
  // `walletBalances` prop below is only the `source: 'harness'` seam's input (unit tests feed it
  // fixed balances).
  const activeProvider = useActiveEip1193Provider()
  const [liveBalances, setLiveBalances] = useState<
    Record<string, { base: bigint; decimals: number }>
  >({})
  // Bumped when a confirmed participation closes — re-reads this panel's own live balances
  // (refresh scope = what this action changed, never a page-wide table clear)
  const [balanceNonce, setBalanceNonce] = useState(0)
  const liveReadEligible = center.address != null
  const numericAmount = Number(amount || 0)
  const numericPreorder = Number(preorderAmount || 0)
  const preorderOnly = mode === 'preorder'
  // Route set varies by mode: leverage has no stake option, standard has no genesis-credit option — leftover selections across modes fall back to direct participation
  const effectiveRoute: ParticipationRoute =
    route === 'stake' && mode === 'leverage'
      ? 'direct'
      : route === 'credit' && mode !== 'leverage'
        ? 'direct'
        : preorderOnly
          ? 'direct'
          : route
  const raiseAssetSymbol = raiseAsset?.symbol ?? ''
  // Stake source → participating asset, two levels: the asset group is fixed only after a source is selected
  const activeSource =
    yieldSourceRegistry.find((source) => source.id === sourceId) ?? yieldSourceRegistry[0] ?? null
  // Direct participation=raise uAsset direct payment (preferred) + PSM-paired reserve asset par direct swap; stake=selected source's asset group; credit=leverage interest paid directly as genesis credits;
  // preorder payment asset group matches direct participation (preorder also gets the Pay with dropdown — uAsset direct payment or reserve par direct swap; preorder amount still denominated in the raise uAsset)
  const preorderAssets = raiseAsset ? [raiseAsset, ...reserves] : reserves
  const routeAssets = preorderOnly
    ? preorderAssets
    : effectiveRoute === 'direct'
      ? raiseAsset
        ? [raiseAsset, ...reserves]
        : reserves
      : effectiveRoute === 'stake'
        ? (activeSource?.assets ?? [])
        : creditAsset
          ? [creditAsset]
          : []
  const payAssetRecord = routeAssets.find((item) => item.symbol === asset) ?? routeAssets[0] ?? null
  const payAsset = payAssetRecord?.symbol ?? ''
  // Pay-asset balance table key (symbol=address pairs): every wired pay option — raise uAsset,
  // reserves, credit, plus the active stake source's assets while the stake route is open (the
  // uAsset pseudo-id resolves against the deployment table at read time)
  const payOptionKey = [
    raiseAsset,
    ...reserves,
    creditAsset,
    ...(effectiveRoute === 'stake' ? (activeSource?.assets ?? []) : []),
  ]
    .filter((asset): asset is Asset => asset != null)
    .map((asset) => `${asset.symbol}=${asset.id}`)
    .join('|')
  useEffect(() => {
    if (!liveReadEligible) return
    const chainId = viewExecChain
    const eoa = center.address as Hex | null
    if (chainId == null || eoa == null) return
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return
    const browserClient = getBrowserReadClient(chainId)
    if (!browserClient) return
    // symbol→address: option ids are contract addresses except the uAsset pseudo-id
    const targets = new Map<string, string>()
    for (const entry of payOptionKey ? payOptionKey.split('|') : []) {
      const sep = entry.indexOf('=')
      if (sep <= 0) continue
      const symbol = entry.slice(0, sep)
      const id = entry.slice(sep + 1)
      const addr = id.startsWith('uasset:')
        ? resolved.config.contracts.addresses[`UAsset.${symbol}`]
        : id
      if (addr) targets.set(symbol, addr)
    }
    if (targets.size === 0) return
    let cancelled = false
    const client = browserClient
    const reader: ContractReader = { read: (params) => client.readContract(params) as Promise<unknown> }
    void (async () => {
      // One parallel read per payable token: a per-token serial loop turns N tokens into N
      // round trips on every selection. The decimals this read lands are seeded into the
      // chain+token cache the write's session resolves from too, so a click that finds the
      // session cold (the wallet had not followed the page chain) reads the tuple and the
      // allowance only. Seeding only — a stalled browser channel never holds the click: it
      // then reads its decimals over the wallet provider, as it always did.
      const rows = await Promise.all(
        [...targets].map(async ([symbol, addr]) => {
          try {
            const [raw, decimals] = await Promise.all([
              client.readContract({
                address: addr as Hex,
                abi: erc20ReadAbi,
                functionName: 'balanceOf',
                args: [eoa],
              }),
              readErc20Meta(reader, addr as Hex).then((meta) => {
                primeTokenDecimals(chainId, addr as Hex, meta.decimals);
                return meta.decimals;
              }),
            ])
            return [symbol, { base: BigInt(String(raw)), decimals }] as const
          } catch {
            // per-token failure → symbol absent → slot renders '--'
            return null
          }
        }),
      )
      if (cancelled) return
      const next: Record<string, { base: bigint; decimals: number }> = {}
      for (const row of rows) if (row) next[row[0]] = row[1]
      setLiveBalances(next)
    })()
    return () => {
      cancelled = true
    }
  }, [liveReadEligible, viewExecChain, center.address, payOptionKey, balanceNonce])
  const amountInvalid = invalid && numericAmount <= 0
  const preorderInvalid = invalid && !preorderOnly && preorderEnabled && numericPreorder <= 0
  // The PSM mints at par minus the on-chain mint fee (tin): a reserve payment lands as
  // amount × (1 − tin) uAsset. The rate rides the reserve option (chain read on the onchain
  // build, a PSM pair sample otherwise); an unread rate falls back to par and renders no
  // fee row (null 不渲染) instead of inventing one.
  const payIsUAssetSymbol = payAsset === '' || payAsset === raiseAssetSymbol
  const reserveFee =
    effectiveRoute === 'direct' && !payIsUAssetSymbol ? (payAssetRecord?.psmFeeIn ?? null) : null
  // uAsset the payment actually buys: par for uAsset, par minus tin for a reserve
  const netUAsset = (amount: number) =>
    reserveFee != null ? amount * (1 - reserveFee) : amount
  // ---- Wallet-chain aggregates: SSR baseline row + same-source probe override -----------------
  // Genesis settles per chain, so every aggregate display/gate follows the wallet's chain (see
  // genesis-live): baseline = the server's per-chain row for the view chain (canonical props
  // stand when the source carries no rows), override = the wallet-provider probe reading — the
  // same RPC that confirmed the receipt, so post-write numbers move immediately.
  const liveAggregates = live.aggregates
  const normalRaisedB = live.chainRow?.normalRaised ?? normalRaised
  const interestRaisedB = live.chainRow?.leverageInterest ?? leverageInterestRaised
  const preorderRaisedB = live.chainRow?.preorderRaised ?? preorderRaised
  const asBaseFloat = (base: bigint) => Number(base) / 1e18
  // Ratio operand, probe-first like the rate below: the probe's copy is the rendered page
  // chain's own launcher config while the SSR prop is the same chain's copy — the per-user
  // cap gate, capText and the used reconstruction all read this one resolution, so every
  // scaling follows a single chain's ratio.
  const capRatioBps =
    liveAggregates != null
      ? liveAggregates.preorderCapRatioBps
      : preorderCapRatioBps != null
        ? BigInt(preorderCapRatioBps)
        : null
  // Float alias of the same resolution for the display-only rows (verse capacity meter and the
  // ratio legend): the probe's bps converts where the SSR float prop stood before.
  const capRatio = capRatioBps != null ? Number(capRatioBps) / 1e4 : preorderCapacityRatio
  const liveUsedBase =
    liveAggregates != null
      ? deriveVersePreorderUsed(liveAggregates, capRatioBps)
      : null
  const preorderRaisedE = liveUsedBase != null ? asBaseFloat(liveUsedBase) : preorderRaisedB

  // Leverage: one-off interest rate (locked at registration, not annualized); borrowed funds=interest÷rate (UI term; mechanism basis is the POLend debt quota); headroom=debt cap−debt built
  const leverageRate = leverageInterestRate != null && leverageInterestRate > 0 ? leverageInterestRate : null
  const leverageReady = leverageRate != null && leverageDebtCap != null
  // The probe's debt principal is the chain-computed quota (interest÷rate on-chain); the
  // baseline path keeps the float division over the subgraph interest total.
  const leverageCurrentDebt =
    liveAggregates != null
      ? asBaseFloat(liveAggregates.debtBase)
      : leverageRate != null
        ? interestRaisedB / leverageRate
        : null
  const leverageQuota =
    leverageRate != null && numericAmount > 0 ? netUAsset(numericAmount) / leverageRate : null
  const leverageHeadroom =
    leverageRate != null && leverageDebtCap != null && leverageCurrentDebt != null
      ? Math.max(leverageDebtCap - leverageCurrentDebt, 0)
      : null
  const leverageExceededFloat =
    leverageQuota != null && leverageHeadroom != null && leverageQuota > leverageHeadroom
  // Stake path conversion: sy asset converted to uAsset at real-time value (sample anchorValue sample rate; a missing rate sample does not open a placeholder slot — it falls back to par 1);
  // direct=par minus the PSM mint fee (reserveFee), uAsset=par
  const convertedAmount =
    numericAmount *
    (effectiveRoute === 'stake'
      ? (payAssetRecord?.anchorValue ?? 1)
      : reserveFee != null
        ? 1 - reserveFee
        : 1)
  // One-click preorder cap=genesis funds converted to uAsset (direct=par minus tin, stake=anchorValue rate; leverage=borrowed funds)×70%×capacity ratio; missing capacity ratio=null → slot only
  const genesisFunds = mode === 'leverage' ? (leverageQuota ?? 0) : convertedAmount
  const preorderCap =
    preorderCapacityRatio != null && genesisFunds > 0
      ? genesisFunds * PREORDER_CAP_RATE * preorderCapacityRatio
      : null
  const modeLabel =
    mode === 'standard' ? copy.verse.standardMode : mode === 'leverage' ? copy.verse.leverageMode : copy.verse.preorderMode
  // Review screen row model (grouped): pay group=perspective of the token actually paid (interest/principal/preorder), the into-genesis rows (what actually enters genesis)=uAsset after conversion or borrowing;
  // total only when pay rows share one asset (leverage interest and preorder are both uAsset → added directly; stake asset + preorder in different assets are not forced together)
  const preorderRowAmount = preorderOnly ? numericAmount : numericPreorder
  // Preorder payment asset independently selectable (par minus the PSM mint fee on the reserve
  // leg, value equals the denominated amount): the preorder tab uses the main selection, one-click preorder uses the preorder asset selection, both fall back to the raise uAsset
  const effectivePreorderRecord =
    preorderAssets.find((item) => item.symbol === preorderAsset) ?? preorderAssets[0] ?? null
  const effectivePreorderAsset = effectivePreorderRecord?.symbol ?? ''
  const preorderRowAsset = preorderOnly ? payAsset : effectivePreorderAsset
  const preorderFee =
    !preorderOnly &&
    preorderEnabled &&
    effectivePreorderAsset !== '' &&
    effectivePreorderAsset !== raiseAssetSymbol
      ? (effectivePreorderRecord?.psmFeeIn ?? null)
      : preorderOnly
        ? reserveFee
        : null
  const netPreorderAmount =
    preorderFee != null ? preorderRowAmount * (1 - preorderFee) : preorderRowAmount
  const preorderPayRow =
    preorderEnabled || preorderOnly
      ? { label: copy.verse.preorderAmountLabel, amount: preorderRowAmount, asset: preorderRowAsset }
      : null
  const mainPayRow = preorderOnly
    ? null
    : {
        label: mode === 'leverage' ? copy.verse.leverageInterestLabel : copy.verse.genesisPayLabel,
        amount: numericAmount,
        asset: payAsset,
      }
  const payRows = [mainPayRow, preorderPayRow].filter(
    (row): row is { label: string; amount: number; asset: string } => row != null,
  )
  const sameAssetPay = payRows.length > 1 && payRows.every((row) => row.asset === payRows[0].asset)
  const totalPaid = sameAssetPay ? payRows.reduce((sum, row) => sum + row.amount, 0) : null
  // You-pay figure: when the legs share one asset the TOTAL outflow is the group's ONLY
  // line — no sub-items under it (pay amount = total, no children);
  // preorder has its peer figure in the enter-genesis group and is not repeated.
  // Multi-asset legs (reserve/credit interest + uAsset preorder) cannot sum → each leg
  // renders its own row so both paid tokens show.
  const payHeroLabel = preorderOnly ? copy.verse.preorderAmountLabel : copy.verse.payAmount
  const payHeroAmount = totalPaid ?? mainPayRow?.amount ?? preorderRowAmount
  // Multi-asset legs take leg labels (interest / preorder): the preorder figure already has
  // its peer row in the enter-genesis group, so repeating 「预购金额」 with the same number
  // here would read as a duplicate; the leg label states what the payment is for instead.
  const payReviewRows =
    payRows.length > 1 && !sameAssetPay
      ? payRows.map((row, index) => ({
          ...row,
          label:
            index === 0
              ? mode === 'leverage'
                ? copy.verse.reviewPayInterest
                : copy.verse.genesisPayLabel
              : copy.verse.reviewPayPreorder,
        }))
      : [{ label: payHeroLabel, amount: payHeroAmount ?? 0, asset: payRows[0].asset }]
  // Preorder funds buy in only after the main pool opens — mechanically not genesis capital,
  // but the review card shows the preorder amount as a PEER figure of the genesis amount
  // preorder-only still has no into-genesis group
  const genesisRow = preorderOnly
    ? null
    : mode === 'leverage'
      ? { label: copy.verse.leverageDebtQuota, amount: leverageQuota ?? 0 }
      : { label: copy.verse.genesisAmount, amount: convertedAmount }

  function resetReview() {
    // Bumping the generation also strands the in-flight preparation (its `finally` does not
    // own the flag), so the close must clear it here — otherwise `resolving` sticks and the
    // form CTA stays disabled until a reload.
    prepareSeq.current += 1
    setResolving(false)
    setReviewing(false)
    tx.reset()
    confirm.reset()
    setInvalid(false)
  }

  // A prepared write belongs to the chain it was read on: a wallet that moves during review
  // would otherwise sign it on another chain. The cached chainId is exactly what goes stale
  // after an in-wallet switch, so ask the provider and reset only on a real move.
  const preparedChainId = confirm.pendingSpec?.expectedChainId ?? null
  useEffect(() => {
    if (!confirm.open || tx.display !== 'idle' || preparedChainId == null) return
    const provider = getActiveEip1193Provider()
    if (!provider) return
    let cancelled = false
    void probeVerseChain(provider, [preparedChainId])
      .then((live) => {
        if (!cancelled && live !== preparedChainId) resetReview()
      })
      .catch(() => {
        // Not on an executable chain — the same reset applies, resubmission re-aligns.
        if (!cancelled) resetReview()
      })
    return () => {
      cancelled = true
    }
  }, [preparedChainId, confirm.open, tx.display])

  // Wired execution matrix (funding truth = IOutrunRouter matrix): uAsset-direct legs hit the
  // launcher (single genesis/preorder) or the router (combined); reserve legs mint through the
  // registered PSM (genesisByPSM / leveragedGenesisByPSM / preorderByPSM, router pulls the
  // reserve); stake legs go through the SP (genesisByToken, router pulls the SP's depositable
  // token); credit escrow stays on POLend. Combined preorder legs carry their own FundInput —
  // uAsset-direct or PSM reserve mint (fundPsmInput), per the router's per-leg source matrix;
  // preorder-only + reserve pay rides preorderByPSM in one transaction. NATIVE legs resolve no
  // pull token and stay disabled.
  const payIsUAsset = payAsset !== '' && payAsset === raiseAssetSymbol
  const payIsReserve = effectiveRoute === 'direct' && payAsset !== '' && !payIsUAsset
  const stakeReady = effectiveRoute === 'stake' && payAssetRecord?.sp != null
  const preorderPayIsUAsset = preorderRowAsset !== '' && preorderRowAsset === raiseAssetSymbol
  // PSM-paid preorder leg: the preorder asset group is [raise uAsset, ...reserves], so a
  // non-empty symbol differing from the raise asset is a reserve by construction.
  const preorderPayIsPsm = preorderRowAsset !== '' && preorderRowAsset !== raiseAssetSymbol
  const preorderPayWired = preorderPayIsUAsset || preorderPayIsPsm
  type WiredKind = 'genesis' | 'genesis-preorder' | 'preorder-only' | 'leverage' | 'leverage-preorder'
  const wiredKind: WiredKind | null =
    mode === 'leverage'
      ? !leverageReady
        ? null
        : preorderEnabled
          ? // Leveraged combined entry rides the router's leveragedGenesisAndPreorder: the
            // interest leg funds per route (credit escrow / uAsset-direct / reserve PSM mint)
            // and the preorder leg carries its own FundInput (uAsset-direct or PSM mint)
            (effectiveRoute === 'credit' ||
              (effectiveRoute === 'direct' && (payIsUAsset || payIsReserve))) &&
              preorderPayWired
            ? 'leverage-preorder'
            : null
          : // Wired leverage interest routes mirror the on-chain entries: credit escrow and
            // uAsset-direct on POLend, reserve pay on the router's leveragedGenesisByPSM
            effectiveRoute === 'credit' ||
              (effectiveRoute === 'direct' && (payIsUAsset || payIsReserve))
            ? 'leverage'
            : null
      : preorderOnly
        ? payIsUAsset || payIsReserve
          ? 'preorder-only'
          : null
        : effectiveRoute === 'stake'
          ? stakeReady
            ? preorderEnabled
              ? preorderPayWired
                ? 'genesis-preorder'
                : null
              : 'genesis'
            : null
          : effectiveRoute === 'direct'
            ? preorderEnabled
              ? preorderPayWired
                ? 'genesis-preorder'
                : null
              : 'genesis'
            : null
  // The page renders only on a landed chain (the empty face owns unlanded picks), so the
  // panel's chain is always executable; readiness is identity + wiring, not wallet location.
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    verseId != null &&
    wiredKind !== null

  // Click-path budget: the write's static half (verse registry + uAsset decimals) is warmed on
  // the first interaction with the panel, so the review dialog's Confirm enables on the
  // allowance read alone. Triggered by use rather than by mount: a visitor who only reads the
  // page costs no read, and the dialog itself never waits for this (it opens on the live chain
  // check). Keyed by chain+account, so a wallet switch re-warms for the chain it lands on.
  const warmed = useRef<string | null>(null)
  function warmSession(): void {
    const provider = activeProvider ?? getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || eoa == null || verseId == null) return
    const key = `${viewExecChain}:${eoa.toLowerCase()}`
    if (warmed.current === key) return
    warmed.current = key
    prefetchVerseSession({ provider, chains: [viewExecChain], eoa, verseId: BigInt(verseId) })
  }

  // Preorder tab: Verse-level capacity (on-chain preorderMaxCapacity)=(standard genesis funds+leverage debt principal)×70%×capacity ratio;
  // debt principal=interest received÷rate; used=on-chain preorder total snapshot (sample preorderRaised); remaining=capacity−used (first come, first served)
  const versePreorderBase =
    liveAggregates != null
      ? asBaseFloat(liveAggregates.normalBase + liveAggregates.debtBase)
      : leverageRate != null
        ? normalRaisedB + interestRaisedB / leverageRate
        : null
  const versePreorderCap =
    capRatio != null && versePreorderBase != null
      ? versePreorderBase * PREORDER_CAP_RATE * capRatio
      : null
  // With a probe the remaining is the chain's own preview — exact, no float reconstruction.
  const versePreorderRemaining =
    liveAggregates != null
      ? asBaseFloat(liveAggregates.remainingPreorderBase)
      : versePreorderCap != null
        ? Math.max(versePreorderCap - preorderRaisedB, 0)
        : null
  const versePreorderPercent = preorderCapacityPercent(versePreorderCap, preorderRaisedE)
  // ---- Exact money math (integer, mirrors the contracts) -------------------------------------
  // Everything quoted, gated or executed is computed in base units from the typed string. The
  // float figures below stay only as fallbacks for chain sources that are unread (rate/tin/
  // stake preview) and for non-monetary presentation (progress meters, rate percentages).
  const payDecimals = payAssetRecord?.decimals ?? 18
  const preorderDecimals = effectivePreorderRecord?.decimals ?? 18
  const mainBase = toBaseUnits(amount, payDecimals)
  const preorderInputBase = toBaseUnits(preorderOnly ? amount : preorderAmount, preorderDecimals)
  const mainTinWad = payAssetRecord?.psmFeeInWad ? BigInt(payAssetRecord.psmFeeInWad) : null
  const preorderTinWad =
    effectivePreorderRecord?.psmFeeInWad ? BigInt(effectivePreorderRecord.psmFeeInWad) : null
  // uAsset that actually enters genesis from the main leg: par for uAsset and for genesis
  // credit (GenesisCredit is 18-dec 1:1 face value and the chain books the credit amount
  // verbatim as leverage interest), the exact PSM mint for a reserve, the chain per-unit stake
  // preview for the stake route. null = source unread.
  const mainMintBase: bigint | null =
    effectiveRoute === 'stake'
      ? payAssetRecord?.anchorPreviewBase
        ? stakeMintBase(mainBase, payDecimals, BigInt(payAssetRecord.anchorPreviewBase))
        : null
      : effectiveRoute === 'credit' || payIsUAsset
        ? mainBase
        : mainTinWad != null
          ? psmMintQuote(mainBase, payDecimals, mainTinWad).amountOut
          : null
  const preorderMintBase: bigint | null = preorderPayIsUAsset
    ? preorderInputBase
    : preorderTinWad != null
      ? psmMintQuote(preorderInputBase, preorderDecimals, preorderTinWad).amountOut
      : null
  // Rate operand, probe-first like the aggregates above: the probe's copy is the wallet
  // chain's own rate while the SSR wad is the canonical chain's copy — debtBase and the
  // percent text read this one resolution, so every conversion follows a single chain's rate.
  const rateWad = resolveLeverageRateWad(
    liveAggregates != null ? liveAggregates.interestRateBase : null,
    leverageInterestRateWad,
  )
  const debtBase =
    rateWad != null && rateWad > 0n && mainMintBase != null && mainMintBase > 0n
      ? leverageDebtBase(mainMintBase, rateWad)
      : null
  // Leverage debt-cap gate, exact-first like the preorder gate: the probe carries all three
  // operands — the two money amounts in uAsset base units plus the rendered chain's own rate —
  // so a landed probe is the gate on its own. The float quota/headroom above stay
  // display-only and resume as the gate only while the probe has not landed (seam null →
  // float branch).
  const leverageExceededExact = leverageGateExceeded(mainMintBase, liveAggregates)
  const leverageExceeded = leverageExceededExact ?? leverageExceededFloat
  // Exact debt-cap headroom from the same probe the gate reads: remaining borrowable debt =
  // cap − the chain's own total debt, floor-clamped; null until the probe lands, where the
  // float figure above covers the window.
  const exactDebtHeadroomBase = debtHeadroomBase(liveAggregates)
  const genesisFundsBase = mode === 'leverage' ? debtBase : mainMintBase
  const exactCapBase =
    capRatioBps != null && genesisFundsBase != null && genesisFundsBase > 0n
      ? preorderCapBase(genesisFundsBase, capRatioBps)
      : null
  // The SSR remaining prop was read on the canonical chain alone — it applies only while the
  // view chain IS the canonical chain; any other chain gets its remaining from the probe
  // (null until it lands → slot state, never another chain's number).
  const exactRemainingBase =
    liveAggregates != null
      ? liveAggregates.remainingPreorderBase
      : live.viewChainId === live.dataChainId && preorderRemainingBase != null
        ? BigInt(preorderRemainingBase)
        : null
  // Exact amount text with a float fallback (unread chain source only).
  const moneyText = (base: bigint | null, decimals: number, fallback: number) =>
    base != null ? formatBaseUnits(base, decimals, locale) : formatAmount(fallback, locale)

  // ---- Exact display strings (truncated, never rounded up) -----------------------------------
  const genesisEnterText =
    mode === 'leverage'
      ? moneyText(debtBase, 18, leverageQuota ?? 0)
      : moneyText(mainMintBase, 18, convertedAmount)
  const preorderEnterText = moneyText(preorderMintBase, 18, netPreorderAmount)
  const mainPayText = formatBaseUnits(mainBase, payDecimals, locale)
  const preorderPayText = formatBaseUnits(preorderInputBase, preorderDecimals, locale)
  const leverageDebtText = moneyText(debtBase, 18, leverageQuota ?? 0)
  const leverageRateText =
    rateWad != null && rateWad > 0n
      ? formatWadPercent(rateWad, locale)
      : leverageRate != null
        ? formatPercent(leverageRate * 100, locale)
        : null
  const capText =
    exactCapBase != null
      ? formatBaseUnits(exactCapBase, 18, locale)
      : preorderCap != null
        ? formatAmount(preorderCap, locale)
        : null
  const remainingText =
    exactRemainingBase != null
      ? formatBaseUnits(exactRemainingBase, 18, locale)
      : versePreorderRemaining != null
        ? formatAmount(versePreorderRemaining, locale)
        : null
  // Conversion-fee sub-line: exact from the tin wad when the chain read landed; float sample
  // fallback only while unread. Zero fee renders nothing.
  const feeLegText = (
    tinWad: bigint | null,
    inputBase: bigint,
    decimals: number,
    floatRate: number | null,
    floatBase: number,
    asset: string,
  ): { percentText: string; feeText: string; asset: string } | null => {
    if (inputBase <= 0n) return null
    if (tinWad != null) {
      const { feeIn } = psmMintQuote(inputBase, decimals, tinWad)
      if (feeIn === 0n) return null
      return {
        percentText: formatWadPercent(tinWad, locale),
        feeText: formatBaseUnits(feeIn, decimals, locale),
        asset,
      }
    }
    if (floatRate == null || floatRate <= 0 || floatBase <= 0) return null
    return {
      percentText: formatPercent(floatRate * 100, locale),
      feeText: formatAmount(floatBase * floatRate, locale),
      asset,
    }
  }

  // Exact comparison in uAsset units when the chain sources are read (the typed reserve is
  // quoted to its minted uAsset first); float fallback only while a source is unread.
  const preorderExceeded =
    exactCapBase != null && preorderMintBase != null
      ? preorderMintBase > exactCapBase
      : preorderCap != null && numericPreorder > preorderCap
  const preorderCapNote =
    capRatio != null
      ? copy.verse.preorderCapNote.replace(
          '{ratio}',
          formatPercent(capRatio * 100, locale),
        )
      : null
  const preorderTabExceeded =
    preorderOnly &&
    preorderRemainingExceeded(
      exactRemainingBase,
      mainMintBase,
      versePreorderRemaining,
      mainMintBase != null ? asBaseFloat(mainMintBase) : convertedAmount,
    )
  // One-click preorder carries NO verse-level capacity gate: its genesis leg runs first inside
  // the same transaction (OutrunRouter.genesisAndPreorder → _runGenesisLeg then _runPreorderLeg)
  // and the chain's preorder cap is measured on the funds that leg just added, so the per-user
  // cap (the same genesis share, preorderExceeded above) always binds no later than the verse
  // ceiling. Additive gating on the pre-tx remaining was both redundant (it only ever fired
  // together with the per-user cap) and wrong on an unfunded verse (remaining 0 → a valid combo
  // read as "超出预购容量——最多可预购 0"). The preorder tab, whose tx has no genesis leg, keeps
  // the verse-remaining gate above.

  // Payment asset wallet balance. The connected build reads exact base units (bigint) — the
  // balance gate and Max fill use those integers directly; samples stay float and are
  // display-only (never a gate on the real build).
  const exactBalanceOf = (symbol: string) =>
    center.source === 'real' ? (liveBalances[symbol] ?? null) : null
  const harnessBalanceOf = (symbol: string) =>
    center.source === 'real' ? null : (walletBalances[symbol] ?? null)
  const balanceTextOf = (symbol: string): string | null => {
    const exact = exactBalanceOf(symbol)
    if (exact != null) return formatBaseUnits(exact.base, exact.decimals, locale)
    const harnessBalance = harnessBalanceOf(symbol)
    return harnessBalance != null ? formatAmount(harnessBalance, locale) : null
  }
  const balanceFillOf = (symbol: string): string => {
    const exact = exactBalanceOf(symbol)
    if (exact != null) return trimFractionZeros(formatUnits(exact.base, exact.decimals))
    const harnessBalance = harnessBalanceOf(symbol)
    return harnessBalance != null ? amountToInputString(harnessBalance) : ''
  }
  const balanceZeroOf = (symbol: string): boolean => {
    const exact = exactBalanceOf(symbol)
    if (exact != null) return exact.base === 0n
    const harnessBalance = harnessBalanceOf(symbol)
    return harnessBalance == null || harnessBalance <= 0
  }
  const walletBalanceText = balanceTextOf(payAsset)
  const preorderWalletBalanceText = balanceTextOf(effectivePreorderAsset)
  const mainBalanceBase = exactBalanceOf(payAsset)?.base ?? null
  const preorderBalanceBase = exactBalanceOf(effectivePreorderAsset)?.base ?? null
  // Insufficient balance: exact integer comparison when the wallet read landed; the sample
  // sample falls back to the float comparison for demo parity.
  const balanceShort =
    mainBalanceBase != null
      ? mainBase > mainBalanceBase
      : harnessBalanceOf(payAsset) != null &&
        Number.isFinite(numericAmount) &&
        numericAmount > (harnessBalanceOf(payAsset) as number)
  const showBalanceShort =
    balanceShort && !preorderTabExceeded && !(mode === 'leverage' && leverageExceeded)
  const preorderBalanceShort =
    preorderBalanceBase != null
      ? preorderInputBase > preorderBalanceBase
      : harnessBalanceOf(effectivePreorderAsset) != null &&
        Number.isFinite(numericPreorder) &&
        numericPreorder > (harnessBalanceOf(effectivePreorderAsset) as number)

  // One submit predicate for the form: the prewarm arms on exactly what the submit would
  // accept, so the background build and the click can never disagree about submittability.
  const formSubmittable =
    numericAmount > 0 &&
    !balanceShort &&
    !(mode === 'leverage' && (!leverageReady || leverageExceeded)) &&
    !(preorderOnly && (versePreorderRemaining == null || preorderTabExceeded)) &&
    !(
      !preorderOnly &&
      preorderEnabled &&
      (numericPreorder <= 0 || preorderExceeded || preorderBalanceShort)
    )

  /** Assemble the write (reads + calldata + review data) for the review dialog; the
   *  wallet call itself happens on the dialog's Confirm. */
  async function prepareSpec(session: VerseWriteContext): Promise<WriteSpec | null> {
    if (!executionReady || wiredKind == null) return null
    const eoa = center.address as Hex | null
    if (!eoa) return null
    // Everything execution-shaped comes from the session: its chain is the chain the wallet
    // actually answered on (probed), so the spec can never be assembled against a stale one.
    const chainId = session.chainId
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null
    const contracts = resolved.config.contracts.addresses
    const launcher = session.launcher
    const polend = contracts.POLend as Hex | undefined
    const router = contracts.OutrunRouter as Hex | undefined
    const kernel = resolved.config.kernel7702Implementation as Hex
    const hook = session.hook
    if (!polend || !router) return null
    try {
      const { reader } = session
      const uAsset = session.verse.uAsset
      const decimals = session.uAssetDecimals
      // Typed decimal string -> uAsset base units, exactly (never via float). Digits beyond
      // the asset precision are truncated, matching what the chain can represent.
      const toBase = (raw: string): bigint => toBaseUnits(raw, decimals)
      // Click-path budget: which tokens the write pulls and which contract spends them follow
      // from the chosen route, so the decimals and the allowance reads — they need nothing
      // else — ride one round. The credit contract is in that set only on the credit route;
      // the deployment tables key credits per family, so a missing one fails visibly here.
      const deployedCredit = (
        effectiveRoute === 'credit' ? contracts[`GenesisCredit.${raiseAssetSymbol}`] : undefined
      ) as Hex | undefined
      if (effectiveRoute === 'credit' && !deployedCredit) {
        throw new Error(`GenesisCredit.${raiseAssetSymbol} not deployed`)
      }
      // Dedicated Credit combos check the market cache first and only fall back to the factory
      // on a cold market; the resolved address must match the deployment-approved token.
      const creditToken =
        effectiveRoute === 'credit' && wiredKind === 'leverage-preorder'
          ? await resolveComboCredit(reader, polend, BigInt(verseId), uAsset, deployedCredit as Hex)
          : deployedCredit
      const plan = participationPullPlan({
        kind: wiredKind,
        route: effectiveRoute,
        payIsUAsset,
        preorderPayIsUAsset,
        payToken: (payAssetRecord?.id ?? null) as Hex | null,
        preorderToken: (effectivePreorderRecord?.id ?? null) as Hex | null,
        uAsset,
        credit: creditToken ?? null,
      })
      const resolvePlanSpender = (spender: 'router' | 'launcher' | 'polend'): Hex =>
        spender === 'launcher' ? launcher : spender === 'polend' ? polend : router
      const plannedPulls = plan.pulls.map((pull) => ({
        token: pull.token,
        spender: resolvePlanSpender(pull.spender),
      }))
      const facts = await readPullTokenFacts(reader, eoa, chainId, plannedPulls)
      // Reserve pay legs all share one shape (record → token → chain decimals → display):
      // the decimals came in the round above, so the leg construction is pure (fund-leg.ts).
      const reserveLegFor = (record: { id: string } | null, amount: string, symbol: string) => {
        if (!record) throw new Error('preorder reserve asset missing')
        const token = record.id as Hex
        return buildReserveLeg({
          token,
          amount,
          symbol,
          decimals: facts.decimalsOf(token),
        })
      }
      // Per-kind amounts (display → base units) and the pull legs behind the approval:
      // same-token legs arrive merged (one approve per token — ERC20 approve replaces, two
      // legs on one token must never emit two approves).
      let action
      let functionName: string
      let inputs: string
      let spender: Hex
      let target: Hex
      let pulls: { token: Hex; amount: bigint; display: string; spender?: Hex }[]
      if (wiredKind === 'genesis') {
        if (effectiveRoute === 'stake') {
          // Stake route (IOutrunRouter.genesisByToken): the pay asset is the SP's depositable
          // token; the router converts it through the SP's SY and stakes for genesis — the pull
          // token is the pay asset itself, the approval spender the router.
          if (!payAssetRecord?.sp) throw new Error('stake pay asset carries no SP')
          const token = payAssetRecord.id as Hex
          const sp = payAssetRecord.sp as Hex
          const tokenDecimals = facts.decimalsOf(token)
          const amountBase = toBaseUnits(amount, tokenDecimals)
          action = genesisByTokenCall(router, {
            sp,
            tokenIn: token,
            tokenAmount: amountBase,
            minSyOut: 0n,
            verseId: BigInt(verseId),
            genesisUser: eoa,
            minUAssetMinted: 0n,
          })
          functionName = 'genesisByToken'
          inputs = `${formatUnits(amountBase, tokenDecimals)} ${payAsset}`
          target = router
          spender = router
          pulls = [
            { token, amount: amountBase, display: `${formatUnits(amountBase, tokenDecimals)} ${payAsset}` },
          ]
        } else if (payIsUAsset) {
          const amountBase = toBase(amount)
          action = genesisCall(launcher, { verseId: BigInt(verseId), amountInUAsset: amountBase, user: eoa })
          functionName = 'genesis'
          inputs = `${formatUnits(amountBase, decimals)} ${raiseAssetSymbol}`
          target = launcher
          spender = launcher
          pulls = [
            { token: uAsset, amount: amountBase, display: `${formatUnits(amountBase, decimals)} ${raiseAssetSymbol}` },
          ]
        } else {
          // Reserve pay (IOutrunRouter.genesisByPSM): the router mints uAsset through the
          // registered PSM pair and forwards it — the pull token is the reserve.
          if (!payAssetRecord) throw new Error('reserve pay asset missing')
          const reserve = payAssetRecord.id as Hex
          const reserveDecimals = facts.decimalsOf(reserve)
          const amountBase = toBaseUnits(amount, reserveDecimals)
          action = genesisByPsmCall(router, {
            uAsset,
            reserveToken: reserve,
            amountIn: amountBase,
            verseId: BigInt(verseId),
            genesisUser: eoa,
          })
          functionName = 'genesisByPSM'
          inputs = `${formatUnits(amountBase, reserveDecimals)} ${payAsset}`
          target = router
          spender = router
          pulls = [
            { token: reserve, amount: amountBase, display: `${formatUnits(amountBase, reserveDecimals)} ${payAsset}` },
          ]
        }
      } else if (wiredKind === 'genesis-preorder') {
        const preorderBase = toBase(preorderAmount)
        const preorderDisplay = `${formatUnits(preorderBase, decimals)} ${raiseAssetSymbol}`
        if (effectiveRoute === 'stake') {
          // Stake genesis leg + preorder leg: two different pull tokens → two approve legs;
          // the combined entry rides the router's genesisAndPreorder. The preorder leg carries
          // its own FundInput — uAsset-direct or PSM mint for a reserve-paid preorder.
          if (!payAssetRecord?.sp) throw new Error('stake pay asset carries no SP')
          const token = payAssetRecord.id as Hex
          const sp = payAssetRecord.sp as Hex
          const tokenDecimals = facts.decimalsOf(token)
          const genesisBase = toBaseUnits(amount, tokenDecimals)
          const genesisDisplay = `${formatUnits(genesisBase, tokenDecimals)} ${payAsset}`
          if (preorderPayIsUAsset) {
            action = genesisAndPreorderCall(router, {
              verseId: BigInt(verseId),
              genesis: fundStakeInput(sp, token, genesisBase),
              preorder: fundUAssetInput(preorderBase),
              user: eoa,
            })
            functionName = 'genesisAndPreorder'
            inputs = `${genesisDisplay} + ${preorderDisplay}`
            target = router
            spender = router
            pulls = [
              { token, amount: genesisBase, display: genesisDisplay },
              { token: uAsset, amount: preorderBase, display: preorderDisplay },
            ]
          } else {
            const preorderLeg = reserveLegFor(
              effectivePreorderRecord,
              preorderAmount,
              effectivePreorderAsset,
            )
            action = genesisAndPreorderCall(router, {
              verseId: BigInt(verseId),
              genesis: fundStakeInput(sp, token, genesisBase),
              preorder: preorderLeg.funding,
              user: eoa,
            })
            functionName = 'genesisAndPreorder'
            inputs = `${genesisDisplay} + ${preorderLeg.display}`
            target = router
            spender = router
            pulls = mergePullLegs(
              { token, amount: genesisBase, display: genesisDisplay },
              preorderLeg,
            )
          }
        } else if (payIsUAsset) {
          const genesisBase = toBase(amount)
          if (preorderPayIsUAsset) {
            // Both legs draw the raise uAsset, so one merged uAsset pull approves the router
            // for the total.
            const totalBase = genesisBase + preorderBase
            action = genesisAndPreorderCall(router, {
              verseId: BigInt(verseId),
              genesis: fundUAssetInput(genesisBase),
              preorder: fundUAssetInput(preorderBase),
              user: eoa,
            })
            functionName = 'genesisAndPreorder'
            inputs = `${formatUnits(genesisBase, decimals)} + ${formatUnits(preorderBase, decimals)} ${raiseAssetSymbol}`
            target = router
            spender = router
            pulls = [
              { token: uAsset, amount: totalBase, display: `${formatUnits(totalBase, decimals)} ${raiseAssetSymbol}` },
            ]
          } else {
            // uAsset genesis + Psm preorder: two pull tokens → two approve legs; the typed
            // preorder amount is reserve-denominated and books the fee-adjusted mint.
            const preorderLeg = reserveLegFor(
              effectivePreorderRecord,
              preorderAmount,
              effectivePreorderAsset,
            )
            action = genesisAndPreorderCall(router, {
              verseId: BigInt(verseId),
              genesis: fundUAssetInput(genesisBase),
              preorder: preorderLeg.funding,
              user: eoa,
            })
            functionName = 'genesisAndPreorder'
            inputs = `${formatUnits(genesisBase, decimals)} ${raiseAssetSymbol} + ${preorderLeg.display}`
            target = router
            spender = router
            pulls = mergePullLegs(
              {
                token: uAsset,
                amount: genesisBase,
                display: `${formatUnits(genesisBase, decimals)} ${raiseAssetSymbol}`,
              },
              preorderLeg,
            )
          }
        } else {
          // Psm genesis leg (reserve): the router mints the genesis uAsset through the PSM pair;
          // the preorder leg carries its own FundInput — uAsset-direct or PSM mint. When both
          // legs pay the same reserve, the pulls merge into one approve of the summed amount.
          if (!payAssetRecord) throw new Error('reserve pay asset missing')
          const reserve = payAssetRecord.id as Hex
          const reserveDecimals = facts.decimalsOf(reserve)
          const genesisBase = toBaseUnits(amount, reserveDecimals)
          const genesisDisplay = `${formatUnits(genesisBase, reserveDecimals)} ${payAsset}`
          if (preorderPayIsUAsset) {
            action = genesisAndPreorderCall(router, {
              verseId: BigInt(verseId),
              genesis: fundPsmInput(reserve, genesisBase),
              preorder: fundUAssetInput(preorderBase),
              user: eoa,
            })
            functionName = 'genesisAndPreorder'
            inputs = `${genesisDisplay} + ${preorderDisplay}`
            target = router
            spender = router
            pulls = [
              { token: reserve, amount: genesisBase, display: genesisDisplay },
              { token: uAsset, amount: preorderBase, display: preorderDisplay },
            ]
          } else {
            const preorderLeg = reserveLegFor(
              effectivePreorderRecord,
              preorderAmount,
              effectivePreorderAsset,
            )
            action = genesisAndPreorderCall(router, {
              verseId: BigInt(verseId),
              genesis: fundPsmInput(reserve, genesisBase),
              preorder: preorderLeg.funding,
              user: eoa,
            })
            functionName = 'genesisAndPreorder'
            inputs = `${genesisDisplay} + ${preorderLeg.display}`
            target = router
            spender = router
            pulls = mergePullLegs(
              { token: reserve, amount: genesisBase, display: genesisDisplay },
              preorderLeg,
            )
          }
        }
      } else if (wiredKind === 'preorder-only') {
        if (payIsUAsset) {
          const preorderBase = toBase(preorderOnly ? amount : preorderAmount)
          action = preorderCall(launcher, {
            verseId: BigInt(verseId),
            amountInUAsset: preorderBase,
            user: eoa,
          })
          functionName = 'preorder'
          inputs = `${formatUnits(preorderBase, decimals)} ${raiseAssetSymbol}`
          target = launcher
          spender = launcher
          pulls = [
            { token: uAsset, amount: preorderBase, display: `${formatUnits(preorderBase, decimals)} ${raiseAssetSymbol}` },
          ]
        } else {
          // Reserve-paid preorder (IOutrunRouter.preorderByPSM): one transaction — the router
          // mints the uAsset through the registered PSM pair and forwards the full mint into
          // launcher preorder; the pull token is the reserve.
          if (!payAssetRecord) throw new Error('reserve pay asset missing')
          const reserveLeg = reserveLegFor(
            payAssetRecord,
            preorderOnly ? amount : preorderAmount,
            payAsset,
          )
          action = preorderByPsmCall(router, {
            uAsset,
            reserveToken: reserveLeg.token,
            amountIn: reserveLeg.amount,
            verseId: BigInt(verseId),
            preorderUser: eoa,
          })
          functionName = 'preorderByPSM'
          inputs = reserveLeg.display
          target = router
          spender = router
          pulls = [reserveLeg]
        }
      } else if (wiredKind === 'leverage-preorder') {
        // Router leveragedGenesisAndPreorder: the interest leg funds per route and the preorder
        // leg carries its own FundInput (uAsset-direct or PSM mint). Credit and mixed-reserve
        // routes pull two tokens → two approve legs; same-token legs merge into one pull.
        const preorderBase = toBase(preorderAmount)
        const preorderDisplay = `${formatUnits(preorderBase, decimals)} ${raiseAssetSymbol}`
        if (effectiveRoute === 'credit') {
          const credit = creditToken as Hex
          const creditDecimals = facts.decimalsOf(credit)
          const interestBase = toBaseUnits(amount, creditDecimals)
          if (preorderPayIsUAsset) {
            action = creditGenesisAndPreorderByUAssetCall(router, {
              verseId: BigInt(verseId),
              creditAmount: interestBase,
              preorderAmount: preorderBase,
            })
            functionName = 'leveragedGenesisWithCreditAndPreorderByUAsset'
            inputs = `${formatUnits(interestBase, creditDecimals)} ${payAsset} + ${preorderDisplay}`
            target = router
            spender = router
            pulls = [
              {
                token: credit,
                amount: interestBase,
                display: `${formatUnits(interestBase, creditDecimals)} ${payAsset}`,
                spender: polend,
              },
              { token: uAsset, amount: preorderBase, display: preorderDisplay, spender: router },
            ]
          } else {
            const preorderLeg = reserveLegFor(
              effectivePreorderRecord,
              preorderAmount,
              effectivePreorderAsset,
            )
            action = creditGenesisAndPreorderByPsmCall(router, {
              verseId: BigInt(verseId),
              creditAmount: interestBase,
              reserveToken: preorderLeg.token,
              amountIn: preorderLeg.amount,
            })
            functionName = 'leveragedGenesisWithCreditAndPreorderByPSM'
            inputs = `${formatUnits(interestBase, creditDecimals)} ${payAsset} + ${preorderLeg.display}`
            target = router
            spender = router
            pulls = [
              {
                token: credit,
                amount: interestBase,
                display: `${formatUnits(interestBase, creditDecimals)} ${payAsset}`,
                spender: polend,
              },
              {
                token: preorderLeg.token,
                amount: preorderLeg.amount,
                display: preorderLeg.display,
                spender: router,
              },
            ]
          }
        } else if (payIsUAsset && preorderPayIsUAsset) {
          // uAsset-direct leverage interest with a uAsset preorder: both legs pay the raise
          // asset itself
          const interestBase = toBase(amount)
          const totalBase = interestBase + preorderBase
          action = leveragedGenesisAndPreorderCall(router, {
            verseId: BigInt(verseId),
            genesis: fundUAssetInput(interestBase),
            preorder: fundUAssetInput(preorderBase),
            user: eoa,
          })
          functionName = 'leveragedGenesisAndPreorder'
          inputs = `${formatUnits(interestBase, decimals)} + ${preorderDisplay}`
          target = router
          spender = router
          pulls = [
            { token: uAsset, amount: totalBase, display: `${formatUnits(totalBase, decimals)} ${raiseAssetSymbol}` },
          ]
        } else if (payIsUAsset) {
          // uAsset-direct interest + PSM preorder: the router mints the preorder uAsset through
          // the PSM pair — the interest pulls uAsset, the preorder pulls the reserve.
          const preorderLeg = reserveLegFor(
            effectivePreorderRecord,
            preorderAmount,
            effectivePreorderAsset,
          )
          const interestBase = toBase(amount)
          action = leveragedGenesisAndPreorderCall(router, {
            verseId: BigInt(verseId),
            genesis: fundUAssetInput(interestBase),
            preorder: preorderLeg.funding,
            user: eoa,
          })
          functionName = 'leveragedGenesisAndPreorder'
          inputs = `${formatUnits(interestBase, decimals)} ${raiseAssetSymbol} + ${preorderLeg.display}`
          target = router
          spender = router
          pulls = mergePullLegs(
            {
              token: uAsset,
              amount: interestBase,
              display: `${formatUnits(interestBase, decimals)} ${raiseAssetSymbol}`,
            },
            preorderLeg,
          )
        } else {
          // Reserve interest leg (Psm): the router mints the interest uAsset through the PSM
          // pair — the quota preview above already nets the mint fee (tin) via netUAsset. The
          // preorder leg is uAsset-direct or PSM mint; two reserve legs on one token merge.
          if (!payAssetRecord) throw new Error('reserve pay asset missing')
          const reserve = payAssetRecord.id as Hex
          const reserveDecimals = facts.decimalsOf(reserve)
          const interestBase = toBaseUnits(amount, reserveDecimals)
          const interestDisplay = `${formatUnits(interestBase, reserveDecimals)} ${payAsset}`
          if (preorderPayIsUAsset) {
            action = leveragedGenesisAndPreorderCall(router, {
              verseId: BigInt(verseId),
              genesis: fundPsmInput(reserve, interestBase),
              preorder: fundUAssetInput(preorderBase),
              user: eoa,
            })
            functionName = 'leveragedGenesisAndPreorder'
            inputs = `${interestDisplay} + ${preorderDisplay}`
            target = router
            spender = router
            pulls = [
              { token: reserve, amount: interestBase, display: interestDisplay },
              { token: uAsset, amount: preorderBase, display: preorderDisplay },
            ]
          } else {
            const preorderLeg = reserveLegFor(
              effectivePreorderRecord,
              preorderAmount,
              effectivePreorderAsset,
            )
            action = leveragedGenesisAndPreorderCall(router, {
              verseId: BigInt(verseId),
              genesis: fundPsmInput(reserve, interestBase),
              preorder: preorderLeg.funding,
              user: eoa,
            })
            functionName = 'leveragedGenesisAndPreorder'
            inputs = `${interestDisplay} + ${preorderLeg.display}`
            target = router
            spender = router
            pulls = mergePullLegs(
              { token: reserve, amount: interestBase, display: interestDisplay },
              preorderLeg,
            )
          }
        }
      } else {
        // On-chain leverage single-leg entries mirror the wired interest routes: credit
        // escrow and uAsset-direct live on POLend (IPOLend), reserve pay on the router's
        // leveragedGenesisByPSM. Builder and pull token must follow the route — approving a
        // token the contract never pulls reverts the batch.
        if (effectiveRoute === 'credit') {
          // Deployment tables key credits per family (GenesisCredit.<SYM>); a bare key exists
          // nowhere — fail visibly instead of handing undefined to getTokenDecimals
          const credit = contracts[`GenesisCredit.${raiseAssetSymbol}`] as Hex | undefined
          if (!credit) throw new Error(`GenesisCredit.${raiseAssetSymbol} not deployed`)
          const creditDecimals = facts.decimalsOf(credit)
          const interestBase = toBaseUnits(amount, creditDecimals)
          action = leveragedGenesisWithCreditCall(polend, {
            verseId: BigInt(verseId),
            creditAmount: interestBase,
            user: eoa,
          })
          functionName = 'leveragedGenesisWithCredit'
          inputs = `${formatUnits(interestBase, creditDecimals)} ${payAsset}`
          target = polend
          spender = polend
          pulls = [
            { token: credit, amount: interestBase, display: `${formatUnits(interestBase, creditDecimals)} ${payAsset}` },
          ]
        } else if (payIsUAsset) {
          // uAsset-direct leverage: interest paid in the raise asset itself
          const interestBase = toBase(amount)
          action = leveragedGenesisCall(polend, {
            verseId: BigInt(verseId),
            interestAmount: interestBase,
            user: eoa,
          })
          functionName = 'leveragedGenesis'
          inputs = `${formatUnits(interestBase, decimals)} ${payAsset}`
          target = polend
          spender = polend
          pulls = [
            { token: uAsset, amount: interestBase, display: `${formatUnits(interestBase, decimals)} ${payAsset}` },
          ]
        } else {
          // Reserve interest (IOutrunRouter.leveragedGenesisByPSM): the router mints the
          // interest uAsset through the PSM pair and books the debt — the pull token is the
          // reserve.
          if (!payAssetRecord) throw new Error('reserve pay asset missing')
          const reserve = payAssetRecord.id as Hex
          const reserveDecimals = facts.decimalsOf(reserve)
          const interestBase = toBaseUnits(amount, reserveDecimals)
          action = leveragedGenesisByPsmCall(router, {
            uAsset,
            reserveToken: reserve,
            amountIn: interestBase,
            verseId: BigInt(verseId),
            genesisUser: eoa,
          })
          functionName = 'leveragedGenesisByPSM'
          inputs = `${formatUnits(interestBase, reserveDecimals)} ${payAsset}`
          target = router
          spender = router
          pulls = [
            { token: reserve, amount: interestBase, display: `${formatUnits(interestBase, reserveDecimals)} ${payAsset}` },
          ]
        }
      }
      // The allowances came in the round above. The branch must have settled on the plan the
      // reads ran against: a pull or a spender outside it fails the build instead of approving
      // a token the contract never pulls — or skipping one it does.
      const normalizedPulls = pulls.map((leg) => ({
        ...leg,
        spender: leg.spender ?? spender,
      }))
      const { approvals, displays: approvalDisplays } = participationApprovalPlan({
        plannedPulls,
        pulls: normalizedPulls,
        decimalsOf: facts.decimalsOf,
        allowanceOf: facts.allowanceOf,
      })
      const approvalLegs: BatchExecution[] = approvals.map((leg) =>
        approvalCall(leg.token, leg.spender, leg.amount),
      )
      const { calls, calldata: batch } = buildSessionWrite({
        hook,
        action,
        ...(approvalLegs.length === 1 ? { approval: approvalLegs[0] } : {}),
        ...(approvalLegs.length > 1 ? { approvals: approvalLegs } : {}),
      })
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          // Target follows the wired entry: single-leg uAsset genesis/preorder on the launcher,
          // credit and uAsset-direct leverage on POLend, everything else on the router.
          targetContract: target,
          functionName,
          inputs,
          minOutput: '—',
          fee: '—',
          gasPayer: eoa,
          // Lists exactly the approvals the batch executes — a pull leg already covered by
          // its allowance is not an authorization change.
          authorizationChange: approvalDisplays.length > 0 ? approvalDisplays.join(' + ') : '—',
          // The review panel renders no gas fields: the fee row comes from useGasQuote once
          // the dialog is open, so estimating here would only delay the dialog.
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel,
        expectedChainId: chainId,
        batchCallData: batch,
        calls,
        quoteId: `${verseId}:${wiredKind}:${pulls.reduce((sum, leg) => sum + leg.amount, 0n)}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
        // Participation changes this verse's server-rendered aggregates on the chain it
        // executes on — declaring the scope hands the post-write server refresh (cache
        // invalidation + prime + re-render) to the tx center's central wiring.
        writeScope: { kind: 'verse', chainId, verseId: String(verseId) },
      }
      return spec
    } catch (error) {
      // The caller owns the failure state: a stranded generation must not paint an error
      // line into a newer review window.
      if (error instanceof ComboCreditResolutionError) throw error
      return null
    }
  }

  /**
   * Session + spec assembly for the current form. Nothing here switches chains or touches the
   * host's UI state, so the background prewarm can run it mid-draft; the click runs it right
   * after its alignment and passes `aligned` so the session build takes the chain hand-off.
   * Returns null when the submit chain cannot serve a participation at all.
   */
  async function prepareParticipation(caller?: PrewarmBuildCaller): Promise<WriteSpec | null> {
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || !eoa || verseId == null) return null
    const session = await getVerseSession(
      {
        provider,
        chains: [viewExecChain],
        eoa,
        verseId: BigInt(verseId),
      },
      undefined,
      { useAlignedHandOff: caller?.aligned === true },
    )
    return prepareSpec(session)
  }

  // Layer 2: build this participation (and measure its fee) while the draft is still. The
  // click on the same draft reuses the product; anything else builds at click time.
  const prewarm = useWritePrewarm({
    enabled:
      executionReady &&
      formSubmittable &&
      !reviewing &&
      !arming &&
      !resolving &&
      !confirm.preparing &&
      !confirm.open,
    account: center.address as string | null,
    draftKey: `${verseId}:${mode}:${effectiveRoute}:${payAsset}:${amount}:${preorderEnabled}:${preorderAmount}:${effectivePreorderAsset}`,
    chainId: viewExecChain,
    provider: activeProvider,
    build: async (caller) => {
      const prepared = await prepareParticipation(caller)
      if (prepared != null) confirm.prewarm(prepared)
      return prepared
    },
  })

  /**
   * Open the review window and prepare its write.
   *
   * The click path is the live chain check plus the spec build; the shared confirmation
   * (`useTxConfirm`) then opens as soon as the spec is staged — its fee row holds its place
   * until the quote lands. Confirm stays disabled until the spec is staged
   * (`confirm.pendingSpec == null`).
   */
  async function startPreparation(
    resolvePrepared?: (caller?: PrewarmBuildCaller) => Promise<WriteSpec | null>,
  ): Promise<void> {
    // The button stays clickable while busy (it keeps its lit skin), so the re-entry guard
    // lives here: a second submit must not start a second preparation generation.
    if (resolving || confirm.preparing) return
    // The submit itself never warms the session: the build below resolves it right behind the
    // alignment's chain hand-off, and a prefetch started here would only add a chain probe.
    const seq = ++prepareSeq.current
    setReviewing(false)
    setResolveFailed(false)
    setResolving(true)
    let handedOff = false
    try {
      const provider = getActiveEip1193Provider()
      const eoa = center.address as Hex | null
      if (!provider || !eoa || verseId == null) return
      // Submission-time alignment: the wallet silently moves to the page's chain first
      // (it may have been switched wallet-side since the page loaded) and hands its chain to
      // the session build that follows — one chain probe for the whole click.
      if (!(await alignExecutionChain(viewExecChain))) {
        if (seq !== prepareSeq.current) return
        setLiveWrongChain(true)
        return
      }
      if (seq !== prepareSeq.current) return
      setLiveWrongChain(false)
      // A spec prewarmed while the draft was still is resolved only after this alignment
      // (a cold build must read the chain the send executes on) and accepted only for the
      // same chain, payer and verse. Both it and a fallback build run right behind the
      // alignment and take its chain hand-off.
      const supplied = resolvePrepared ? await resolvePrepared({ aligned: true }) : null
      const usable =
        supplied != null &&
        specMatches({ spec: supplied, chainId: viewExecChain, account: eoa, verseId })
      const spec: WriteSpec | null = usable
        ? supplied
        : await prepareParticipation({ aligned: true })
      if (seq !== prepareSeq.current) return
      setResolveFailed(spec == null ? 'generic' : false)
      if (!spec) {
        setReviewing(true)
        return
      }
      // Both wallet kinds go through the shared confirmation: embedded wallets stage a
      // review (gas row + Confirm); external wallets execute into their own prompt.
      await confirm.request(spec, {
        onBeforeExecute: () => setReceiptRows(receiptSnapshotRef.current),
      })
      if (seq === prepareSeq.current) setResolving(false)
      handedOff = true
    } catch (error) {
      if (seq !== prepareSeq.current) return
      if (error instanceof VerseChainError) {
        setLiveWrongChain(true)
        return
      }
      // The chain gate passed but the static half could not be read: open the review so the
      // degrade line sits next to a disabled Confirm instead of failing silently.
      setReviewing(true)
      setResolveFailed(error instanceof ComboCreditResolutionError ? 'credit' : 'generic')
    } finally {
      // On success `resolving` stays set until the review actually paints (see the open
      // effect), so the form CTA cannot start a second preparation in that window.
      if (!handedOff && seq === prepareSeq.current) setResolving(false)
    }
  }

  /** Balance/Max row (same structure as swap-panel; token symbol not repeated, shown by the adjacent Pay with;
   *  snapshot missing=-- + Max disabled). Text/fill are preformatted from exact base units. */
  function balanceRow(
    balanceText: string | null,
    fill: string,
    onMax: () => void,
    zero: boolean,
  ) {
    return (
      <span className="swap-panel__balance">
        {copy.verseDesk.balance}:{' '}
        {balanceText != null ? <span data-numeric>{balanceText}</span> : '--'}
        <button
          type="button"
          className="swap-panel__max"
          disabled={zero}
          onClick={onMax}
        >
          {copy.verseDesk.max}
        </button>
      </span>
    )
  }

  // Amount input Field: stake branch gets its own row; direct/credit/preorder side by side with Pay with
  const amountField = (
    <Field
      data-invalid={
        amountInvalid ||
        (mode === 'leverage' && leverageExceeded) ||
        preorderTabExceeded ||
        balanceShort
          ? true
          : undefined
      }
    >
      <div className="participation-field-head">
        <FieldLabel htmlFor="participation-amount">
          {preorderOnly
            ? copy.verse.preorderAmountLabel
            : mode === 'leverage'
              ? copy.verse.leverageInterestLabel
              : copy.verse.amount}
        </FieldLabel>
        {balanceRow(walletBalanceText, balanceFillOf(payAsset), () => {
          setAmount(balanceFillOf(payAsset))
          resetReview()
        }, balanceZeroOf(payAsset))}
      </div>
      <Input
        id="participation-amount"
        name="participation-amount"
        className="numeric-input"
        data-numeric
        inputMode="decimal"
        autoComplete="off"
        value={amount}
        maxLength={AMOUNT_MAX_CHARS}
        aria-invalid={
          amountInvalid ||
          (mode === 'leverage' && leverageExceeded) ||
          preorderTabExceeded ||
          balanceShort
            ? true
            : undefined
        }
        aria-describedby={showBalanceShort ? 'participation-balance-error' : undefined}
        onChange={(event) => {
          setAmount(sanitizeAmount(event.target.value))
          resetReview()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault()
        }}
        placeholder={copy.verse.amountPlaceholder}
      />
      {amountInvalid ? <FieldError>{copy.verse.inputError}</FieldError> : null}
      {preorderTabExceeded && versePreorderRemaining != null ? (
        <FieldError>
          {copy.verse.preorderCapacityExceeded.replace(
            '{cap}',
            `${remainingText ?? ''} ${raiseAssetSymbol}`,
          )}
        </FieldError>
      ) : null}
      {preorderOnly && versePreorderRemaining != null ? (
        <FieldDescription>
          {copy.verse.preorderHeadroom}{' '}
          <b data-numeric>
            {remainingText} {raiseAssetSymbol}
          </b>
        </FieldDescription>
      ) : null}
      {mode === 'leverage' && leverageExceeded && (exactDebtHeadroomBase != null || leverageHeadroom != null) ? (
        <FieldError>
          {copy.verse.leverageCapExceeded.replace(
            '{quota}',
            `${moneyText(exactDebtHeadroomBase, 18, leverageHeadroom ?? 0)} ${raiseAssetSymbol}`,
          )}
        </FieldError>
      ) : null}
      {showBalanceShort ? (
        <FieldError id="participation-balance-error">{copy.common.insufficientBalance}</FieldError>
      ) : null}
      {liveWrongChain ? (
        <FieldError id="participation-alignment-error">
          {copy.wallet.account.wrongNetworkBody}
        </FieldError>
      ) : null}
      {mode === 'leverage' && leverageQuota != null && leverageRate != null ? (
        <FieldDescription>
          {copy.verse.leverageDebtQuota}{' '}
          <b data-numeric>
            {leverageDebtText} {raiseAssetSymbol}
          </b>
        </FieldDescription>
      ) : null}
      {mode === 'leverage' && (exactDebtHeadroomBase != null || leverageHeadroom != null) ? (
        <FieldDescription>
          {copy.verse.leverageCapHeadroom}{' '}
          <b data-numeric>
            {moneyText(exactDebtHeadroomBase, 18, leverageHeadroom ?? 0)} {raiseAssetSymbol}
          </b>
        </FieldDescription>
      ) : null}
    </Field>
  )

  // Review runs in a small popup over the intact form (the inline card read too empty; dialog
  // body below). Single stage: figure summary, then straight to the wallet popup (no in-site
  // review station — no double review).
  // Meta strip = mode + preorder flag. Pay assets are deliberately NOT listed here: every
  // leg already carries its own symbol in the ledger below, so the strip would repeat them;
  // preorder-only's mode label already IS 「预购」.
  const reviewMetaParts =
    mode !== 'preorder' && preorderEnabled ? [modeLabel, copy.verse.preorderMode] : [modeLabel]

  // Ledger value cell: the figure plus, when that leg converts through the PSM, its derived
  // fee as a subordinate second line on the same right-aligned axis. Pairing is spatial, so
  // no indentation or duplicate fee rows are needed.
  const reviewValue = (
    amountText: string,
    asset: string,
    fee?: { percentText: string; feeText: string; asset: string } | null,
  ) => (
    <span className="participation-review__value">
      <span data-numeric>
        {amountText} {asset}
      </span>
      {fee != null ? (
        <span className="participation-review__fee" data-numeric>
          {copy.verse.directMintFee} {fee.percentText}% · {fee.feeText} {fee.asset}
        </span>
      ) : null}
    </span>
  )
  // Fee leg attached to the figure it converts: the genesis amount in standard mode, the paid
  // interest in leverage mode (the genesis figure there is the borrowed quota, not a payment)
  const genesisFee =
    mode === 'leverage'
      ? null
      : feeLegText(mainTinWad, mainBase, payDecimals, reserveFee, numericAmount, payAsset)
  const interestFee =
    mode === 'leverage'
      ? feeLegText(mainTinWad, mainBase, payDecimals, reserveFee, numericAmount, payAsset)
      : null
  const preorderFeeLeg = preorderPayIsUAsset
    ? null
    : feeLegText(
        preorderTinWad,
        preorderInputBase,
        preorderDecimals,
        preorderFee,
        numericPreorder,
        effectivePreorderAsset,
      )
  // Preorder-only tab has no enters-genesis group, so its conversion fee rides the pay row
  const preorderOnlyFeeLeg = preorderOnly
    ? feeLegText(mainTinWad, mainBase, payDecimals, reserveFee, numericAmount, preorderRowAsset)
    : null

  // Confirm and success share one ledger skeleton: the same meta
  // strip, the same groups, the same rows and value stacks — only the head and the action
  // pair change. Extracted here so a state can never drift into a second layout.
  const genesisSection = genesisRow ? (
    <section
      className="participation-review__group participation-review__group--genesis"
      aria-label={copy.verse.genesisGroupTitle}
    >
      <h4 className="participation-review__group-label">{copy.verse.genesisGroupTitle}</h4>
      <div className="participation-review__rows">
        <div className="participation-review__row participation-review__row--genesis">
          <span>{genesisRow.label}</span>
          {reviewValue(genesisEnterText, raiseAssetSymbol, genesisFee)}
        </div>
        {mode === 'leverage' && leverageRate != null ? (
          <div className="participation-review__row participation-review__row--muted">
            <span>{copy.verse.leverageInterestRateLabel}</span>
            <span data-numeric>{leverageRateText}%</span>
          </div>
        ) : null}
        {mode === 'leverage' && numericAmount > 0 ? (
          <div className="participation-review__row participation-review__row--genesis">
            <span>{copy.verse.leverageInterestPaidLabel}</span>
            {reviewValue(moneyText(mainMintBase, 18, netUAsset(numericAmount)), raiseAssetSymbol, interestFee)}
          </div>
        ) : null}
        {preorderEnabled ? (
          <div className="participation-review__row participation-review__row--genesis">
            <span>{copy.verse.preorderAmountLabel}</span>
            {reviewValue(preorderEnterText, raiseAssetSymbol, preorderFeeLeg)}
          </div>
        ) : null}
      </div>
    </section>
  ) : null
  // Exact pay rows: the SAME row model as before, with amounts rendered from typed-string
  // base units (merged same-asset legs sum in integers; multi-asset legs keep their own token).
  const payRowsExact = (() => {
    if (preorderOnly) return [{ ...payReviewRows[0]!, amountText: preorderPayText }]
    if (payRows.length > 1 && sameAssetPay) {
      const totalBase = mainBase + preorderInputBase
      return [{ ...payReviewRows[0]!, amountText: formatBaseUnits(totalBase, payDecimals, locale) }]
    }
    if (payRows.length > 1) {
      return [
        { ...payReviewRows[0]!, amountText: mainPayText },
        { ...payReviewRows[1]!, amountText: preorderPayText },
      ]
    }
    return [{ ...payReviewRows[0]!, amountText: mainPayText }]
  })()
  // Pay-token resolution for echo legs: option ids are contract addresses except the uAsset
  // pseudo-id (resolved against the deployment table, same rule as the balance table above).
  const payEchoOf = (symbol: string): TxSuccessEcho | null => {
    const record = routeAssets.find((item) => item.symbol === symbol)
    const eoa = center.address as Hex | null
    if (record == null || viewExecChain == null || eoa == null) return null
    const resolved = getClientChainConfig(viewExecChain)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null
    const token = record.id.startsWith('uasset:')
      ? resolved.config.contracts.addresses[`UAsset.${symbol}`]
      : record.id
    if (!token) return null
    // The 18 fallback covers the records that carry no decimals: the uAsset pseudo-id row
    // (uAsset is 18-dec by domain) and GenesisCredit (also 18-dec) — reserves carry their own.
    return { eoa, token: token as Hex, side: 'out', decimals: record.decimals ?? 18 }
  }
  // Receipt legs are snapshotted at the Confirm click (the form's amounts clear on landing);
  // the shared confirmation calls this ref's reader through onBeforeExecute.
  receiptSnapshotRef.current = participationReceiptRows(payRowsExact, payEchoOf)
  const paySection = (
    <section
      className="participation-review__group participation-review__group--pay"
      aria-label={copy.verse.payGroupTitle}
    >
      <h4 className="participation-review__group-label">{copy.verse.payGroupTitle}</h4>
      <div className="participation-review__rows">
        {payRowsExact.map((row) => (
          <div className="participation-review__row participation-review__row--pay" key={row.label}>
            <span>{row.label}</span>
            {reviewValue(row.amountText, row.asset, preorderOnly ? preorderOnlyFeeLeg : null)}
          </div>
        ))}
      </div>
    </section>
  )
  // Unwired route: Confirm is omitted, so the action row must not keep a half-width column
  const singleAction = center.source === 'real' && wiredKind == null

  return (
    <form
      className="participation-form"
      autoComplete="off"
      // First hover/tap/focus warms the session (see warmSession): a pointer that reaches the
      // form is the earliest reliable signal that this visitor will write.
      onPointerEnter={warmSession}
      onFocusCapture={warmSession}
      onSubmit={(event) => {
        event.preventDefault()
        // The CTA stays clickable while busy (it keeps its lit skin); a second submit must
        // not resolve a second prewarm or start a parallel preparation.
        if (arming || resolving || confirm.preparing) return
        if (!formSubmittable) {
          setInvalid(true)
          return
        }
        setArming(true)
        void (async () => {
          try {
            // A spec prewarmed for this draft and chain is used as-is; anything else is
            // built now inside startPreparation(). A failed prewarm never blocks the click.
            // Resolved after startPreparation aligned the wallet: a cold build must read the
            // chain the send executes on.
            await startPreparation((caller) => prewarm.resolve(caller))
          } finally {
            setArming(false)
          }
        })()
      }}
    >
      <FieldSet>
        <FieldLegend>{copy.verse.participateTitle}</FieldLegend>
        <FieldGroup>
          <Field>
            {/* Top-level mode toggle: tab style, bottom edge line doubles as divider (ax-echo-bar signature line anchors below it), distinct from the route segmented control */}
            <ToggleGroup
              className="participation-toggle participation-toggle--mode ax-echo-bar"
              variant="outline"
              spacing={0}
              aria-label={copy.verse.modeLabel}
              value={[mode]}
              onValueChange={(value) => {
                if (!value[0] || value[0] === mode) return
                setMode(value[0] as ParticipationMode)
                // Mode-scoped inputs are cleared on switch: the shared
                // amount state means a different thing per mode (participation / interest / preorder)
                setAmount('')
                setPreorderAmount('')
                setPreorderEnabled(false)
                resetReview()
              }}
            >
              <ToggleGroupItem value="standard">{copy.verse.standardMode}</ToggleGroupItem>
              <ToggleGroupItem value="leverage">{copy.verse.leverageMode}</ToggleGroupItem>
              <ToggleGroupItem value="preorder">{copy.verse.preorderMode}</ToggleGroupItem>
            </ToggleGroup>
            {preorderOnly ? <FieldDescription>{copy.verse.preorderHelp}</FieldDescription> : null}
          </Field>

          {!preorderOnly ? (
            <Field>
              <FieldLabel>{copy.verse.route}</FieldLabel>
              <ToggleGroup
                className="participation-toggle participation-toggle--routes"
                variant="outline"
                spacing={0}
                value={[effectiveRoute]}
                onValueChange={(value) => {
                  if (!value[0]) return
                  setRoute(value[0] as ParticipationRoute)
                  resetReview()
                }}
              >
                <ToggleGroupItem value="direct" disabled={!raiseAsset && reserves.length === 0}>
                  {copy.verse.directRoute}
                </ToggleGroupItem>
                {mode === 'leverage' ? (
                  <ToggleGroupItem value="credit" disabled={!creditAsset}>
                    {copy.verse.leverageCreditRoute}
                  </ToggleGroupItem>
                ) : (
                  <ToggleGroupItem value="stake" disabled={yieldSourceRegistry.length === 0}>
                    {copy.verse.stakeRoute}
                  </ToggleGroupItem>
                )}
              </ToggleGroup>
              {/* Route description kept only for stake (describes route behavior); direct/credit payment-method descriptions moved below the Pay with dropdown */}
              {effectiveRoute === 'stake' ? (
                <FieldDescription>{fill(copy.verse.stakeHelp, { asset: payAsset, raise: raiseAssetSymbol })}</FieldDescription>
              ) : null}
            </Field>
          ) : null}

          {/* Preorder tab: Verse-level capacity progress bar (used/cap), placed before payment asset + amount as constraint context;
              snapshot missing or zero capacity → no ratio to render, so the capacity area is hidden (CTA gating unchanged) */}
          {preorderOnly && versePreorderPercent != null ? (
            <Field>
              <ProgressMeter
                label={copy.verse.preorderCapacityLabel}
                value={versePreorderPercent}
                amount={preorderRaisedE}
                threshold={versePreorderCap}
                unit={raiseAssetSymbol}
                locale={locale}
              />
              <FieldDescription>{preorderCapNote}</FieldDescription>
            </Field>
          ) : null}

          {effectiveRoute === 'stake' ? (
            /* Stake route three cells in one row: source/participating asset/amount in one row, amount column widest */
            <div className="participation-trio">
              <Field>
                <FieldLabel htmlFor="stake-source">{copy.verse.stakeSourceLabel}</FieldLabel>
                <Select
                  name="stake-source"
                  items={yieldSourceRegistry.map((source) => ({ value: source.id, label: source.name }))}
                  value={activeSource?.id ?? ''}
                  onValueChange={(value) => {
                    if (value) setSourceId(value)
                    setAsset('')
                    resetReview()
                  }}
                >
                  <SelectTrigger id="stake-source">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false} align="start">
                    <SelectGroup>
                      {yieldSourceRegistry.map((source) => (
                        <SelectItem key={source.id} value={source.id}>
                          {source.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="stake-asset">{copy.verse.stakeAssetLabel}</FieldLabel>
                {routeAssets.length > 1 ? (
                  <Select
                    name="stake-asset"
                    items={routeAssets.map((item) => ({ value: item.symbol, label: item.symbol }))}
                    value={payAsset}
                    onValueChange={(value) => {
                      if (value) setAsset(value)
                      resetReview()
                    }}
                  >
                    <SelectTrigger id="stake-asset">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false} align="start">
                      <SelectGroup>
                        {routeAssets.map((item) => (
                          <SelectItem key={item.id} value={item.symbol}>
                            {item.symbol}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : payAsset ? (
                  <p className="participation-fixed-asset" data-numeric>
                    {payAsset}
                  </p>
                ) : null}
              </Field>
              {amountField}
            </div>
          ) : (
            /* Payment asset and amount side by side (a single row with one cell each takes too much space); preorder payment asset group matches direct payment (uAsset direct payment + reserve par direct swap) */
            <div className="participation-duo">
              <Field>
                <FieldLabel htmlFor="payment-asset">{copy.verse.payAsset}</FieldLabel>
                {routeAssets.length > 1 ? (
                  <Select
                    name="payment-asset"
                    items={routeAssets.map((item) => ({ value: item.symbol, label: item.symbol }))}
                    value={payAsset}
                    onValueChange={(value) => {
                      if (value) setAsset(value)
                      resetReview()
                    }}
                  >
                    <SelectTrigger id="payment-asset">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false} align="start">
                      <SelectGroup>
                        {routeAssets.map((item) => (
                          <SelectItem key={item.id} value={item.symbol}>
                            {item.symbol}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : payAsset ? (
                  <p className="participation-fixed-asset" data-numeric>
                    {payAsset}
                  </p>
                ) : null}
                {/* Payment-method description right under the Pay with dropdown: preorder/standard/leverage direct/credit uniformly dispatched.
                    A reserve payment states the on-chain PSM mint fee it pays on arrival; an unread rate keeps the par sentence. */}
                <FieldDescription>
                  {fill(
                    preorderOnly
                      ? payAsset === raiseAssetSymbol
                        ? copy.verse.uassetHelp
                        : reserveFee != null
                          ? copy.verse.directHelpFee
                          : copy.verse.directHelp
                      : effectiveRoute === 'credit'
                        ? copy.verse.leverageCreditHelp
                        : payAsset === raiseAssetSymbol
                          ? mode === 'leverage'
                            ? copy.verse.leverageUassetHelp
                            : copy.verse.uassetHelp
                          : mode === 'leverage'
                            ? reserveFee != null
                              ? copy.verse.leverageDirectHelpFee
                              : copy.verse.leverageDirectHelp
                            : reserveFee != null
                              ? copy.verse.directHelpFee
                              : copy.verse.directHelp,
                    {
                      asset: payAsset,
                      raise: raiseAssetSymbol,
                      ...(reserveFee != null
                        ? { fee: `${formatPercent(reserveFee * 100, locale)}%` }
                        : {}),
                    },
                  )}
                </FieldDescription>
              </Field>
              {amountField}
            </div>
          )}

          {!preorderOnly ? (
            <>
              <Field>
                <ToggleGroup
                  className="participation-toggle"
                  variant="outline"
                  spacing={0}
                  aria-label={copy.verse.oneClickPreorder}
                  value={preorderEnabled ? ['enabled'] : []}
                  onValueChange={(value) => {
                    setPreorderEnabled(value.includes('enabled'))
                    resetReview()
                  }}
                >
                  <ToggleGroupItem value="enabled">{copy.verse.oneClickPreorder}</ToggleGroupItem>
                </ToggleGroup>
              </Field>

              {preorderEnabled ? (
                <div className="participation-duo">
                  <Field>
                    <FieldLabel htmlFor="preorder-asset">{copy.verse.payAsset}</FieldLabel>
                    {preorderAssets.length > 1 ? (
                      <Select
                        name="preorder-asset"
                        items={preorderAssets.map((item) => ({ value: item.symbol, label: item.symbol }))}
                        value={effectivePreorderAsset}
                        onValueChange={(value) => {
                          if (value) setPreorderAsset(value)
                          resetReview()
                        }}
                      >
                        <SelectTrigger id="preorder-asset">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent alignItemWithTrigger={false} align="start">
                          <SelectGroup>
                            {preorderAssets.map((item) => (
                              <SelectItem key={item.id} value={item.symbol}>
                                {item.symbol}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    ) : effectivePreorderAsset ? (
                      <p className="participation-fixed-asset" data-numeric>
                        {effectivePreorderAsset}
                      </p>
                    ) : null}
                  </Field>
                  <Field data-invalid={
                    preorderInvalid || preorderExceeded || preorderBalanceShort ? true : undefined
                  }>
                    <div className="participation-field-head">
                      <FieldLabel htmlFor="preorder-amount">{copy.verse.preorderAmountLabel}</FieldLabel>
                      {balanceRow(
                        preorderWalletBalanceText,
                        balanceFillOf(effectivePreorderAsset),
                        () => {
                          setPreorderAmount(balanceFillOf(effectivePreorderAsset))
                          resetReview()
                        },
                        balanceZeroOf(effectivePreorderAsset),
                      )}
                    </div>
                  <Input
                    id="preorder-amount"
                    name="preorder-amount"
                    className="numeric-input"
                    data-numeric
                    inputMode="decimal"
                    autoComplete="off"
                    value={preorderAmount}
                    maxLength={AMOUNT_MAX_CHARS}
                    aria-invalid={
                      preorderInvalid || preorderExceeded || preorderBalanceShort ? true : undefined
                    }
                    aria-describedby={
                      preorderBalanceShort && !preorderExceeded ? 'preorder-balance-error' : undefined
                    }
                    onChange={(event) => {
                      setPreorderAmount(sanitizeAmount(event.target.value))
                      resetReview()
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
                        event.preventDefault()
                    }}
                    placeholder={copy.verse.amountPlaceholder}
                  />
                  {preorderInvalid ? <FieldError>{copy.verse.inputError}</FieldError> : null}
                  {preorderExceeded && preorderCap != null ? (
                    <FieldError>
                      {copy.verse.preorderCapExceeded.replace(
                        '{cap}',
                        `${capText ?? ''} ${raiseAssetSymbol}`,
                      )}
                    </FieldError>
                  ) : null}
                  {preorderBalanceShort && !preorderExceeded ? (
                    <FieldError id="preorder-balance-error">
                      {copy.common.insufficientBalance}
                    </FieldError>
                  ) : null}
                  {preorderCap != null && preorderCapNote != null ? (
                    <FieldDescription>
                      {copy.verse.preorderCapLabel}
                      <Tooltip>
                        <TooltipTrigger className="create-info" aria-label={preorderCapNote}>
                          <Info aria-hidden="true" />
                        </TooltipTrigger>
                        <TooltipContent>{preorderCapNote}</TooltipContent>
                      </Tooltip>
                      :{' '}
                      {/* unit stays outside data-numeric — a mono space before the symbol reads
                          twice as wide as a normal word space (swap-panel balance pattern) */}
                      <b data-numeric>{formatAmount(preorderCap, locale)}</b> <b>{raiseAssetSymbol}</b>
                    </FieldDescription>
                  ) : null}
                  </Field>
                </div>
              ) : null}
            </>
          ) : null}
        </FieldGroup>
      </FieldSet>

      <SourceRef value={sourceRef} />
      {/* CTA slot ladder: disconnected = the whole slot becomes the login button (same
          connectAction as the header wallet button; drafts stay filled — Launch submit-slot
          convention). A wallet outside the verse's landed chains never reaches the review
          dialog: the form CTA itself becomes the network switch —
          participation runs on any chain that actually holds the verse. */}
      {!connected ? (
        <Button
          type="button"
          variant="default"
          className="ax-ghost-cta"
          size="lg"
          onClick={connectAction}
        >
          <WalletCards data-icon="inline-start" aria-hidden="true" />
          {copy.common.connect}
        </Button>
      ) : (
        <Button
          type="submit"
          className="ax-ghost-cta"
          size="lg"
          {...ctaBusyProps(resolving || arming || confirm.preparing)}
          // While busy the button is lit and says it is preparing (the submit handler
          // ignores the click); the rest of the time these reasons keep it switched off.
          disabled={
            !resolving &&
            !arming &&
            !confirm.preparing &&
            (confirm.open ||
              reviewing ||
              (mode === 'leverage' && !leverageReady) ||
              (preorderOnly && versePreorderRemaining == null))
          }
        >
          {resolving || arming || confirm.preparing ? (
            <CtaBusyLabel locale={locale} action={copy.verse.review} />
          ) : (
            copy.verse.review
          )}
        </Button>
      )}
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        open={confirm.open || reviewing}
        title={copy.verse.reviewTitle}
        confirmLabel={copy.verse.confirm}
        review={{
          kind: 'custom',
          content: (
            <div
              className="participation-review participation-review--dialog"
              aria-live="polite"
            >
              <p className="participation-review__meta">{reviewMetaParts.join(' · ')}</p>
              {genesisSection}
              {paySection}
            </div>
          ),
        }}
        footer={
          <>
            <SourceRef value={sourceRef} />
            {center.source === 'real' && wiredKind == null ? (
              <p className="participation-review__note" role="note">
                {fill(copy.verse.reviewUnwired, { asset: payAsset })}
              </p>
            ) : null}
            {resolveFailed ? (
              <FieldError>
                {resolveFailed === 'credit'
                  ? copy.verse.creditRouteUnavailable
                  : copy.common.degrade.errorBody}
              </FieldError>
            ) : null}
          </>
        }
        actions={(lock) => (
          <div
            className={
              singleAction
                ? 'participation-review__actions participation-review__actions--single'
                : 'participation-review__actions'
            }
          >
            <Button variant="outline" onClick={resetReview}>
              <RotateCcw data-icon="inline-start" aria-hidden="true" />
              {copy.verse.revise}
            </Button>
            {center.source === 'real' && !connected ? (
              <Button className="ax-ghost-cta" onClick={connectAction}>
                {copy.common.connect}
              </Button>
            ) : center.source === 'real' && wiredKind == null ? null : (
              <Button
                className="ax-ghost-cta"
                // The shell owns the Confirm lock and hands it over (`lock`): unprepared,
                // running, failed gas, and the network fee still calculating. This panel adds
                // its own `resolving` — its prepare outlives the staging call — and `invalid`.
                disabled={resolving || lock.disabled || confirm.invalid}
                data-blocked={
                  resolving
                    ? 'resolving'
                    : confirm.running
                      ? 'running'
                      : confirm.pendingSpec == null
                        ? 'unprepared'
                        : confirm.gasFailed || confirm.invalid
                          ? 'gas-invalid'
                          : lock.disabled
                            ? 'fee-pending'
                            : undefined
                }
                onClick={() => void confirm.execute()}
              >
                {copy.verse.confirm}
              </Button>
            )}
          </div>
        )}
        onClose={resetReview}
      />
      {/* Feedback pair (dialog stacking discipline): progress = its own button-less dialog
          stacked on the review dialog (always second-to-last); confirmed yields to the
          generic receipt dialog, the last one. */}
      <TxProgressDialog
        locale={locale}
        title={copy.verse.reviewTitle}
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
          title={copy.verse.reviewTitleDone}
          lead={copy.verse.participateDoneLead}
          accent={copy.verse.participateDoneAccent}
          rows={receiptRows}
          txHash={receipt?.hash}
          txChainId={receipt?.chainId}
          receiptLogs={receipt?.logs ?? null}
          open={successOpen}
          onOpenChange={(next) => {
            setSuccessOpen(next)
            if (!next) {
              // No router.refresh() here: the tx center's post-write pipeline owns the server
              // tree (it waits for the index, drops the stale caches, then refreshes once). A
              // refresh on close either lands before that and replays the pre-write values off
              // the warm caches, or repeats a render that already happened. The close stays on
              // the immediate layer: re-read the panel's live balances and clear the landed
              // amounts (the gate has already reset the tx flow by now).
              setBalanceNonce((nonce) => nonce + 1)
              setAmount('')
              setPreorderAmount('')
              resetReview()
            }
          }}
          cta={{ label: copy.verse.viewPortfolio, href: localePath(locale, '/portfolio') }}
        />
    </form>
  )
}
