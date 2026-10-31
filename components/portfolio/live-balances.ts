'use client'

// Portfolio personal ledger (onchain builds): the asset rows (uAsset + GenesisCredit), the USR
// savings cards, the CDP staked-position rows and the net-worth hero's wallet/savings legs read
// through the wallet provider on the wallet's CURRENT chain — the same seam as the
// participations scan (personal values never ride the server path; the SSR getters stay
// accountless). Cross-chain totals are therefore current-chain scoped: the wallet provider
// serves exactly one chain, and the row's chain badge reflects that chain until the wallet
// switches. Fixture builds never probe — the hook returns null and the SSR samples keep
// rendering.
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
import { useEffect, useRef, useState } from 'react'
import { formatUnits, type Abi, type Hex } from 'viem'

import type {
  CdpPosition,
  PsmPair,
  PortfolioAction,
  UsrSavings,
  VaultRow,
  WalletAsset,
} from '@/lib/data/fixture-repository'
import { ONCHAIN_BUILD } from '@/lib/data/source-flag'
import {
  erc20ReadAbi,
  incentivizerAbi,
  launcherAbi,
  psmAbi,
  stakingPositionAbi,
  usrVaultAbi,
  yieldVaultAbi,
} from '@/lib/web3/abis'
import { useActiveEip1193Provider } from '@/lib/web3/active-provider'

import { useAccountCenter } from '../global/use-account-center'
import { useVerseWriteNonce } from '../global/verse-write-signal'
import { publishLiveLedgerZones } from '../global/live-presence'
import { fetchOpenCdpPositions } from './cdp-position-hints'
import { useWalletProviderReader, type WalletProviderReader } from '../global/wallet-provider-reader'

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

/** Server-side verse head (subgraph row, chain-invariant scan fields + execution chain) */
export type VerseHead = {
  id: string
  symbol: string
  name: string
  execChain: number
}

export type PortfolioLedger = {
  chainId: number
  chainName: string
  /** uAsset + credit rows, zero balances excluded (no zero-value placeholders) */
  assets: WalletAsset[]
  /** PSM pair per uAsset symbol (Convert entry); families without a readable pair are absent */
  psmBySymbol: Record<string, PsmPair>
  /** Wallet's reserve-token balances by symbol (Convert dialog Redeem-side Max) */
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
  /** To-do rows derived from the same probe (vault-ready card legs, incentive claim rows,
   *  refund rows on Refund-stage verses); protection windows stay unwired (see contract §42) */
  actions: PortfolioAction[]
  /** KPI strip counts: to-do rows + verses with a live claimable (matured redeem/claim) */
  signals: { actionCount: number; claimableVerses: number }
}

/** Page-level presence predicate for the all-zones-empty gate (live-presence.ts): mirrors the
 *  SSR hasZoneData face — five zone row arrays; zero rows are already filtered at the row
 *  builders, so a non-empty array is a real holding, not a placeholder. */
export function ledgerZonesPresent(ledger: PortfolioLedger): boolean {
  return (
    ledger.assets.length > 0 ||
    ledger.savings.length > 0 ||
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

/** To-do rows from the probe's settled-verse legs: one vault-ready card per verse with a
 *  matured redeem (amountUsd has no memecoin price source → the card's hero degrades), one
 *  incentive row per verse with a non-empty claimable set (multi-token rewards sum to no
 *  single number → amount stays null), one refund row per Refund-stage verse with unrefunded
 *  genesis/preorder legs. */
export function deriveLiveActions(input: {
  vaultReady: ReadonlyArray<{ verse: VerseHead; readyTotal: number }>
  incentive: ReadonlyArray<{ verse: VerseHead }>
  refund: ReadonlyArray<{ verse: VerseHead; raiseAsset: string | null; amount: number; usdPrice: number | null }>
}): PortfolioAction[] {
  const actions: PortfolioAction[] = []
  for (const leg of input.vaultReady) {
    if (leg.readyTotal <= 0) continue
    actions.push({
      kind: 'vault-ready',
      verse: { id: leg.verse.id, symbol: leg.verse.symbol, name: leg.verse.name, raiseAsset: null },
      focusVerseId: leg.verse.id,
      count: null,
      deadline: null,
      remainingMs: null,
      amount: leg.readyTotal,
      amountUsd: null,
      bridgeMessageId: null,
    })
  }
  for (const leg of input.incentive) {
    actions.push({
      kind: 'incentive',
      verse: { id: leg.verse.id, symbol: leg.verse.symbol, name: leg.verse.name, raiseAsset: null },
      focusVerseId: leg.verse.id,
      count: null,
      deadline: null,
      remainingMs: null,
      amount: null,
      amountUsd: null,
      bridgeMessageId: null,
    })
  }
  for (const leg of input.refund) {
    actions.push({
      kind: 'refund',
      verse: { id: leg.verse.id, symbol: leg.verse.symbol, name: leg.verse.name, raiseAsset: leg.raiseAsset },
      focusVerseId: leg.verse.id,
      count: null,
      deadline: null,
      remainingMs: null,
      amount: leg.amount,
      amountUsd: leg.usdPrice != null ? leg.amount * leg.usdPrice : null,
      bridgeMessageId: null,
    })
  }
  return actions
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

  const uAssetBalances: Record<string, number> = {}
  const assetLegs: WalletAsset[] = []
  for (const symbol of UASSET_FAMILIES) {
    const addr = uAssetAddr.get(symbol)
    if (!addr) continue
    const bal = asBigint(balanceAt(`uasset:${symbol}:bal`))
    const dec = asNumber(balanceAt(`uasset:${symbol}:dec`))
    if (bal == null || dec == null) continue
    const amount = Number(formatUnits(bal, dec))
    uAssetBalances[symbol] = amount
    assetLegs.push(
      ...assetRowsFromLegs([{ symbol, kind: 'uasset', amount }], usdPrices, chain),
    )
    const creditBal = asBigint(balanceAt(`credit:${symbol}:bal`))
    const creditDec = asNumber(balanceAt(`credit:${symbol}:dec`))
    if (creditBal != null && creditDec != null) {
      const creditAmount = Number(formatUnits(creditBal, creditDec))
      assetLegs.push(
        ...assetRowsFromLegs([{ symbol, kind: 'credit', amount: creditAmount }], usdPrices, chain),
      )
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
    // whole pair (the Convert entry disappears) instead of fabricating a zero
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
    ) continue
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
  // consumer share one definition (a stride drift here once dropped every settled verse after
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
      claimableEntries.forEach((entry, index) => {
        const assetsBase = asBigint(slotValue(convertRes, index))
        if (assetsBase == null || assetsBase <= 0n) return
        const readyTotal = Number(formatUnits(assetsBase, memecoinDecimals))
        const row = vaultRows.find((candidate) => candidate.verse.id === entry.verse.id)
        if (row) row.readyTotal = readyTotal
        vaultReady.push({ verse: entry.verse, readyTotal })
      })
    }
  }

  // Refund legs: Refund-stage verses with unrefunded genesis/preorder funds (one-shot flags on
  //  the launcher ledgers)
  const refundLegs: Array<{ verse: VerseHead; raiseAsset: string | null; amount: number; usdPrice: number | null }> = []
  for (const leg of verseLegs) {
    if (leg.view.stage !== 1 || leg.genesis == null || leg.preorder == null) continue
    if (leg.genesis[1] && leg.preorder[2]) continue
    const uAssetSymbol = leg.view.uAsset != null ? (uAssetByAddress.get(leg.view.uAsset.toLowerCase()) ?? null) : null
    const uAssetDec = uAssetSymbol != null ? asNumber(balanceAt(`uasset:${uAssetSymbol}:dec`)) : null
    if (uAssetSymbol == null || uAssetDec == null) continue
    const totalBase = (leg.genesis[1] ? 0n : leg.genesis[0]) + (leg.preorder[2] ? 0n : leg.preorder[0])
    if (totalBase <= 0n) continue
    refundLegs.push({
      verse: leg.verse,
      raiseAsset: uAssetSymbol,
      amount: Number(formatUnits(totalBase, uAssetDec)),
      usdPrice: usdPrices[uAssetSymbol] ?? null,
    })
  }
  const actions = deriveLiveActions({
    vaultReady,
    incentive: incentiveVerses.map((verse) => ({ verse })),
    refund: refundLegs,
  })
  const signals = {
    actionCount: actions.length,
    claimableVerses: new Set([
      ...vaultReady.filter((leg) => leg.readyTotal > 0).map((leg) => leg.verse.id),
      ...incentiveVerses.map((verse) => verse.id),
    ]).size,
  }

  return {
    chainId: chain.chainId,
    chainName: chain.chainName,
    assets: assetLegs,
    psmBySymbol,
    reserveBalances,
    uAssetBalances,
    savings,
    cdpPositions,
    vaultRows,
    actions,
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

function sharedLedgerProbe(
  reader: WalletProviderReader,
  account: Hex,
  usdPrices: UsdPriceTable,
  verses: VerseHead[],
  pricesKey: string,
  versesKey: string,
  writeNonce: number,
  subgraphEndpoint: string | null,
): Promise<PortfolioLedger> {
  const key = `${reader.client.chain?.id ?? 0}:${account.toLowerCase()}:${pricesKey}:${versesKey}:${writeNonce}:${subgraphEndpoint ?? ''}`
  const existing = inflightLedgers.get(key)
  if (existing) return existing
  const run = probePortfolioLedger(reader, account, usdPrices, verses, subgraphEndpoint, writeNonce).finally(() => {
    if (inflightLedgers.get(key) === run) inflightLedgers.delete(key)
  })
  inflightLedgers.set(key, run)
  return run
}

/** Live portfolio ledger for the connected wallet on its current chain. Null = fixture build,
 *  wallet not connected, or the probe not landed yet (zones keep their SSR faces). One probe
 *  instance serves every zone wrapper through the shared-run dedup; a confirmed write anywhere
 *  on the page (Convert/Bridge/CDP/USR dialogs ride the tx-center chokepoint) re-reads the
 *  batch, including its settle-window bumps. graphEndpoints = SSR-resolved subgraph URLs per
 *  chain (client builds never carry endpoints — chains.ts); the CDP discovery leg degrades to
 *  the full-table sweep for chains whose entry is null. */
export function usePortfolioLedger(
  usdPrices: UsdPriceTable,
  verseHeads: VerseHead[],
  graphEndpoints: Record<number, string | null>,
): PortfolioLedger | null {
  const center = useAccountCenter()
  const active =
    ONCHAIN_BUILD &&
    center.source === 'real' &&
    center.connected &&
    center.chainSupported &&
    center.address != null &&
    center.chainId != null
  const providerReader = useWalletProviderReader(active ? (center.chainId as number) : null)
  const [ledger, setLedger] = useState<PortfolioLedger | null>(null)
  const writeNonce = useVerseWriteNonce()
  const activeWalletProvider = useActiveEip1193Provider()

  // The price table and verse heads arrive as fresh objects per SSR render; their serialized
  // identity (not the references) decides whether a landed probe is stale
  const pricesKey = JSON.stringify(usdPrices)
  const versesKey = JSON.stringify(verseHeads)
  const endpointsKey = JSON.stringify(graphEndpoints)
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

  // Identity/scope move = sanctioned reset (the landed values describe the previous scope)
  const account = center.address
  const chainId = center.chainId
  useEffect(() => {
    setLedger(null)
  }, [account, chainId])

  // Latest-wins: a rapid chain/account switch must not overwrite the newer scope's read
  const seq = useRef(0)
  useEffect(() => {
    if (!active || providerReader == null || account == null) return
    const run = ++seq.current
    const subgraphEndpoint = endpointsRef.current[chainId as number] ?? null
    void (async () => {
      try {
        const next = await sharedLedgerProbe(
          providerReader,
          account as Hex,
          pricesRef.current,
          versesRef.current,
          pricesKey,
          versesKey,
          writeNonce,
          subgraphEndpoint,
        )
        if (run !== seq.current) return
        setLedger(next)
      } catch (error) {
        if (run !== seq.current) return
        // The pin renders as the disconnected face (zones hidden/SSR); without the logged
        // error a dead probe is undebuggable after the fact — same discipline as the verse probe
        console.error('[portfolio-ledger] probe run failed', error)
      }
    })()
  }, [active, providerReader, account, pricesKey, versesKey, writeNonce, activeWalletProvider, endpointsKey, chainId])

  // Zone presence for the page-level all-zones-empty gate: the landed rows decide "not empty"
  // exactly like the SSR hasZoneData face. A scope reset or a failed run holds null → publishes
  // false; the state also resets on disconnect (account → null), so a stale "present" never
  // survives a wallet switch. Fixture builds never publish.
  useEffect(() => {
    if (!ONCHAIN_BUILD) return
    publishLiveLedgerZones(ledger != null && ledgerZonesPresent(ledger))
  }, [ledger])

  return active ? ledger : null
}
