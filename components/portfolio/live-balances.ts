'use client'

// Portfolio personal ledger: the asset rows (uAsset + GenesisCredit), the USR
// savings cards, the CDP staked-position rows, the yield-vault rows and the to-do rows read
// through credential-free browser RPC clients — one probe per landed chain, merged by
// useAllChainLedger into ONE all-chain face (the same seam as the participations scan: personal
// values never ride the server path; the SSR getters stay accountless). The page is all-chain
// by contract (brief portfolio.md §3 「本页跨链只读」): what it shows
// never depends on the chain selector — every row carries the chain it lives on, and a
// chain-bound action executes on its row's chain (the wallet follows silently). Without a
// connected wallet the hook lands nothing and the SSR samples keep rendering.
//
// Transport discipline mirrors trade-balances/participations-scan: every read rides
// Multicall3 batches (≤50 calls per eth_call), dependency-ordered — static legs first, then the
// legs whose addresses/amounts earlier rounds resolved, then the CDP sweep — instead of
// parallel single requests through the wallet provider.
//
// CDP enumeration: OutrunStakingPosition has no per-owner index, but position ids are
// sequential (AutoIncrementIdUpgradeable._nextId) and never reused, so a 16-deep chunked sweep
// of positions(id) walks the table per staking contract and stops at the first zero owner —
// bounded by CDP_SWEEP_MAX_CHUNKS rounds so a runaway table cannot pin the page.
import { createContext, createElement, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { formatUnits, type Abi, type Hex } from 'viem'

import type {
  CdpPosition,
  PsmPair,
  PortfolioAction,
  UsrSavings,
  VaultRow,
  WalletAsset,
} from '@/lib/data/site-data'
import {
  erc20ReadAbi,
  incentivizerAbi,
  launcherAbi,
  polendAbi,
  psmAbi,
  stakingPositionAbi,
  usrVaultAbi,
  yieldVaultAbi,
} from '@/lib/web3/abis'
import { PROTECTION_WINDOW_MS } from '@/lib/data/types'
import { browserReadChainIds } from '@/lib/web3/browser-rpc'

import { useAccountCenter } from '../global/use-account-center'
import { useVerseWriteNonce } from '../global/verse-write-signal'
import { useLivePresence, useLiveProbeAttempt } from '../global/live-presence'
import {
  claimedRefundKinds,
  refundLegsRemaining,
  useRetiredRefundClaims,
  type RefundClaimRetirements,
} from '../global/refund-claim-retirement'
import { fetchOpenCdpPositions } from './cdp-position-hints'
import { browserReaderFor, type WalletProviderReader } from '../global/wallet-provider-reader'
import type { VerseHead } from './verse-scan-heads'
import {
  readInterestRefundClaimed as readInterestRefundClaimedOnChain,
  readVerseUnlockedAt,
} from '@/lib/data/verse-reads'
import type { RefundLeg } from '../verse/refund-claim'

export type { VerseHead }

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
/** uAsset families the probe walks; missing deployment legs skip their family rows. Exported for
 *  the cross-chain balance prefilter (cross-chain-balances.ts walks the same families). */
export const UASSET_FAMILIES = ['UETH', 'UUSD', 'UBNB'] as const
const STAKING_POSITION_PREFIX = 'OutrunStakingPosition.'
const PSM_PREFIX = 'OutrunPSM.'
/** Exported for cross-chain-balances.ts (same deployment-key conventions, same families) */
export const CREDIT_PREFIX = 'GenesisCredit.'
const VAULT_PREFIX = 'OutrunUSRVault.'
/** Exported for cross-chain-balances.ts */
export const UASSET_PREFIX = 'UAsset.'

export const CDP_SWEEP_CHUNK = 16
export const CDP_SWEEP_MAX_CHUNKS = 10
/** MemecoinYieldVault.MAX_REDEEM_REQUESTS — the queue sweep depth per settled verse */
export const VAULT_QUEUE_DEPTH = 5
/** MemecoinYieldVault REDEEM_DELAY fallback when the constant read fails (1 day on-chain) */
const REDEEM_DELAY_FALLBACK_MS = 24 * 3_600_000

export type PortfolioLedger = {
  chainId: number
  chainName: string
  /** Required ownership legs failed even though multicall itself resolved. */
  incomplete?: boolean
  /** uAsset + credit rows, zero balances excluded (no zero-value placeholders) */
  assets: WalletAsset[]
  /** PSM pair per uAsset symbol (Mint entry); families without a readable pair are absent */
  psmBySymbol: Record<string, PsmPair>
  /** Wallet's reserve-token balances by symbol (Mint dialog Redeem-side Max) */
  reserveBalances: Record<string, number>
  /** Wallet's uAsset balances by symbol (dialog balance legs) */
  uAssetBalances: Record<string, number>
  /** USR savings cards, zero-share vaults excluded */
  savings: UsrSavings[]
  /** Wallet's CDP positions on this chain */
  cdpPositions: CdpPosition[]
  /** Yield-vault holdings per settled verse on this chain (shares/waiting/ready; apr7d has no
   *  chain source → null renders '--', readyUsd has no memecoin price source → null) */
  vaultRows: VaultRow[]
  /** To-do rows — the protection-window reminder alone (the zone's only content): an
   *  Unlocked verse whose 24-hour window is open while this wallet's standard Genesis
   *  principal is still unclaimed */
  actions: PortfolioAction[]
  /** Refund-stage verses where this wallet still has funds to claim back */
  refunds: RefundHolding[]
  /** KPI strip counts: to-do rows + verses with a live claimable (matured redeem/claim). The
   *  ids ride along so the all-chain merge can count a verse claimable on two chains once. */
  signals: { actionCount: number; claimableVerses: number; claimableVerseIds: readonly string[] }
}

/** One verse's refundable funds on one chain (the portfolio's dedicated refund zone). */
export type RefundHolding = {
  /** The chain the funds sit on — null until the all-chain merge tags the row */
  chainId: number | null
  verse: { id: string; symbol: string; name: string }
  raiseAsset: string
  /** Unrefunded legs in claim order: standard funds, leverage interest, preorder funds */
  legs: RefundLeg[]
  /** Σ legs */
  amount: number
  usdPrice: number | null
}

/** One settled verse leg as the two derivations below consume it (the probe resolves the reads). */
type SettledLeg = {
  verse: VerseHead
  raiseAsset: string
  decimals: number
  /** launcher userGenesisData: (genesisFund, isRefunded, isRedeemed) */
  genesis: [bigint, boolean, boolean] | null
  /** launcher userPreorderData: (funds, claimedMemecoin, isRefunded) */
  preorder: [bigint, bigint, boolean] | null
}

/** Refund holdings from the probe's Refund-stage legs. The launcher legs drop out once their
 *  one-shot isRefunded flag flips; the leverage-interest leg has no flag in any view, so it is
 *  armed only by a confirmed "not yet claimed" log read — an unreadable read (null) leaves the
 *  leg out rather than risking a batch that reverts one-shot. Pure — pinned by the suite. */
export function refundHoldingsFromLegs(
  legs: ReadonlyArray<
    SettledLeg & {
      /** POLend totalInterestPaid for this wallet on the verse */
      interest: bigint
      /** ClaimRefund / CreditRefunded log hit: true = already claimed, null = unreadable */
      interestClaimed: boolean | null
    }
  >,
  usdPrices: UsdPriceTable,
): RefundHolding[] {
  const holdings: RefundHolding[] = []
  for (const leg of legs) {
    const { genesis, preorder, decimals } = leg
    if (genesis == null || preorder == null) continue
    const asAmount = (value: bigint) => Number(formatUnits(value, decimals))
    const refundLegs: RefundLeg[] = []
    if (genesis[0] > 0n && !genesis[1]) refundLegs.push({ kind: 'normal', amount: asAmount(genesis[0]) })
    if (leg.interest > 0n && leg.interestClaimed === false) {
      refundLegs.push({ kind: 'leverage', amount: asAmount(leg.interest) })
    }
    if (preorder[0] > 0n && !preorder[2]) refundLegs.push({ kind: 'preorder', amount: asAmount(preorder[0]) })
    if (refundLegs.length === 0) continue
    holdings.push({
      chainId: null,
      verse: { id: leg.verse.id, symbol: leg.verse.symbol, name: leg.verse.name },
      raiseAsset: leg.raiseAsset,
      legs: refundLegs,
      amount: refundLegs.reduce((sum, entry) => sum + entry.amount, 0),
      usdPrice: usdPrices[leg.raiseAsset] ?? null,
    })
  }
  return holdings
}

/** Protection-window reminders from the probe's Unlocked-stage legs. The reminder speaks for a
 *  standard Genesis participant whose principal is still unclaimed: `isRedeemed` flips on
 *  redeemAuxiliaryLiquidity (MemeverseLiquidityImpl.sol:664), the first step of the exit, and
 *  the conserved principal is exactly the committed genesis fund (genesis.md:32-43). A wallet
 *  that has already claimed has engaged with the exit and gets no reminder. The window runs
 *  PROTECTION_WINDOW_MS from the transaction that moved the verse to Unlocked — a leg with no
 *  transition on record, or a closed window, yields nothing. Pure — pinned by the suite. */
export function protectionActionsFromLegs(
  legs: ReadonlyArray<
    SettledLeg & {
      /** Block time of the ChangeStage → Unlocked transaction; null = none on record */
      unlockedAt: number | null
    }
  >,
  input: { nowMs: number },
): PortfolioAction[] {
  const actions: PortfolioAction[] = []
  for (const leg of legs) {
    const genesis = leg.genesis
    if (genesis == null || genesis[0] <= 0n || genesis[2] || leg.unlockedAt == null) continue
    const deadlineMs = leg.unlockedAt * 1000 + PROTECTION_WINDOW_MS
    if (deadlineMs <= input.nowMs) continue
    const amount = Number(formatUnits(genesis[0], leg.decimals))
    actions.push({
      kind: 'protection',
      verse: { id: leg.verse.id, symbol: leg.verse.symbol, name: leg.verse.name, raiseAsset: leg.raiseAsset },
      deadline: new Date(deadlineMs).toISOString(),
      remainingMs: deadlineMs - input.nowMs,
      amount,
    })
  }
  return actions
}

/** Whether a refund row still has an unretired leg on this chain. A row reduced to nothing is
 *  hidden; a row with a remaining kind (e.g. an interest leg a later probe could read) stays
 *  visible. */
export function refundRowVisible(
  row: RefundHolding,
  chainId: number,
  account: string | null,
  retiredClaims: RefundClaimRetirements,
): boolean {
  const claimed = claimedRefundKinds(account, chainId, row.verse.id, retiredClaims)
  return refundLegsRemaining(row.legs, claimed).length > 0
}

/** Page-level presence predicate for the all-zones-empty gate (live-presence.ts): mirrors the
 *  SSR hasZoneData face — five zone row arrays; zero rows are already filtered at the row
 *  builders, so a non-empty array is a real holding, not a placeholder. A fully retired refund
 *  row is already claimed: it must not keep the empty gate "present" while the probe catches
 *  up. */
export function ledgerZonesPresent(
  ledger: PortfolioLedger,
  retiredClaims?: { account: string | null; claims: RefundClaimRetirements },
  includeWallet = true,
): boolean {
  const refundPresent =
    retiredClaims == null
      ? ledger.refunds.length > 0
      : ledger.refunds.some((row) =>
          refundRowVisible(row, ledger.chainId, retiredClaims.account, retiredClaims.claims),
        )
  return (
    (includeWallet && ledger.assets.length > 0) ||
    ledger.savings.length > 0 ||
    refundPresent ||
    ledger.cdpPositions.length > 0 ||
    ledger.vaultRows.length > 0 ||
    ledger.actions.length > 0
  )
}

type ProbeCall = { address: Hex; abi: Abi; functionName: string; args?: unknown[] }
type ProbeSlot = { status: 'success'; result: unknown } | { status: 'failure' }

/** Multicall3 eth_call budget per round (same ceiling as the server data layer and
 *  trade-balances); batchOf chunks oversized lists into sequential sub-rounds */
const MULTICALL_CHUNK = 50

/** uAsset → USD price table (SSR-provided: UUSD PSM par, UETH/UBNB native Chainlink feeds) */
export type UsdPriceTable = Record<string, number | null>

type ChainMeta = { chainId: number; chainName: string }

/** One multicall round; an empty list resolves without a round trip. Lists longer than
 *  MULTICALL_CHUNK are chunked into sequential eth_calls — parallel request bursts are what trip
 *  public-RPC rate limits (same rationale as the verse probe). */
async function batchOf(client: WalletProviderReader['client'], list: ProbeCall[]): Promise<ProbeSlot[]> {
  if (list.length === 0) return []
  const runChunk = async (chunk: ProbeCall[]): Promise<ProbeSlot[]> =>
    (await client.multicall({
      // Heterogeneous contracts: shapes are structurally valid, results consume per-index
      contracts: chunk as unknown as Parameters<typeof client.multicall>[0]['contracts'],
      allowFailure: true,
    })) as unknown as ProbeSlot[]
  if (list.length <= MULTICALL_CHUNK) return runChunk(list)
  const out: ProbeSlot[] = []
  for (let i = 0; i < list.length; i += MULTICALL_CHUNK) {
    out.push(...(await runChunk(list.slice(i, i + MULTICALL_CHUNK))))
  }
  return out
}

function slotValue(slots: ProbeSlot[], index: number): unknown {
  const slot = slots[index]
  return slot != null && slot.status === 'success' ? slot.result : undefined
}

function asBigint(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value
  return null
}

function asAddress(value: unknown): Hex | null {
  return typeof value === 'string' && value.startsWith('0x') ? (value as Hex) : null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** ABI tuple decode: viem emits positional arrays or name-keyed objects depending on the
 *  output shape — Object.values restores positional order for the object form. */
function asTupleOrValues(value: unknown): readonly unknown[] | null {
  if (Array.isArray(value)) return value
  if (value !== null && typeof value === 'object') return Object.values(value)
  return null
}

/** positions(id) tuple: [owner, syStaked, principalDebt, accruedInterest, lastRate] */
type PositionTuple = readonly [Hex, bigint, bigint, bigint, bigint] | null

function asPositionTuple(value: unknown): PositionTuple {
  if (!Array.isArray(value) || value.length < 2) return null
  const owner = asAddress(value[0])
  const syStaked = asBigint(value[1])
  if (owner == null || syStaked == null) return null
  return [owner, syStaked, asBigint(value[2]) ?? 0n, asBigint(value[3]) ?? 0n, asBigint(value[4]) ?? 0n]
}

/** CDP sweep id window for one round: ids run 1..idCounter (idCounter from the contract's
 *  AutoIncrementId counter — a full redeem DELETES the position, so the table has observable
 *  holes and a zero owner mid-table means "redeemed", not "table ended"; the sweep therefore
 *  filters owner===account and never early-stops on a hole). */
export function sweepIdWindow(counter: number, startId: number, size: number): number[] {
  const last = Math.min(startId + size - 1, Math.max(counter, 0))
  return Array.from({ length: Math.max(0, last - startId + 1) }, (_, i) => startId + i)
}

/** Fixed slot layout of one settled verse's cluster round (11 calls/verse: 5 vault scalars +
 *  VAULT_QUEUE_DEPTH queue entries + 1 incentivizer claimable). Pure and unit-tested — the
 *  probe pushes calls in exactly this order and consumes through these indices, so producer
 *  and consumer share one definition and a stride drift is structurally impossible. */
export const VAULT_CLUSTER_CALLS_PER_VERSE = 5 + VAULT_QUEUE_DEPTH + 1

export type SettledClusterSlots = {
  shares: number
  claimable: number
  redeemDelay: number
  symbol: number
  decimals: number
  queue: number[]
  claimableReward: number
}

export function settledClusterLayout(count: number): SettledClusterSlots[] {
  return Array.from({ length: Math.max(0, count) }, (_, verse) => {
    const base = verse * VAULT_CLUSTER_CALLS_PER_VERSE
    return {
      shares: base,
      claimable: base + 1,
      redeemDelay: base + 2,
      symbol: base + 3,
      decimals: base + 4,
      queue: Array.from({ length: VAULT_QUEUE_DEPTH }, (_, i) => base + 5 + i),
      claimableReward: base + 5 + VAULT_QUEUE_DEPTH,
    }
  })
}

/** Asset rows from the probe's balance legs: zero balances drop out (a zero row is a
 *  placeholder, not a holding); credit rows price off the same-family uAsset (a GenesisCredit
 *  is a 1:1 claim on the uAsset). Current-chain scoped: one chain leg per row. */
export function assetRowsFromLegs(
  legs: ReadonlyArray<{ symbol: string; kind: 'uasset' | 'credit'; amount: number }>,
  usdPrices: UsdPriceTable,
  chain: ChainMeta,
): WalletAsset[] {
  // Credit symbols share the uAsset family suffix, so one table prices both kinds
  return legs
    .filter((leg) => leg.amount > 0)
    .map((leg) => ({
      assetId: `live:${chain.chainId}:${leg.symbol}`,
      symbol: leg.symbol,
      kind: leg.kind,
      usdPrice: usdPrices[leg.symbol] ?? null,
      total: leg.amount,
      chains: [{ chainId: chain.chainId, chainName: chain.chainName, amount: leg.amount }],
      bridgeable: true,
    }))
}

/** PSM pair view: fees are 18-dec point values on-chain (tin/tout) and ratios in the pair
 *  shape; headroom = stockCap − netUAssetMinted (the mint gate's own operands). */
export function psmPairFromLegs(legs: {
  chainId: number
  reserveSymbol: string
  tin: bigint
  tout: bigint
  stockCap: bigint
  netUAssetMinted: bigint
  reserveAvailable: number
}): PsmPair {
  return {
    chainId: legs.chainId,
    reserveSymbol: legs.reserveSymbol,
    feeIn: Number(legs.tin) / 1e18,
    feeOut: Number(legs.tout) / 1e18,
    headroom: legs.stockCap > legs.netUAssetMinted
      ? Number(formatUnits(legs.stockCap - legs.netUAssetMinted, 18))
      : 0,
    reserveAvailable: legs.reserveAvailable,
  }
}

/** Savings card: usrRate is an 18-dec point value (zero = accrual off — the two-state the card
 *  renders); myAssets comes from the vault's own convertToAssets preview, so the index math is
 *  the contract's, not the client's. */
export function savingsRowFromLegs(legs: {
  chain: ChainMeta
  uAssetSymbol: string
  shareSymbol: string
  usrRate: bigint
  mySharesBase: bigint
  shareDecimals: number
  myAssetsBase: bigint
  assetDecimals: number
  lastSettledAtMs: number
  usdPrice: number | null
}): UsrSavings {
  return {
    id: `usr:${legs.chain.chainId}:${legs.uAssetSymbol}`,
    shareSymbol: legs.shareSymbol,
    uAssetSymbol: legs.uAssetSymbol,
    chainId: legs.chain.chainId,
    chainName: legs.chain.chainName,
    rate: Number(legs.usrRate) / 1e18,
    rateActive: legs.usrRate > 0n,
    capped: false,
    myShares: Number(formatUnits(legs.mySharesBase, legs.shareDecimals)),
    myAssets: Number(formatUnits(legs.myAssetsBase, legs.assetDecimals)),
    usdPrice: legs.usdPrice,
    lastSettledAt: new Date(legs.lastSettledAtMs).toISOString(),
  }
}

/** CDP row: collateral shows in SY units (SY() decimals); debt is the contract's positionDebt
 *  view (principal + settled + pending interest). The yield-source label is the deployment key
 *  suffix — the brand name has no chain source (same convention as the server stake-source
 *  registry). */
export function cdpRowFromLegs(legs: {
  chain: ChainMeta
  positionId: number
  spAddress: Hex
  collateralSymbol: string
  syStaked: bigint
  syDecimals: number
  debt: bigint
  debtDecimals: number
  uAssetSymbol: string
}): CdpPosition {
  return {
    id: `sp:${legs.chain.chainId}:${legs.collateralSymbol}:${legs.positionId}`,
    chainId: legs.chain.chainId,
    chainName: legs.chain.chainName,
    collateralSymbol: legs.collateralSymbol,
    collateralAmount: Number(formatUnits(legs.syStaked, legs.syDecimals)),
    debt: Number(formatUnits(legs.debt, legs.debtDecimals)),
    uAssetSymbol: legs.uAssetSymbol,
    yieldSource: legs.collateralSymbol,
    positionId: legs.positionId,
    spAddress: legs.spAddress,
  }
}

function deploymentSuffixes(addresses: Record<string, string>, prefix: string): string[] {
  return Object.keys(addresses)
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length))
    .sort()
}

/** Vault holdings row: waiting = Σ immature queue lockedAssets (already asset units at
 *  requestRedeem), ready = the vault's own claimable conversion (claimableRedeemRequest →
 *  convertToAssets). apr7d/readyUsd have no chain source → null ('--' / hidden USD). */
export function vaultRowFromLegs(legs: {
  verse: VerseHead
  shareSymbol: string
  mySharesBase: bigint
  shareDecimals: number
  waitingBase: bigint
  readyAssetsBase: bigint
  assetDecimals: number
}): VaultRow {
  return {
    verse: { id: legs.verse.id, symbol: legs.verse.symbol, name: legs.verse.name },
    shareSymbol: legs.shareSymbol,
    myShares: Number(formatUnits(legs.mySharesBase, legs.shareDecimals)),
    apr7d: null,
    waitingTotal: Number(formatUnits(legs.waitingBase, legs.assetDecimals)),
    readyTotal: Number(formatUnits(legs.readyAssetsBase, legs.assetDecimals)),
    readyUsd: null,
  }
}

/** getMemeverseByVerseId tuple view (positional field slice; viem may decode named structs to
 *  objects — Object.values restores the positional order either way) */
type MemeverseView = {
  uAsset: Hex | null
  /** Stage enum: 0=Genesis 1=Refund 2=Locked 3=Unlocked */
  stage: number | null
  yieldVault: Hex | null
  incentivizer: Hex | null
}

function asMemeverseView(value: unknown): MemeverseView {
  const tuple = Array.isArray(value) ? value : value !== null && typeof value === 'object' ? Object.values(value) : []
  const stage = asNumber(tuple[5])
  return {
    uAsset: asAddress(tuple[4]),
    stage: stage != null && stage >= 0 && stage <= 3 ? stage : null,
    yieldVault: asAddress(tuple[9]),
    incentivizer: asAddress(tuple[11]),
  }
}

/** Queue maturity split per entry: matured when REDEEM_DELAY elapsed since requestTime —
 *  the same comparison the vault's claimableRedeemRequest runs on-chain. */
export function splitRedeemQueue(
  entries: ReadonlyArray<{ lockedAssets: bigint; requestTimeMs: number } | null>,
  redeemDelayMs: number,
  nowMs: number,
): { waitingBase: bigint } {
  let waitingBase = 0n
  for (const entry of entries) {
    if (entry == null || entry.lockedAssets <= 0n) continue
    if (entry.requestTimeMs + redeemDelayMs > nowMs) waitingBase += entry.lockedAssets
  }
  return { waitingBase }
}

/** CDP discovery decision (pure): the subgraph's owner-scoped hint list either drives a verify
 *  round (layout = lowercase-sp candidates in hint order) or falls back to the full-table sweep.
 *  Sweep triggers: no hint list at all (endpoint missing / query failed), or hints that exist
 *  but ALL miss the deployed staking contracts (index/config drift). An empty list is a real
 *  "no positions" answer from the graph, not a fallback. */
export type CdpDiscoveryPlan =
  | { mode: 'verify'; layout: Array<{ sp: string; positionId: number }> }
  | { mode: 'sweep' }

export function planCdpDiscovery(
  hints: ReadonlyArray<{ sp: string; positionId: number }> | null,
  spAddresses: ReadonlyArray<string>,
): CdpDiscoveryPlan {
  if (hints == null) return { mode: 'sweep' }
  const known = new Set(spAddresses.map((address) => address.toLowerCase()))
  const layout: Array<{ sp: string; positionId: number }> = []
  for (const hint of hints) {
    const sp = hint.sp.toLowerCase()
    if (known.has(sp)) layout.push({ sp, positionId: hint.positionId })
  }
  if (hints.length > 0 && layout.length === 0) return { mode: 'sweep' }
  return { mode: 'verify', layout }
}

/** Full ledger probe on the reader's chain: resolve (PSM config, SP identities) → balances →
 *  savings conversion → CDP discovery (subgraph-hint verify, full-table sweep fallback) →
 *  matched debts → verse rounds (struct/refund legs → settled vault clusters → dependent
 *  claimable conversion). Throws on transport failure — the hook nulls its rows and the zones
 *  keep their SSR faces. */
async function probePortfolioLedger(
  reader: WalletProviderReader,
  account: Hex,
  usdPrices: UsdPriceTable,
  verses: VerseHead[],
  subgraphEndpoint: string | null,
  writeNonce: number,
  logDeps: ProbeLogDeps,
): Promise<PortfolioLedger> {
  const client = reader.client
  const addresses = reader.addresses as Record<string, string>
  const chain: ChainMeta = {
    chainId: client.chain?.id ?? 0,
    chainName: client.chain?.name ?? String(client.chain?.id ?? 0),
  }
  const uAssetAddr = new Map<string, Hex | null>()
  const uAssetByAddress = new Map<string, string>()
  for (const symbol of UASSET_FAMILIES) {
    const addr = (addresses[`${UASSET_PREFIX}${symbol}`] ?? null) as Hex | null
    uAssetAddr.set(symbol, addr)
    if (addr) uAssetByAddress.set(addr.toLowerCase(), symbol)
  }
  const spEntries = deploymentSuffixes(addresses, STAKING_POSITION_PREFIX).map((collateral) => ({
    collateral,
    address: addresses[`${STAKING_POSITION_PREFIX}${collateral}`] as Hex,
  }))
  const psmEntries = deploymentSuffixes(addresses, PSM_PREFIX).map((symbol) => ({
    symbol,
    address: addresses[`${PSM_PREFIX}${symbol}`] as Hex,
  }))

  // Round 1 — resolve legs: PSM config + reserve identity, staking-position identities
  const resolveCalls: ProbeCall[] = []
  const resolveIndex = new Map<string, number>()
  for (const psm of psmEntries) {
    for (const fn of ['reserveToken', 'tin', 'tout', 'stockCap', 'netUAssetMinted'] as const) {
      resolveIndex.set(`psm:${psm.symbol}:${fn}`, resolveCalls.length)
      resolveCalls.push({ address: psm.address, abi: psmAbi, functionName: fn })
    }
  }
  for (const sp of spEntries) {
    for (const fn of ['uAsset', 'SY', 'idCounter'] as const) {
      resolveIndex.set(`sp:${sp.collateral}:${fn}`, resolveCalls.length)
      resolveCalls.push({ address: sp.address, abi: stakingPositionAbi, functionName: fn })
    }
  }
  const resolved = await batchOf(client, resolveCalls)
  const resolvedAt = (key: string): unknown => slotValue(resolved, resolveIndex.get(key) ?? -1)

  // A zero-address reserveToken means the family has no PSM pair on this chain (UETH/UBNB on
  // BSC carry their reserves on the native chains) — absent, never a balanceOf target
  const reserveBySymbol = new Map(
    psmEntries.map((psm) => {
      const reserve = asAddress(resolvedAt(`psm:${psm.symbol}:reserveToken`))
      return [psm.symbol, reserve != null && reserve !== ZERO_ADDRESS ? reserve : null] as const
    }),
  )
  const spCounter = new Map<string, number>(
    spEntries.map((sp) => {
      const counter = asBigint(resolvedAt(`sp:${sp.collateral}:idCounter`))
      return [sp.collateral, counter != null ? Number(counter) : 0] as const
    }),
  )
  const syByCollateral = new Map(
    spEntries.map((sp) => [sp.collateral, asAddress(resolvedAt(`sp:${sp.collateral}:SY`))] as const),
  )
  const spUAssetSymbol = new Map(
    spEntries.map((sp) => {
      const addr = asAddress(resolvedAt(`sp:${sp.collateral}:uAsset`))
      return [sp.collateral, addr != null ? (uAssetByAddress.get(addr.toLowerCase()) ?? null) : null] as const
    }),
  )

  // Round 2 — balance legs: uAssets, credits, savings shares/rate, reserve balances, SY decimals
  const balanceCalls: ProbeCall[] = []
  const balanceIndex = new Map<string, number>()
  const pushBalance = (key: string, call: ProbeCall) => {
    balanceIndex.set(key, balanceCalls.length)
    balanceCalls.push(call)
  }
  for (const symbol of UASSET_FAMILIES) {
    const addr = uAssetAddr.get(symbol)
    if (!addr) continue
    pushBalance(`uasset:${symbol}:bal`, { address: addr, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] })
    pushBalance(`uasset:${symbol}:dec`, { address: addr, abi: erc20ReadAbi, functionName: 'decimals' })
    const credit = addresses[`${CREDIT_PREFIX}${symbol}`] as Hex | undefined
    if (credit) {
      pushBalance(`credit:${symbol}:bal`, { address: credit, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] })
      pushBalance(`credit:${symbol}:dec`, { address: credit, abi: erc20ReadAbi, functionName: 'decimals' })
    }
  }
  const vaultEntries = deploymentSuffixes(addresses, VAULT_PREFIX).map((symbol) => ({
    symbol,
    address: addresses[`${VAULT_PREFIX}${symbol}`] as Hex,
  }))
  for (const vault of vaultEntries) {
    pushBalance(`vault:${vault.symbol}:shares`, { address: vault.address, abi: usrVaultAbi, functionName: 'balanceOf', args: [account] })
    pushBalance(`vault:${vault.symbol}:rate`, { address: vault.address, abi: usrVaultAbi, functionName: 'usrRate' })
    pushBalance(`vault:${vault.symbol}:symbol`, { address: vault.address, abi: erc20ReadAbi, functionName: 'symbol' })
    pushBalance(`vault:${vault.symbol}:dec`, { address: vault.address, abi: erc20ReadAbi, functionName: 'decimals' })
    pushBalance(`vault:${vault.symbol}:settled`, { address: vault.address, abi: usrVaultAbi, functionName: 'lastSettledAt' })
    const uAssetAddrOfVault = uAssetAddr.get(vault.symbol)
    if (uAssetAddrOfVault) {
      pushBalance(`vault:${vault.symbol}:assetdec`, { address: uAssetAddrOfVault, abi: erc20ReadAbi, functionName: 'decimals' })
    }
  }
  const reserveTokens = [...new Map([...reserveBySymbol.entries()].filter(([, addr]) => addr != null).map(([symbol, addr]) => [addr as Hex, symbol] as const)).entries()]
  for (const [reserveAddr] of reserveTokens) {
    pushBalance(`reserve:${reserveAddr}:symbol`, { address: reserveAddr, abi: erc20ReadAbi, functionName: 'symbol' })
    pushBalance(`reserve:${reserveAddr}:dec`, { address: reserveAddr, abi: erc20ReadAbi, functionName: 'decimals' })
    pushBalance(`reserve:${reserveAddr}:user`, { address: reserveAddr, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] })
    for (const psm of psmEntries) {
      if (reserveBySymbol.get(psm.symbol) === reserveAddr) {
        pushBalance(`reserve:${reserveAddr}:psm:${psm.symbol}`, { address: reserveAddr, abi: erc20ReadAbi, functionName: 'balanceOf', args: [psm.address] })
      }
    }
  }
  for (const [collateral, syAddr] of syByCollateral.entries()) {
    if (syAddr) {
      pushBalance(`sy:${collateral}:dec`, { address: syAddr, abi: erc20ReadAbi, functionName: 'decimals' })
    }
  }
  const balances = await batchOf(client, balanceCalls)
  const balanceAt = (key: string): unknown => slotValue(balances, balanceIndex.get(key) ?? -1)
  // viem allowFailure can resolve a failed RPC as individual failure slots. Keep the
  // successful legs, but don't turn a missing ownership read into proof of zero.
  let incomplete = false
  const uAssetBalances: Record<string, number> = {}
  const assetLegs: WalletAsset[] = []
  for (const symbol of UASSET_FAMILIES) {
    for (const kind of ['uasset', 'credit'] as const) {
      if (!balanceIndex.has(`${kind}:${symbol}:bal`)) continue
      const bal = asBigint(balanceAt(`${kind}:${symbol}:bal`))
      const dec = asNumber(balanceAt(`${kind}:${symbol}:dec`))
      if (bal == null || dec == null) {
        incomplete = true
        continue
      }
      const amount = Number(formatUnits(bal, dec))
      if (kind === 'uasset') uAssetBalances[symbol] = amount
      assetLegs.push(...assetRowsFromLegs([{ symbol, kind, amount }], usdPrices, chain))
    }
  }

  const reserveBalances: Record<string, number> = {}
  const reserveAvailableBySymbol = new Map<string, number>()
  for (const [reserveAddr] of reserveTokens) {
    const symbol = asString(balanceAt(`reserve:${reserveAddr}:symbol`))
    const dec = asNumber(balanceAt(`reserve:${reserveAddr}:dec`))
    const userRaw = asBigint(balanceAt(`reserve:${reserveAddr}:user`))
    if (symbol == null || dec == null || userRaw == null) continue
    reserveBalances[symbol] = (reserveBalances[symbol] ?? 0) + Number(formatUnits(userRaw, dec))
    for (const psm of psmEntries) {
      if (reserveBySymbol.get(psm.symbol) !== reserveAddr) continue
      const psmRaw = asBigint(balanceAt(`reserve:${reserveAddr}:psm:${psm.symbol}`))
      if (psmRaw != null) {
        reserveAvailableBySymbol.set(psm.symbol, Number(formatUnits(psmRaw, dec)))
      }
    }
  }

  const psmBySymbol: Record<string, PsmPair> = {}
  for (const psm of psmEntries) {
    const reserveAddr = reserveBySymbol.get(psm.symbol)
    if (!reserveAddr) continue
    const reserveSymbol = asString(balanceAt(`reserve:${reserveAddr}:symbol`))
    const tin = asBigint(resolvedAt(`psm:${psm.symbol}:tin`))
    const tout = asBigint(resolvedAt(`psm:${psm.symbol}:tout`))
    const stockCap = asBigint(resolvedAt(`psm:${psm.symbol}:stockCap`))
    const netMinted = asBigint(resolvedAt(`psm:${psm.symbol}:netUAssetMinted`))
    const reserveAvailable = reserveAvailableBySymbol.get(psm.symbol)
    // An unreadable reserve stock would render as "0 redeemable" — an unreadable leg drops the
    // whole pair (the Mint entry disappears) instead of fabricating a zero
    if (
      reserveSymbol == null || tin == null || tout == null || stockCap == null ||
      netMinted == null || reserveAvailable == null
    ) continue
    psmBySymbol[psm.symbol] = psmPairFromLegs({
      chainId: chain.chainId,
      reserveSymbol,
      tin,
      tout,
      stockCap,
      netUAssetMinted: netMinted,
      reserveAvailable,
    })
  }

  // Round 3 — savings asset conversion (needs the share balance from round 2)
  const vaultShares = new Map(
    vaultEntries.map((vault) => [vault.symbol, asBigint(balanceAt(`vault:${vault.symbol}:shares`))] as const),
  )
  const convertCalls: ProbeCall[] = vaultEntries
    .filter((vault) => (vaultShares.get(vault.symbol) ?? 0n) > 0n)
    .map((vault) => ({
      address: vault.address,
      abi: usrVaultAbi,
      functionName: 'convertToAssets',
      args: [vaultShares.get(vault.symbol) as bigint],
    }))
  const converted = await batchOf(client, convertCalls)
  let convertCursor = 0
  const savings: UsrSavings[] = []
  for (const vault of vaultEntries) {
    const shares = vaultShares.get(vault.symbol)
    if (shares == null) incomplete = true
    if (shares == null || shares <= 0n) continue
    const rate = asBigint(balanceAt(`vault:${vault.symbol}:rate`))
    const shareSymbol = asString(balanceAt(`vault:${vault.symbol}:symbol`))
    const shareDec = asNumber(balanceAt(`vault:${vault.symbol}:dec`))
    const settled = asBigint(balanceAt(`vault:${vault.symbol}:settled`))
    const assetDec = asNumber(balanceAt(`vault:${vault.symbol}:assetdec`))
    const assetsBase = asBigint(slotValue(converted, convertCursor))
    convertCursor += 1
    // An unreadable lastSettledAt would stamp the card 1970-01-01 — a failed leg drops the
    // row instead of fabricating an epoch date
    if (
      rate == null || shareSymbol == null || shareDec == null || assetDec == null ||
      assetsBase == null || settled == null
    ) {
      incomplete = true
      continue
    }
    savings.push(
      savingsRowFromLegs({
        chain,
        uAssetSymbol: vault.symbol,
        shareSymbol,
        usrRate: rate,
        mySharesBase: shares,
        shareDecimals: shareDec,
        myAssetsBase: assetsBase,
        assetDecimals: assetDec,
        lastSettledAtMs: Number(settled) * 1000,
        usdPrice: usdPrices[vault.symbol] ?? null,
      }),
    )
  }

  // Rounds 4+ — CDP discovery, hint-first: the subgraph's owner-scoped CdpPosition index
  // (lifetime positions — the contract emits Redeem for partial redeems while only a full
  // redeem deletes the position, so the mapping never closes rows) nominates (sp, positionId)
  // candidates and the probe verifies them on-chain — positions(id) re-read + owner filter,
  // which drops fully-redeemed (zero-owner) ids at one call slot each. Rendering never trusts
  // the graph. planCdpDiscovery routes to the full-table sweep when the endpoint is missing,
  // the query failed, or every hint missed a deployed staking contract (index/config drift).
  // The sweep walks 1..idCounter per staking contract (a full redeem DELETES the position, so
  // the table has holes: a zero owner mid-table is a redeemed id, never the table end — the
  // sweep filters owner===account instead of early-stopping). 16 ids per contract per round,
  // bounded by CDP_SWEEP_MAX_CHUNKS rounds.
  type SweepHit = { sp: (typeof spEntries)[number]; positionId: number; syStaked: bigint }
  const hits: SweepHit[] = []
  const spByAddress = new Map<string, (typeof spEntries)[number]>(
    spEntries.map((sp) => [sp.address.toLowerCase(), sp] as const),
  )
  const hints = await fetchOpenCdpPositions(subgraphEndpoint, account, { bust: String(writeNonce) })
  const plan = planCdpDiscovery(hints, spEntries.map((sp) => sp.address))
  if (plan.mode === 'sweep') {
    if (spEntries.some(({ collateral }) => {
      const count = asBigint(resolvedAt(`sp:${collateral}:idCounter`))
      return count == null || count > BigInt(CDP_SWEEP_CHUNK * CDP_SWEEP_MAX_CHUNKS)
    })) incomplete = true
    const spNextId = new Map<string, number>(spEntries.map((sp) => [sp.collateral, 1]))
    for (let round = 0; round < CDP_SWEEP_MAX_CHUNKS; round += 1) {
      const activeSps = spEntries.filter((sp) => (spNextId.get(sp.collateral) ?? 1) <= (spCounter.get(sp.collateral) ?? 0))
      if (activeSps.length === 0) break
      const sweepCalls: ProbeCall[] = []
      const sweepLayout: Array<{ sp: (typeof spEntries)[number]; ids: number[] }> = []
      for (const sp of activeSps) {
        const startId = spNextId.get(sp.collateral) ?? 1
        const ids = sweepIdWindow(spCounter.get(sp.collateral) ?? 0, startId, CDP_SWEEP_CHUNK)
        if (ids.length === 0) continue
        sweepLayout.push({ sp, ids })
        for (const id of ids) {
          sweepCalls.push({ address: sp.address, abi: stakingPositionAbi, functionName: 'positions', args: [BigInt(id)] })
        }
      }
      if (sweepCalls.length === 0) break
      const swept = await batchOf(client, sweepCalls)
      let cursor = 0
      for (const { sp, ids } of sweepLayout) {
        for (const id of ids) {
          const tuple = asPositionTuple(slotValue(swept, cursor))
          if (tuple == null) incomplete = true
          cursor += 1
          const owner = tuple?.[0] ?? null
          if (owner != null && owner !== ZERO_ADDRESS && owner.toLowerCase() === account.toLowerCase()) {
            hits.push({ sp, positionId: id, syStaked: tuple?.[1] ?? 0n })
          }
        }
        spNextId.set(sp.collateral, (ids[ids.length - 1] ?? 0) + 1)
      }
    }
  } else {
    const verifyCalls: ProbeCall[] = []
    const verifyHits: Array<{ sp: (typeof spEntries)[number]; positionId: number }> = []
    for (const { sp, positionId } of plan.layout) {
      const spEntry = spByAddress.get(sp)
      if (spEntry == null) continue
      verifyCalls.push({
        address: spEntry.address,
        abi: stakingPositionAbi,
        functionName: 'positions',
        args: [BigInt(positionId)],
      })
      verifyHits.push({ sp: spEntry, positionId })
    }
    const verified = await batchOf(client, verifyCalls)
    for (let i = 0; i < verifyHits.length; i += 1) {
      const tuple = asPositionTuple(slotValue(verified, i))
      if (tuple == null) incomplete = true
      const owner = tuple?.[0] ?? null
      if (owner != null && owner !== ZERO_ADDRESS && owner.toLowerCase() === account.toLowerCase()) {
        hits.push({ sp: verifyHits[i].sp, positionId: verifyHits[i].positionId, syStaked: tuple?.[1] ?? 0n })
      }
    }
  }

  // Final round — the matched positions' live debt (principal + settled + pending interest)
  const debtCalls: ProbeCall[] = hits.map((hit) => ({
    address: hit.sp.address,
    abi: stakingPositionAbi,
    functionName: 'positionDebt',
    args: [BigInt(hit.positionId)],
  }))
  const debts = await batchOf(client, debtCalls)
  const debtDecimalsBySymbol = new Map<string, number | null>(
    UASSET_FAMILIES.map((symbol) => {
      const dec = asNumber(balanceAt(`uasset:${symbol}:dec`))
      return [symbol, dec] as const
    }),
  )
  const cdpPositions: CdpPosition[] = hits
    .map((hit, index) => {
      const debt = asBigint(slotValue(debts, index))
      const uAssetSymbol = spUAssetSymbol.get(hit.sp.collateral)
      const debtDecimals = uAssetSymbol != null ? debtDecimalsBySymbol.get(uAssetSymbol) : undefined
      const syDecimals = asNumber(balanceAt(`sy:${hit.sp.collateral}:dec`))
      if (debt == null || uAssetSymbol == null || debtDecimals == null || syDecimals == null) return null
      return cdpRowFromLegs({
        chain,
        positionId: hit.positionId,
        spAddress: hit.sp.address,
        collateralSymbol: hit.sp.collateral,
        syStaked: hit.syStaked,
        syDecimals,
        debt,
        debtDecimals,
        uAssetSymbol,
      })
    })
    .filter((row): row is CdpPosition => row != null)
  if (cdpPositions.length !== hits.length) incomplete = true

  // Verse rounds — every registered verse on this chain (the subgraph's stage row is a hint;
  //  the struct read is the truth): one struct + the refund-relevant genesis/preorder legs, then
  //  the settled verses' vault clusters and incentivizer claimables, then the dependent
  //  claimable-assets conversion.
  const launcher = (addresses.MemeverseLauncher ?? null) as Hex | null
  const scopedVerses = verses.filter((verse) => verse.execChain === chain.chainId)
  type VerseLeg = { verse: VerseHead; view: MemeverseView; genesis: [bigint, boolean, boolean] | null; preorder: [bigint, bigint, boolean] | null }
  const verseLegs: VerseLeg[] = []
  if (launcher != null && scopedVerses.length > 0) {
    const verseCalls: ProbeCall[] = []
    const verseSlots = scopedVerses.map((verse) => {
      // Push-time index capture: the layout lives where the calls are made
      const base = verseCalls.length
      const verseId = BigInt(verse.id)
      verseCalls.push({ address: launcher, abi: launcherAbi, functionName: 'getMemeverseByVerseId', args: [verseId] })
      verseCalls.push({ address: launcher, abi: launcherAbi, functionName: 'userGenesisData', args: [verseId, account] })
      verseCalls.push({ address: launcher, abi: launcherAbi, functionName: 'userPreorderData', args: [verseId, account] })
      return { verse, base }
    })
    const verseResolved = await batchOf(client, verseCalls)
    if (verseResolved.some((slot) => slot.status === 'failure')) incomplete = true
    for (const { verse, base } of verseSlots) {
      const view = asMemeverseView(slotValue(verseResolved, base))
      const genesisTuple = asTupleOrValues(slotValue(verseResolved, base + 1))
      const preorderTuple = asTupleOrValues(slotValue(verseResolved, base + 2))
      verseLegs.push({
        verse,
        view,
        genesis: genesisTuple != null && genesisTuple.length >= 3
          ? [asBigint(genesisTuple[0]) ?? 0n, Boolean(genesisTuple[1]), Boolean(genesisTuple[2])]
          : null,
        preorder: preorderTuple != null && preorderTuple.length >= 3
          ? [asBigint(preorderTuple[0]) ?? 0n, asBigint(preorderTuple[1]) ?? 0n, Boolean(preorderTuple[2])]
          : null,
      })
    }
  }
  const settled = verseLegs.filter(
    (leg) => leg.view.stage != null && leg.view.stage >= 2 && leg.view.yieldVault != null && leg.view.yieldVault !== ZERO_ADDRESS,
  )

  // Vault cluster + incentivizer claimable per settled verse. The calls are pushed in
  // settledClusterLayout's exact order and consumed through the same layout — producer and
  // consumer share one definition (a stride drift here drops every settled verse after
  // the first; the shared layout makes that class unreachable).
  const vaultRows: VaultRow[] = []
  const incentiveVerses: VerseHead[] = []
  const vaultReady: Array<{ verse: VerseHead; readyTotal: number }> = []
  if (settled.length > 0) {
    const layout = settledClusterLayout(settled.length)
    const settledCalls: ProbeCall[] = []
    settled.forEach((leg) => {
      const vault = leg.view.yieldVault as Hex
      const incentivizer = (leg.view.incentivizer != null && leg.view.incentivizer !== ZERO_ADDRESS
        ? leg.view.incentivizer
        : // Zero-address incentivizer slot is ALWAYS pushed (the call fails per-call) so the
          // layout stays index-stable for verses without an incentivizer deployment
          ZERO_ADDRESS) as Hex
      settledCalls.push({ address: vault, abi: yieldVaultAbi, functionName: 'balanceOf', args: [account] })
      settledCalls.push({ address: vault, abi: yieldVaultAbi, functionName: 'claimableRedeemRequest', args: [account] })
      settledCalls.push({ address: vault, abi: yieldVaultAbi, functionName: 'REDEEM_DELAY' })
      settledCalls.push({ address: vault, abi: erc20ReadAbi, functionName: 'symbol' })
      settledCalls.push({ address: vault, abi: erc20ReadAbi, functionName: 'decimals' })
      for (let i = 0; i < VAULT_QUEUE_DEPTH; i += 1) {
        settledCalls.push({ address: vault, abi: yieldVaultAbi, functionName: 'redeemRequestQueues', args: [account, BigInt(i)] })
      }
      settledCalls.push({ address: incentivizer, abi: incentivizerAbi, functionName: 'getClaimableReward', args: [account] })
    })
    const settledResolved = await batchOf(client, settledCalls)
    const memecoinDecimals = 18
    settled.forEach((leg, sIndex) => {
      const slots = layout[sIndex]
      const shares = asBigint(slotValue(settledResolved, slots.shares))
      const claimableShares = asBigint(slotValue(settledResolved, slots.claimable))
      if (shares == null || claimableShares == null) incomplete = true
      const redeemDelayRaw = asBigint(slotValue(settledResolved, slots.redeemDelay))
      const shareSymbol = asString(slotValue(settledResolved, slots.symbol))
      const shareDecimals = asNumber(slotValue(settledResolved, slots.decimals))
      const redeemDelayMs = redeemDelayRaw != null ? Number(redeemDelayRaw) * 1000 : REDEEM_DELAY_FALLBACK_MS
      const queue: Array<{ lockedAssets: bigint; requestTimeMs: number } | null> = []
      for (let i = 0; i < VAULT_QUEUE_DEPTH; i += 1) {
        const tuple = asTupleOrValues(slotValue(settledResolved, slots.queue[i]))
        const lockedAssets = tuple != null ? asBigint(tuple[0]) : null
        const requestTime = tuple != null ? asBigint(tuple[1]) : null
        queue.push(lockedAssets != null && lockedAssets > 0n && requestTime != null
          ? { lockedAssets, requestTimeMs: Number(requestTime) * 1000 }
          : null)
      }
      const claimableTuple = asTupleOrValues(slotValue(settledResolved, slots.claimableReward))
      const claimTokens = Array.isArray(claimableTuple?.[0]) ? (claimableTuple[0] as unknown[]) : []
      const claimAmounts = Array.isArray(claimableTuple?.[1]) ? (claimableTuple[1] as unknown[]) : []
      if (claimAmounts.some((value) => (asBigint(value) ?? 0n) > 0n) && claimTokens.length > 0) {
        incentiveVerses.push(leg.verse)
      }
      const hasHoldings =
        (shares ?? 0n) > 0n ||
        (claimableShares ?? 0n) > 0n ||
        queue.some((entry) => entry != null)
      if (!hasHoldings || shareSymbol == null || shareDecimals == null) return
      const { waitingBase } = splitRedeemQueue(queue, redeemDelayMs, Date.now())
      vaultRows.push({
        verse: { id: leg.verse.id, symbol: leg.verse.symbol, name: leg.verse.name },
        shareSymbol,
        myShares: Number(formatUnits(shares ?? 0n, shareDecimals)),
        apr7d: null,
        waitingTotal: Number(formatUnits(waitingBase, memecoinDecimals)),
        // readyTotal lands from the dependent convert round below; a failed conversion keeps 0
        // (unknown-yet-claimable shows as waiting-free shares, never a fabricated claim)
        readyTotal: 0,
        readyUsd: null,
      })
    })
    // Dependent round: convert each claimable share balance through the vault's own preview —
    // only a SUCCESSFUL conversion arms the vault-ready to-do (an unreadable amount must not
    // advertise a withdrawable zero)
    const claimableEntries = settled
      .map((leg, sIndex) => ({
        verse: leg.verse,
        vault: leg.view.yieldVault as Hex,
        claimable: asBigint(slotValue(settledResolved, layout[sIndex].claimable)),
      }))
      .filter((entry) => entry.claimable != null && entry.claimable > 0n)
    if (claimableEntries.length > 0) {
      const convertRes = await batchOf(
        client,
        claimableEntries.map((entry) => ({
          address: entry.vault,
          abi: yieldVaultAbi,
          functionName: 'convertToAssets',
          args: [entry.claimable as bigint],
        })),
      )
      const vaultRowByVerseId = new Map(vaultRows.map((row) => [row.verse.id, row]))
      claimableEntries.forEach((entry, index) => {
        const assetsBase = asBigint(slotValue(convertRes, index))
        if (assetsBase == null || assetsBase <= 0n) return
        const readyTotal = Number(formatUnits(assetsBase, memecoinDecimals))
        const row = vaultRowByVerseId.get(entry.verse.id)
        if (row) row.readyTotal = readyTotal
        vaultReady.push({ verse: entry.verse, readyTotal })
      })
    }
  }

  // Refund holdings: Refund-stage verses where this wallet still has funds to claim back. The
  // launcher legs carry one-shot flags; the leverage-interest leg has none in any view, so its
  // claim record is read from POLend's ClaimRefund / CreditRefunded logs — an unreadable log
  // read leaves the leg out rather than arming a batch that reverts one-shot.
  const polend = (addresses.POLend ?? null) as Hex | null
  const refundMeta = (leg: VerseLeg): { raiseAsset: string; decimals: number } | null => {
    if (leg.view.uAsset == null) return null
    const raiseAsset = uAssetByAddress.get(leg.view.uAsset.toLowerCase())
    const decimals = raiseAsset != null ? asNumber(balanceAt(`uasset:${raiseAsset}:dec`)) : null
    return raiseAsset != null && decimals != null ? { raiseAsset, decimals } : null
  }
  const refundVerses = verseLegs.filter(
    (leg) => leg.view.stage === 1 && leg.genesis != null && leg.preorder != null && refundMeta(leg) != null,
  )
  let interestBase: bigint[] = []
  if (polend != null && refundVerses.length > 0) {
    const round = await batchOf(
      client,
      refundVerses.map((leg) => ({
        address: polend,
        abi: polendAbi,
        functionName: 'totalInterestPaid',
        args: [BigInt(leg.verse.id), account],
      })),
    )
    interestBase = refundVerses.map((_, index) => asBigint(slotValue(round, index)) ?? 0n)
  }
  const interestClaimed = await Promise.all(
    refundVerses.map((leg, index) =>
      (interestBase[index] ?? 0n) > 0n
        ? logDeps.readInterestRefundClaimed(chain.chainId, BigInt(leg.verse.id), account)
        : Promise.resolve(null),
    ),
  )
  const refunds = refundHoldingsFromLegs(
    refundVerses.map((leg, index) => ({
      verse: leg.verse,
      ...(refundMeta(leg) as { raiseAsset: string; decimals: number }),
      genesis: leg.genesis,
      preorder: leg.preorder,
      interest: interestBase[index] ?? 0n,
      interestClaimed: interestClaimed[index] ?? null,
    })),
    usdPrices,
  )

  // Protection-window reminders: an Unlocked verse whose 24-hour window is open while this
  // wallet's standard Genesis principal is still unclaimed (see protectionActionsFromLegs).
  const nowMs = Date.now()
  const protectionVerses = verseLegs.filter(
    (leg) =>
      launcher != null &&
      leg.view.stage === 3 &&
      leg.genesis != null &&
      leg.genesis[0] > 0n &&
      !leg.genesis[2] &&
      refundMeta(leg) != null,
  )
  const openedAt = await Promise.all(
    protectionVerses.map((leg) => logDeps.readUnlockedAt(chain.chainId, BigInt(leg.verse.id))),
  )
  const actions = protectionActionsFromLegs(
    protectionVerses.map((leg, index) => ({
      verse: leg.verse,
      ...(refundMeta(leg) as { raiseAsset: string; decimals: number }),
      genesis: leg.genesis,
      preorder: leg.preorder,
      unlockedAt: openedAt[index] ?? null,
    })),
    { nowMs },
  )
  const claimableVerseIds = [
    ...new Set([
      ...vaultReady.filter((leg) => leg.readyTotal > 0).map((leg) => leg.verse.id),
      ...incentiveVerses.map((verse) => verse.id),
    ]),
  ]
  const signals = {
    actionCount: actions.length,
    claimableVerses: claimableVerseIds.length,
    claimableVerseIds,
  }

  return {
    chainId: chain.chainId,
    chainName: chain.chainName,
    incomplete,
    assets: assetLegs,
    psmBySymbol,
    reserveBalances,
    uAssetBalances,
    savings,
    cdpPositions,
    vaultRows,
    actions,
    refunds,
    signals,
  }
}

// First consumer per run identity owns the network run; concurrent zone wrappers join the same
// promise (each wrapper mounting its own hook would otherwise fire the batch set once per
// zone). The key carries the serialized inputs AND the write nonce: a re-read triggered while a
// run is still in flight (a confirmed write, a settle-window bump, an SSR price refresh) must
// start a FRESH run, not join the stale one — joining would swallow the refresh. The map
// self-cleans on settle — same discipline as the verse probe's shared runs.
const inflightLedgers = new Map<string, Promise<PortfolioLedger>>()

/** Event-log facts the probe needs that a credential-free browser RPC cannot serve (an
 *  open-ended `eth_getLogs` is rejected or range-capped on public endpoints): both come back
 *  through server actions on the site's own RPC access. */
export type ProbeLogDeps = {
  /** Block time of the transaction that moved the verse to Unlocked (the protection window's
   *  start); null = none on record / unreadable */
  readUnlockedAt: (chainId: number, verseId: bigint) => Promise<number | null>
  /** ClaimRefund / CreditRefunded log hit for the account: true = already claimed,
   *  null = unreadable */
  readInterestRefundClaimed: (chainId: number, verseId: bigint, account: string) => Promise<boolean | null>
}

// The unlock instant never changes: memoized per page life so a re-probe (every confirmed
// write) never re-asks for it. Only landed values are kept — null retries.
const unlockedAtMemo = new Map<string, number>()
const PROBE_LOG_DEPS: ProbeLogDeps = {
  readUnlockedAt: async (chainId, verseId) => {
    const key = `${chainId}:${verseId.toString()}`
    const memo = unlockedAtMemo.get(key)
    if (memo != null) return memo
    const unlockedAt = await readVerseUnlockedAt({ chainId, verseId: verseId.toString() })
    if (unlockedAt != null) {
      if (unlockedAtMemo.size >= 256) unlockedAtMemo.delete(unlockedAtMemo.keys().next().value as string)
      unlockedAtMemo.set(key, unlockedAt)
    }
    return unlockedAt
  },
  readInterestRefundClaimed: (chainId, verseId, account) =>
    readInterestRefundClaimedOnChain({ chainId, verseId: verseId.toString(), account }),
}

function sharedLedgerProbe(
  scopeKey: string,
  reader: WalletProviderReader,
  account: Hex,
  usdPrices: UsdPriceTable,
  verses: VerseHead[],
  pricesKey: string,
  versesKey: string,
  writeNonce: number,
  subgraphEndpoint: string | null,
): Promise<PortfolioLedger> {
  const key = `${scopeKey}|${reader.client.chain?.id ?? 0}|${subgraphEndpoint ?? ''}`
  const existing = inflightLedgers.get(key)
  if (existing) return existing
  const run = probePortfolioLedger(
    reader,
    account,
    usdPrices,
    verses,
    subgraphEndpoint,
    writeNonce,
    PROBE_LOG_DEPS,
  ).finally(() => {
    if (inflightLedgers.get(key) === run) inflightLedgers.delete(key)
  })
  inflightLedgers.set(key, run)
  return run
}

type LedgerScopeSnapshot = {
  /** Missing = pending (keep the previous read); null = failed (retire it until retry). */
  readonly byChain: Readonly<Record<number, PortfolioLedger | null>>
}

const EMPTY_LEDGER_BY_CHAIN: Record<number, PortfolioLedger> = {}
const EMPTY_LEDGER_SCOPE_SNAPSHOT: LedgerScopeSnapshot = {
  byChain: EMPTY_LEDGER_BY_CHAIN,
}

type LedgerScopeEntry = {
  account: string
  snapshot: LedgerScopeSnapshot
  listeners: Set<() => void>
  /** Chains with a probe in flight — prevents a second subscriber from launching a duplicate. */
  pendingChains: Set<number>
}

// Page-level shared result cache: one entry per (account, chain set, prices, verse heads,
// writeNonce, endpoints) identity, keyed identically to the probe inputs. Every zone/tab
// wrapper subscribes to the same entry, so identical inputs share one in-flight run and one
// landed result instead of each hook mounting its own probe. Entries are dropped once the last
// subscriber of an account leaves, so a later session cannot reuse pre-teardown rows.
const ledgerScopes = new Map<string, LedgerScopeEntry>()
const MAX_LEDGER_SCOPES = 32

function ensureLedgerScope(scopeKey: string, account: string): LedgerScopeEntry {
  const existing = ledgerScopes.get(scopeKey)
  if (existing != null) return existing
  if (ledgerScopes.size >= MAX_LEDGER_SCOPES) {
    for (const [candidateKey, candidate] of ledgerScopes) {
      if (candidate.listeners.size === 0) {
        ledgerScopes.delete(candidateKey)
        break
      }
    }
  }
  const entry: LedgerScopeEntry = {
    account: account.toLowerCase(),
    snapshot: EMPTY_LEDGER_SCOPE_SNAPSHOT,
    listeners: new Set(),
    pendingChains: new Set(),
  }
  ledgerScopes.set(scopeKey, entry)
  return entry
}

function ledgerScopeSnapshotFor(scopeKey: string): LedgerScopeSnapshot {
  return ledgerScopes.get(scopeKey)?.snapshot ?? EMPTY_LEDGER_SCOPE_SNAPSHOT
}

function getServerLedgerScopeSnapshot(): LedgerScopeSnapshot {
  return EMPTY_LEDGER_SCOPE_SNAPSHOT
}

function subscribeLedgerScope(
  scopeKey: string,
  account: string,
  listener: () => void,
): () => void {
  const entry = ensureLedgerScope(scopeKey, account)
  entry.listeners.add(listener)
  return () => {
    const current = ledgerScopes.get(scopeKey)
    if (current !== entry) return
    entry.listeners.delete(listener)
    // Last subscriber for this scope left (route change / wallet disconnect / input move):
    // drop the cached entry so a later mount cannot reuse pre-teardown rows. An in-flight probe
    // stays in sharedLedgerProbe's map, so a same-tick remount (Strict Mode) joins that run.
    if (entry.listeners.size === 0) ledgerScopes.delete(scopeKey)
  }
}

function invalidateLedgerScopesForAccount(account: string): void {
  const normalized = account.toLowerCase()
  for (const [key, entry] of ledgerScopes) {
    if (entry.account === normalized) ledgerScopes.delete(key)
  }
  const prefix = `${normalized}|`
  for (const key of inflightLedgers.keys()) {
    if (key.startsWith(prefix)) inflightLedgers.delete(key)
  }
}

function startLedgerScope(
  scopeKey: string,
  account: Hex,
  usdPrices: UsdPriceTable,
  verseHeads: VerseHead[],
  pricesKey: string,
  versesKey: string,
  writeNonce: number,
  graphEndpoints: Record<number, string | null>,
): void {
  const entry = ensureLedgerScope(scopeKey, account)
  for (const chainId of browserReadChainIds()) {
    // Landed chains stay cached for the scope; pending ones are already in flight. A chain that
    // failed transiently has neither, so a later subscriber / startLedgerScope retries it
    // without re-probing the chains that succeeded.
    if (entry.snapshot.byChain[chainId] != null || entry.pendingChains.has(chainId)) continue
    const settle = (ledger: PortfolioLedger | null) => {
      entry.pendingChains.delete(chainId)
      if (ledgerScopes.get(scopeKey) !== entry || entry.snapshot.byChain[chainId] === ledger) return
      entry.snapshot = { byChain: { ...entry.snapshot.byChain, [chainId]: ledger } }
      for (const listener of [...entry.listeners]) listener()
    }
    const reader = browserReaderFor(chainId)
    if (reader == null) {
      settle(null)
      continue
    }
    entry.pendingChains.add(chainId)
    void sharedLedgerProbe(
      scopeKey,
      reader,
      account,
      usdPrices,
      verseHeads,
      pricesKey,
      versesKey,
      writeNonce,
      graphEndpoints[chainId] ?? null,
    ).then(settle, (error) => {
      if (ledgerScopes.get(scopeKey) !== entry) return
      settle(null)
      console.error('[portfolio-ledger] probe run failed', { chainId, error })
    })
  }
}

function visibleLedgers(
  previous: Readonly<Record<number, PortfolioLedger>>,
  snapshot: LedgerScopeSnapshot,
  chainIds: readonly number[],
): Record<number, PortfolioLedger> {
  const next: Record<number, PortfolioLedger> = {}
  for (const chainId of chainIds) {
    const result = snapshot.byChain[chainId]
    const ledger = result === undefined ? previous[chainId] : result
    if (ledger != null) next[chainId] = ledger
  }
  return next
}

/** Test seam: the module-level shared ledger cache would leak across test cases otherwise. */
export function resetLedgerCacheForTests(): void {
  ledgerScopes.clear()
  inflightLedgers.clear()
  unlockedAtMemo.clear()
}

/** All-chain face of the portfolio's personal zones: every landed chain's ledger merged, each
 *  row tagged with the chain it lives on. */
export type AllChainLedger = {
  /** Landed per-chain ledgers by chain id — a chain whose probe has not landed (or failed) is
   *  absent; per-chain error isolation keeps one dead RPC from blanking the whole page */
  byChain: Readonly<Record<number, PortfolioLedger>>
  /** Protection-window reminders from every landed chain (`chainId` on each row), soonest
   *  deadline first */
  actions: PortfolioAction[]
  /** Refund holdings from every landed chain (`chainId` on each row) */
  refunds: RefundHolding[]
  /** KPI strip counts: to-do rows across chains (protection reminders + refund holdings —
   *  the zone's own row count) + distinct verses with a live claimable */
  signals: { actionCount: number; claimableVerses: number }
  savings: UsrSavings[]
  cdpPositions: CdpPosition[]
  /** Yield-vault rows from every landed chain (`chainId` on each row — the same verse's vault
   *  is a different contract per chain) */
  vaultRows: VaultRow[]
  /** Wallet uAsset balances per chain: dialog balance legs are chain-local, so a row on
   *  another chain must read its own chain's balance, never the page chain's */
  uAssetBalancesByChain: Readonly<Record<number, Record<string, number>>>
  /** Σ savings assets × usd price over the landed chains (unpriced legs stay out) */
  savingsUsd: number
  /** At least one chain's ledger has landed */
  landed: boolean
}

/** Merge per-chain ledgers into the all-chain face. Pure — the suites pin it without a probe.
 *  Chains sort ascending so row order is stable regardless of probe landing order; savings and
 *  CDP rows already carry their chain (and chain-unique ids), to-do and vault rows get tagged
 *  here. */
export function mergeChainLedgers(
  ledgers: ReadonlyArray<PortfolioLedger>,
): Omit<AllChainLedger, 'byChain'> {
  const ordered = ledgers.toSorted((a, b) => a.chainId - b.chainId)
  const actions: PortfolioAction[] = []
  const refunds: RefundHolding[] = []
  const savings: UsrSavings[] = []
  const cdpPositions: CdpPosition[] = []
  const vaultRows: VaultRow[] = []
  const uAssetBalancesByChain: Record<number, Record<string, number>> = {}
  const claimableVerseIds = new Set<string>()
  let savingsUsd = 0
  for (const ledger of ordered) {
    for (const action of ledger.actions) actions.push({ ...action, chainId: ledger.chainId })
    for (const holding of ledger.refunds) refunds.push({ ...holding, chainId: ledger.chainId })
    for (const row of ledger.savings) {
      savings.push(row)
      if (row.usdPrice != null) savingsUsd += row.myAssets * row.usdPrice
    }
    cdpPositions.push(...ledger.cdpPositions)
    for (const row of ledger.vaultRows) vaultRows.push({ ...row, chainId: ledger.chainId })
    uAssetBalancesByChain[ledger.chainId] = ledger.uAssetBalances
    for (const id of ledger.signals.claimableVerseIds) claimableVerseIds.add(id)
  }
  return {
    actions: actions.toSorted((a, b) => (a.remainingMs ?? 0) - (b.remainingMs ?? 0)),
    refunds,
    signals: {
      actionCount: actions.length + refunds.length,
      claimableVerses: claimableVerseIds.size,
    },
    savings,
    cdpPositions,
    vaultRows,
    uAssetBalancesByChain,
    savingsUsd,
    landed: ordered.length > 0,
  }
}

/** Rows a confirmed (one-shot) claim has already retired. Applied after every chain merge, so
 *  a stale probe result cannot bring the claimed legs back; the probe later converges on the
 *  same state. A row with a remaining kind stays visible with its amount re-summed. Pure —
 *  pinned by the suite. */
export function withoutRetiredRefunds(
  refunds: readonly RefundHolding[],
  account: string | null,
  retiredClaims: RefundClaimRetirements,
): RefundHolding[] {
  if (account == null || retiredClaims.size === 0) return [...refunds]
  const visible: RefundHolding[] = []
  for (const row of refunds) {
    if (row.chainId == null) {
      visible.push(row)
      continue
    }
    const claimed = claimedRefundKinds(account, row.chainId, row.verse.id, retiredClaims)
    if (claimed == null) {
      visible.push(row)
      continue
    }
    const legs = refundLegsRemaining(row.legs, claimed)
    if (legs.length === 0) continue
    visible.push({
      ...row,
      legs,
      amount: legs.reduce((sum, leg) => sum + leg.amount, 0),
    })
  }
  return visible
}

/** Remove fully retired refund rows from the to-do count; a row that still has a leg counts
 *  (the amount may have shrunk, but it is still a to-do). Pure — pinned by the suite. */
export function adjustActionCount<T extends { actionCount: number; claimableVerses: number }>(
  signals: T,
  totalRefunds: number,
  visibleRefunds: number,
): T {
  const hidden = totalRefunds - visibleRefunds
  return hidden === 0
    ? signals
    : { ...signals, actionCount: Math.max(0, signals.actionCount - hidden) }
}

/** All-chain portfolio ledger for the connected wallet. Every landed chain is probed in
 *  parallel through its browser read client and the results merge into one face, so the page's
 *  data never depends on the chain selector (the selector still governs chain-bound asset
 *  actions — Mint acts on the current chain — and the wallet-side of Bridge). A confirmed
 *  write anywhere on the page (Mint/Bridge/CDP/USR dialogs ride the tx-center chokepoint)
 *  re-reads every chain; a chain that fails simply contributes no rows until it lands.
 *  graphEndpoints = SSR-resolved subgraph URLs per chain (client builds never carry endpoints —
 *  chains.ts); the CDP discovery leg degrades to the full-table sweep for chains whose entry is
 *  null. Also the zone-presence publisher for the page-level all-zones-empty gate. */
export function useAllChainLedger(
  usdPrices: UsdPriceTable,
  verseHeads: VerseHead[],
  graphEndpoints: Record<number, string | null>,
): AllChainLedger {
  const center = useAccountCenter()
  const writeNonce = useVerseWriteNonce()
  const retiredClaims = useRetiredRefundClaims()

  const active = center.source === 'real' && center.connected && center.address != null
  const account = center.address
  const accountKey = active && account != null ? account.toLowerCase() : null

  // The price table and verse heads arrive as fresh objects per SSR render; their serialized
  // identity (not the references) decides whether a landed probe is stale. Memoize by object
  // reference so the 9 zone/deck consumers in one render wave serialize verseHeads once.
  const pricesKey = cachedJsonKey(usdPrices)
  const versesKey = cachedJsonKey(verseHeads)
  const endpointsKey = cachedJsonKey(graphEndpoints)
  const chainIds = browserReadChainIds()
  const chainKey = chainIds.join(',')
  const presence = useLivePresence()
  const attempt = useLiveProbeAttempt()
  const scopeKey =
    accountKey == null
      ? null
      : `${accountKey}|${chainKey}|${pricesKey}|${versesKey}|${writeNonce}|${endpointsKey}|${attempt}`
  const pricesRef = useRef(usdPrices)
  const versesRef = useRef(verseHeads)
  const endpointsRef = useRef(graphEndpoints)
  useEffect(() => {
    pricesRef.current = usdPrices
  }, [usdPrices])
  useEffect(() => {
    versesRef.current = verseHeads
  }, [verseHeads])
  useEffect(() => {
    endpointsRef.current = graphEndpoints
  }, [graphEndpoints])

  // Every zone/tab wrapper subscribes to the same page-level scope entry. Identical inputs share
  // one probe run and one landed result — staggered mounts reuse the cached snapshot instead of
  // firing another batch set per zone.
  const subscribe = useCallback(
    (listener: () => void) =>
      scopeKey == null || accountKey == null
        ? () => undefined
        : subscribeLedgerScope(scopeKey, accountKey, listener),
    [scopeKey, accountKey],
  )
  const getSnapshot = useCallback(
    () => (scopeKey == null ? EMPTY_LEDGER_SCOPE_SNAPSHOT : ledgerScopeSnapshotFor(scopeKey)),
    [scopeKey],
  )
  const scopeSnapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerLedgerScopeSnapshot,
  )

  // Carry same-wallet rows only while their replacements are pending. Apply the snapshot in
  // render so neither a wallet switch nor a failed chain can commit stale rows or presence.
  const [visible, setVisible] = useState(() => ({
    accountKey,
    chainKey,
    scopeSnapshot,
    byChain: visibleLedgers(EMPTY_LEDGER_BY_CHAIN, scopeSnapshot, chainIds),
  }))
  let ledgers = visible.byChain
  if (
    visible.accountKey !== accountKey ||
    visible.chainKey !== chainKey ||
    visible.scopeSnapshot !== scopeSnapshot
  ) {
    ledgers = visibleLedgers(
      visible.accountKey === accountKey ? visible.byChain : EMPTY_LEDGER_BY_CHAIN,
      scopeSnapshot,
      chainIds,
    )
    setVisible({ accountKey, chainKey, scopeSnapshot, byChain: ledgers })
  }

  // Drop any cached scopes belonging to the previous account as soon as the identity moves; a
  // later switch back starts a fresh probe instead of reviving pre-switch rows.
  const previousAccountRef = useRef<string | null>(accountKey)
  useEffect(() => {
    const previous = previousAccountRef.current
    if (previous === accountKey) return
    previousAccountRef.current = accountKey
    if (previous != null) invalidateLedgerScopesForAccount(previous)
  }, [accountKey])

  // Latest-wins lives in the scope entry identity: a rapid account switch or input change moves
  // to a new scope, so an older run's continuation can only update its own (now unsubscribed)
  // entry and never lands over the newer scope.
  useEffect(() => {
    if (!active || account == null || accountKey == null || scopeKey == null) return
    startLedgerScope(
      scopeKey,
      account as Hex,
      pricesRef.current,
      versesRef.current,
      pricesKey,
      versesKey,
      writeNonce,
      endpointsRef.current,
    )
  }, [active, account, accountKey, scopeKey, pricesKey, versesKey, writeNonce, endpointsKey])

  const merged = useMemo(() => mergeChainLedgers(Object.values(ledgers)), [ledgers])
  // A confirmed claim retires its row locally; the probe's stale first read must not bring it
  // back. The action count subtracts exactly the rows this filter hides (a settled probe
  // removes them from `merged.refunds` too, so the adjustment never double-counts).
  const refunds = useMemo(
    () => withoutRetiredRefunds(merged.refunds, account, retiredClaims),
    [merged.refunds, account, retiredClaims],
  )
  const signals = useMemo(
    () => adjustActionCount(merged.signals, merged.refunds.length, refunds.length),
    [merged.signals, merged.refunds.length, refunds.length],
  )

  // One positive chain is sufficient. A pending, failed or incomplete chain cannot
  // certify emptiness even when the other chains have all settled at zero.
  const pending = chainIds.some((id) => scopeSnapshot.byChain[id] === undefined)
  const failed = chainIds.length === 0 || chainIds.some((id) =>
    scopeSnapshot.byChain[id] === null || scopeSnapshot.byChain[id]?.incomplete,
  )
  // Wallet rows are published by the merged assets face, not independently by the
  // second read of each remote token: the gate must match the hero and actual rows.
  const present = Object.values(ledgers).some((ledger) =>
    ledgerZonesPresent(ledger, { account, claims: retiredClaims }, false),
  )
  const state = present ? 'present' : pending ? 'pending' : failed ? 'error' : 'empty'
  useLayoutEffect(() => {
    presence.publishLiveLedgerZones(state)
  }, [presence, state, attempt])

  return { ...merged, refunds, signals, byChain: ledgers }
}

const ledgerJsonKeyCache = new WeakMap<object, string>()
function cachedJsonKey(value: object): string {
  const hit = ledgerJsonKeyCache.get(value)
  if (hit !== undefined) return hit
  const key = JSON.stringify(value)
  ledgerJsonKeyCache.set(value, key)
  return key
}

const PortfolioLedgerContext = createContext<AllChainLedger | null>(null)

/** Lifts the single all-chain ledger probe above all portfolio zones/deck so one probe, one
 *  merge and one presence publish serve every zone instead of 9 duplicate hook runs. */
export function PortfolioLedgerProvider({
  usdPrices,
  verseHeads,
  graphEndpoints,
  children,
}: {
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: Record<number, string | null>
  children: ReactNode
}): ReactNode {
  const all = useAllChainLedger(usdPrices, verseHeads, graphEndpoints)
  return createElement(PortfolioLedgerContext.Provider, { value: all }, children)
}

export function usePortfolioLedgerContext(): AllChainLedger | null {
  return useContext(PortfolioLedgerContext)
}
