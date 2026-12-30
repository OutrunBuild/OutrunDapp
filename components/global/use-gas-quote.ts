'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPublicClient, custom, formatUnits, parseGwei, type Chain, type Hex } from 'viem'

import type { Locale } from '@/lib/data/site-data'
import { getClientChainConfig } from '@/lib/web3/chains'
import { parseDelegationAddress } from '@/lib/web3/account'
import { useActiveEip1193Provider, type Eip1193ProviderLike } from '@/lib/web3/active-provider'
import { resolveType4GasLimit } from '@/lib/web3/viem-type4-adapter'
import { classifyWriteError, type WriteErrorKind } from '@/lib/web3/write-errors'
import type { SignedAuthorization } from '@/lib/web3/type4-pipeline'
import { readNativeUsdPrice } from '@/lib/web3/native-price'

import { getCopy } from './copy'
import { useWalletList } from './use-privy-wallet'

/** Fee-market refresh cadence while a review window is open (ms). */
export const GAS_REFRESH_MS = 20_000

/** Base-fee headroom per tier (EIP-1559: +12.5%/block, so 1.1/1.25/1.6 covers 1/2/4
 *  consecutive full blocks). */
const BASE_HEADROOM = [110n, 125n, 160n] as const

/**
 * Direct-write margin for an EOA that already carries an EIP-7702 delegation. Wallet
 * nodes quote eth_estimateGas for such accounts on a systematically lower basis than
 * the send really executes — measured across two live Sepolia requestRedeem sends:
 * quotes sat at 546,493 / 551,501 (×1.2 → 655,791 / 661,801) while execution cost
 * ~649k both times. The gap ≈ first-mutation cold start the quote misses (fresh
 * redeem queue + vote/asset checkpoint writes; fork replay puts the one-time delta at
 * 97,920). 1.2× cannot absorb a ~98k shortfall plus the proxy delegatecall 63/64
 * shave: the first send OOG'd ~3k short of the ~658.6k minimum, the second only
 * cleared it because the quote drifted 5k higher. The flat pad prices the shortfall
 * with wide headroom. Trigger on the delegation standing, not per-call heuristics:
 * the deviation tracks delegated accounts (wallet-side estimate handling), and
 * undelegated direct writes have no such history. The delegation code itself does NOT
 * run on a direct write (it only executes when the account is the call target), so
 * this is quote-basis deviation, not execution cost.
 */
const DIRECT_DELEGATED_GAS_MARGIN = 200_000n
export type GasTier = { key: 'slow' | 'market' | 'fast'; maxFee: bigint; tip: bigint; fee: bigint }

/** The measured fee for one prepared write: the limit, the three tiers and their inputs. */
export type GasFees = {
  limit: bigint
  tiers: GasTier[]
  nextBase: bigint
  priority: bigint
  usd: number | null
}

/** Inputs of a measurement: everything that decides the calldata and the payer. */
export type GasPrewarmInput = {
  provider: Eip1193ProviderLike
  chainId: number
  eoa: Hex
  kernel: Hex | null
  data: Hex | null
  direct?: { to: Hex; data: Hex; value?: bigint } | null
  /** Embedded-wallet 7702 preview signer (see `useGasQuote`). */
  previewAuthorization?: (
    kernel: Hex,
    chainId: number,
  ) => Promise<{ authorization: SignedAuthorization; nonce: number } | null>
}

/**
 * One gas measurement for a prepared write. The node sees the exact transaction the send
 * will sign: a direct write prices the real call target (plus the standing-delegation
 * margin), a session batch prices the self-call with the 7702 preview attached when the
 * account is not delegated yet.
 */
async function measureGasLimit(input: {
  provider: Eip1193ProviderLike
  chain: Chain
  eoa: Hex
  kernel: Hex | null
  data: Hex | null
  direct?: { to: Hex; data: Hex; value?: bigint } | null
  readPreview?: () => Promise<{ authorization: SignedAuthorization; nonce: number } | null>
}): Promise<bigint> {
  const reader = createPublicClient({
    chain: input.chain,
    transport: custom({ request: input.provider.request }),
  })
  const callData = (input.direct?.data ?? input.data) ?? null
  if (!callData) throw new Error('outrun: gas quote needs calldata')
  if (input.direct) {
    // Plain EOA send: the node sees the exact call the wallet will sign. A 1.2× buffer
    // matches the session path's headroom; no intrinsic floor is applied because there is
    // no authorization to fund.
    // Run eth_estimateGas and eth_getCode in parallel; keep eth_estimateGas errors primary
    // and capture eth_getCode rejections so they cannot mask an estimate failure or leak.
    const estimatePromise = reader.estimateGas({
      account: input.eoa,
      to: input.direct.to,
      data: input.direct.data,
      value: input.direct.value ?? 0n,
    })
    const codePromise = (async () => {
      try {
        const code = (await input.provider.request({
          method: 'eth_getCode',
          params: [input.eoa, 'latest'],
        })) as string
        return { ok: true as const, code }
      } catch (error: unknown) {
        return { ok: false as const, error }
      }
    })()
    const estimate = await estimatePromise
    const codeResult = await codePromise
    if (!codeResult.ok) throw codeResult.error
    const padded = (estimate * 120n) / 100n
    // A delegated account executes the write through the Kernel's code (see
    // DIRECT_DELEGATED_GAS_MARGIN): detect the standing from the chain, not from wallet
    // state, and price what the send will actually run.
    if (parseDelegationAddress(codeResult.code) !== null) {
      return padded + DIRECT_DELEGATED_GAS_MARGIN
    }
    return padded
  }
  if (!input.kernel) throw new Error('outrun: session gas quote needs a kernel')
  const preview = input.readPreview ? await input.readPreview() : null
  return resolveType4GasLimit({
    provider: input.provider,
    chain: input.chain,
    eoa: input.eoa,
    to: input.eoa,
    data: callData,
    ...(preview
      ? {
          authorizationList: [preview.authorization],
          authorizationCount: 1,
          nonce: preview.nonce,
        }
      : {}),
  })
}

/** Gas prewarm window: the fee for the write the user is typing is reusable this long. */
export const GAS_PREWARM_TTL_MS = 10_000
const MAX_GAS_PREWARMS = 8

const gasPrewarms = new Map<string, { at: number; fees: GasFees }>()
const gasPrewarmFlights = new Map<string, Promise<void>>()
/** Accounts whose prewarm is running: a second one would repeat the silent preview signature. */
const delegationChecking = new Set<string>()
let gasPrewarmGeneration = 0

/** Identity of a prepared write for the prewarm cache: chain, payer and the exact calldata. */
export function gasPrewarmKey(
  input: Pick<GasPrewarmInput, 'chainId' | 'eoa' | 'kernel' | 'data' | 'direct'>,
): string {
  const call = input.direct
    ? `d:${input.direct.to.toLowerCase()}:${input.direct.data}:${input.direct.value ?? 0n}`
    : `s:${(input.kernel ?? '').toLowerCase()}:${input.data ?? ''}`
  return `${input.chainId}:${input.eoa.toLowerCase()}:${call}`
}

/** The measured fee for `key`, or null once it is older than the prewarm window. */
export function readGasPrewarm(key: string): GasFees | null {
  return readGasPrewarmEntry(key)?.fees ?? null
}

function readGasPrewarmEntry(key: string): { at: number; fees: GasFees } | null {
  const warm = gasPrewarms.get(key)
  if (!warm) return null
  if (performance.now() - warm.at > GAS_PREWARM_TTL_MS) {
    gasPrewarms.delete(key)
    return null
  }
  return warm
}

/**
 * Measure the fee for a write the user has not submitted yet. Best-effort: a failure
 * stores nothing and never throws — the open window quotes as before. Results are keyed by
 * chain + payer + calldata, bounded, deduped while in flight, and dropped wholesale when a
 * send ends (`invalidateGasPrewarms`).
 */
export function prewarmGasQuote(input: GasPrewarmInput): Promise<void> {
  const key = gasPrewarmKey(input)
  const account = `${input.chainId}:${input.eoa.toLowerCase()}`
  if (delegationChecking.has(account)) return Promise.resolve()
  const warm = gasPrewarms.get(key)
  if (warm && performance.now() - warm.at <= GAS_PREWARM_TTL_MS) return Promise.resolve()
  const flight = gasPrewarmFlights.get(key)
  if (flight) return flight
  const generation = gasPrewarmGeneration
  delegationChecking.add(account)
  // The promise is compared inside its own finally; the holder breaks the read-before-assign
  // cycle that a direct reference would create.
  const flightRef: { current: Promise<void> | null } = { current: null }
  const promise = (async () => {
    const readPreview = input.previewAuthorization
      ? () => input.previewAuthorization!(input.kernel as Hex, input.chainId)
      : undefined
    try {
      const chain = getClientChainConfig(input.chainId)
      if (chain.status !== 'ok') return
      // Every read below rides the wallet provider: a measurement taken while the wallet sits
      // on another chain describes that chain, and must not be stored under this key.
      if ((await liveWalletChain(input.provider)) !== input.chainId) return
      // A first write on an account without a delegation would have to sign a 7702 preview
      // just to price it — a signature the user has not asked for yet. Leave that account to
      // the window's own measurement (after the click).
      if (readPreview) {
        const code = (await input.provider.request({
          method: 'eth_getCode',
          params: [input.eoa, 'latest'],
        })) as string
        if (parseDelegationAddress(code) === null) return
      }
      const [limit, market] = await Promise.all([
        measureGasLimit({
          provider: input.provider,
          chain: chain.config.viemChain,
          eoa: input.eoa,
          kernel: input.kernel,
          data: input.data,
          direct: input.direct ?? null,
          ...(readPreview ? { readPreview } : {}),
        }),
        readFeeMarket(input.provider, chain.config),
      ])
      if (generation !== gasPrewarmGeneration) return
      gasPrewarms.set(key, {
        at: performance.now(),
        fees: {
          limit,
          tiers: buildGasTiers({ ...market, gasLimit: limit }),
          nextBase: market.nextBase,
          priority: market.p50,
          usd: market.usd,
        },
      })
      if (gasPrewarms.size > MAX_GAS_PREWARMS) {
        const oldest = gasPrewarms.keys().next()
        if (!oldest.done && oldest.value !== key) gasPrewarms.delete(oldest.value)
      }
    } catch {
      // Best-effort: the open window measures again and reports its own failure.
    } finally {
      delegationChecking.delete(account)
      if (gasPrewarmFlights.get(key) === flightRef.current) gasPrewarmFlights.delete(key)
    }
  })()
  flightRef.current = promise
  gasPrewarmFlights.set(key, promise)
  return promise
}

/** A send ended: every prewarmed fee is stale (nonce, balance, delegation may have moved). */
export function invalidateGasPrewarms(): void {
  gasPrewarmGeneration += 1
  gasPrewarms.clear()
  gasPrewarmFlights.clear()
  delegationChecking.clear()
}

async function liveWalletChain(provider: Eip1193ProviderLike): Promise<number | null> {
  try {
    return Number.parseInt(String(await provider.request({ method: 'eth_chainId' })), 16)
  } catch {
    return null
  }
}

/** A window opening on top of an in-flight prewarm waits for it instead of measuring twice. */
export async function awaitGasPrewarm(key: string): Promise<GasFees | null> {
  const warm = readGasPrewarm(key)
  if (warm != null) return warm
  const flight = gasPrewarmFlights.get(key)
  if (flight != null) {
    await flight
    return readGasPrewarm(key)
  }
  return null
}

type FeeMarket = {
  nextBase: bigint
  floor: bigint
  p10: bigint
  p50: bigint
  p90: bigint
  usd: number | null
}

async function readFeeMarket(
  provider: Eip1193ProviderLike,
  chain: NonNullable<Extract<ReturnType<typeof getClientChainConfig>, { status: 'ok' }>>['config'],
  usdPromise?: Promise<number | null>,
): Promise<FeeMarket> {
  const reader = createPublicClient({
    chain: chain.viemChain,
    transport: custom({ request: provider.request }),
  })
  const [gasPriceHex, history, usd] = await Promise.all([
    provider.request({ method: 'eth_gasPrice' }) as Promise<string>,
    provider
      .request({
        method: 'eth_feeHistory',
        params: ['0x14', 'latest', [10, 50, 90]],
      })
      .catch(() => null) as Promise<{
      baseFeePerGas?: string[]
      reward?: string[][]
    } | null>,
    usdPromise ??
      (chain.nativeUsdFeed
        ? readNativeUsdPrice(reader, chain.nativeUsdFeed as Hex)
        : Promise.resolve(null)),
  ])
  const baseList = history?.baseFeePerGas ?? []
  const nextBase = baseList.length ? BigInt(baseList[baseList.length - 1]!) : 0n
  const rewards = history?.reward ?? []
  const meanReward = (index: number): bigint => {
    if (!rewards.length) return 0n
    return (
      rewards.reduce((sum, row) => sum + BigInt(row[index] ?? '0x0'), 0n) / BigInt(rewards.length)
    )
  }
  return { nextBase, floor: BigInt(gasPriceHex), p10: meanReward(0), p50: meanReward(1), p90: meanReward(2), usd }
}

/**
 * Three fee tiers from chain facts:
 *
 * - `floor` — node eth_gasPrice; already includes the chain's validator minimum
 *   (BSC = 0.1 gwei). Nothing may quote below it.
 * - `nextBase` / `p10|p50|p90` — eth_feeHistory: the next block's base fee and the
 *   priority-fee percentiles of the recent window.
 *
 * Tip tiers are the market percentiles clamped to the floor tip, with a minimum ladder so
 * a floor-bound chain does not collapse all three to the same number. maxFee adds
 * base-fee headroom on top of the tip, and is clamped to the floor again. The tip is
 * capped at `maxFee − nextBase` because that is the most the protocol can actually pay.
 */
export function buildGasTiers(input: {
  nextBase: bigint;
  floor: bigint;
  p10: bigint;
  p50: bigint;
  p90: bigint;
  gasLimit: bigint;
}): GasTier[] {
  const { nextBase, floor, p10, p50, p90, gasLimit } = input
  const floorTip = floor > nextBase ? floor - nextBase : 0n
  const atLeast = (value: bigint, min: bigint) => (value > min ? value : min)

  const slowTip = atLeast(p10, floorTip)
  const avgTip = atLeast(atLeast(p50, floorTip), (slowTip * 125n) / 100n)
  const fastTip = atLeast(atLeast(p90, floorTip), (avgTip * 130n) / 100n)
  const tips = [slowTip, avgTip, fastTip]
  const keys = ['slow', 'market', 'fast'] as const

  return keys.map((key, index) => {
    const tip = tips[index]!
    const withHeadroom = (nextBase * BASE_HEADROOM[index]!) / 100n + tip
    const maxFee = atLeast(withHeadroom, floor)
    // The protocol pays min(tip, maxFee − baseFee); keep the quoted tip payable.
    const payable = maxFee > nextBase ? maxFee - nextBase : 0n
    const quotedTip = tip < payable ? tip : payable
    return { key, maxFee, tip: quotedTip, fee: gasLimit * maxFee }
  })
}

export type GasOverride = {
  gasLimit: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
}

/**
 * Custom pair gate: both fields must parse, the total price positive, and the price must
 * cover the next block's base fee — otherwise the tx is unbroadcastable no matter the tip.
 */
export function isCustomGasValid(input: {
  base: bigint | null
  tip: bigint | null
  nextBase: bigint | null
}): boolean {
  if (input.base == null || input.tip == null) return false
  const price = input.base + input.tip
  if (price <= 0n) return false
  return input.nextBase == null || price >= input.nextBase
}

export type GasOption = {
  key: 'slow' | 'market' | 'fast'
  label: string
  fee: string
  gwei: string
  usd: string | null
}

export type GasQuote = {
  /** True once the wallet kind, limit and fee market are known. Until then the review card
   *  draws its Network fee row as pending — it opens without waiting for this. */
  ready: boolean
  /** The prepared write could not be sized: the node rejected the estimate or the batch
   *  reverts. Confirm stays locked (fail closed — never send a write whose fee is unknown). */
  failed: boolean
  /** Classified cause of `failed` (null while healthy): gas shortfall, network, revert,
   *  wallet/provider limitation. The dialog maps it to copy instead of asserting a revert. */
  failureKind: WriteErrorKind | null
  /** The current selection cannot be used (custom pair missing/zero). Derived, never mirrored. */
  invalid: boolean
  options: GasOption[]
  mode: 'slow' | 'market' | 'fast' | 'custom'
  select: (key: 'slow' | 'market' | 'fast') => void
  rowValue: string
  rowUsd: string | null
  symbol: string
  customOpen: boolean
  toggleCustom: () => void
  baseGwei: string
  tipGwei: string
  setBase: (value: string) => void
  setTip: (value: string) => void
  baseInvalid: boolean
  tipInvalid: boolean
  baseHint: string
  tipHint: string
  customFee: string
  feeLabel: string
  customLabel: string
  baseLabel: string
  tipLabel: string
  doneLabel: string
  gweiUnit: string
}

/**
 * Gas quote + selection for embedded wallets. Privy's type-4 path signs raw
 * (no wallet UI), so the review dialog owns the fee: an average-by-default summary row
 * and an in-place editor (the dialog body swaps, no stacked overlay).
 *
 * Inputs are nullable: the hook runs unconditionally in the page and goes dormant until
 * the prepared write exists.
 */
export function useGasQuote({
  locale,
  chainId,
  eoa,
  kernel,
  data,
  direct,
  active = true,
  resetToken,
  nativeUsdPrice,
  previewAuthorization,
  onResolved,
}: {
  locale: Locale
  chainId: number | null
  eoa: Hex | null
  kernel: Hex | null
  data: Hex | null
  /** Direct EOA write (no Kernel batch, no authorization): size it against the real call
   *  target instead of the session's self-call. */
  direct?: { to: Hex; data: Hex; value?: bigint } | null
  /** Poll and quote only while the review window is actually waiting for input. */
  active?: boolean
  /** Identity of the prepared write: a new token starts a fresh window (defaults reset). */
  resetToken?: unknown
  /** Test/preview override; production reads the chain's Chainlink feed. */
  nativeUsdPrice?: number | null
  /**
   * Embedded-wallet 7702 signer. A first write on an account that is not delegated yet
   * carries the delegation itself: without an authorization the node only sees a codeless
   * EOA and quotes intrinsic gas, so the quote would understate the fee the send will pay.
   * The signature is for sizing only — the send signs its own with a fresh nonce.
   * Resolves null when the account already carries a delegation (no preview needed).
   */
  previewAuthorization?: (
    kernel: Hex,
    chainId: number,
  ) => Promise<{ authorization: SignedAuthorization; nonce: number } | null>
  onResolved: (value: GasOverride | null) => void
}): GasQuote {
  const copy = getCopy(locale)
  const { wallets } = useWalletList()
  const provider = useActiveEip1193Provider()
  // Derived during render, never stored: a prewarmed fee can then be in place on the
  // window's FIRST paint (an effect would land one commit late and flash the pending row).
  const wallet =
    eoa != null ? wallets.find((entry) => entry.address.toLowerCase() === eoa.toLowerCase()) : undefined
  const embedded = eoa == null ? null : wallet?.walletClientType === 'privy'
  const [gasLimit, setGasLimit] = useState<bigint | null>(null)
  const [tiers, setTiers] = useState<GasTier[] | null>(null)
  const [baseFee, setBaseFee] = useState<bigint | null>(null)
  const [priority, setPriority] = useState<bigint | null>(null)
  const [usdPrice, setUsdPrice] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  /** Why the last quote hard-failed; the dialog names the class instead of guessing a revert. */
  const [failureKind, setFailureKind] = useState<WriteErrorKind | null>(null)
  const [mode, setMode] = useState<'slow' | 'market' | 'fast' | 'custom'>('market')
  const [customOpen, setCustomOpen] = useState(false)
  const [baseGwei, setBaseGwei] = useState('')
  const [tipGwei, setTipGwei] = useState('')
  const edited = useRef(false)
  const wasActive = useRef(false)
  const lastToken = useRef<unknown>(undefined)
  // Gas limit depends only on the prepared write: one estimate per window; later ticks
  // refresh the fee market only.
  const limitCache = useRef<{ token: unknown; limit: bigint } | null>(null)
  // The USD reference moves far slower than the fee market and only annotates the row:
  // read it once per window too.
  const usdCache = useRef<{ token: unknown; price: number } | null>(null)
  // Prewarm seed metadata for the current window so the polling effect can skip an
  // immediate duplicate fee-market fetch right after a fresh prewarm hit.
  const seededPrewarm = useRef<{ token: unknown; key: string; at: number } | null>(null)
  // One preview signature per window (chain/account keyed): repeated ticks must not keep
  // prompting the signer, and a rejected preview is dropped so the next tick retries.
  const authCache = useRef<{
    token: unknown
    chainId: number
    eoa: Hex
    promise: Promise<{ authorization: SignedAuthorization; nonce: number } | null>
  } | null>(null)

  // Layer 2: the fee for this write may already have been measured while the user was typing
  // (write prewarm). Seeding it in render means the window's first paint carries a complete
  // fee row, so Confirm is available at once. A miss draws the pending row as before.
  const [seedToken, setSeedToken] = useState<{ token: unknown } | null>(null)
  const prewarmKey =
    chainId != null && eoa != null
      ? gasPrewarmKey({ chainId, eoa, kernel, data, direct: direct ?? null })
      : null
  if (active && seedToken?.token !== resetToken) {
    setSeedToken({ token: resetToken })
    const warmEntry = prewarmKey != null ? readGasPrewarmEntry(prewarmKey) : null
    if (warmEntry != null) {
      const warm = warmEntry.fees
      const seededUsd = nativeUsdPrice !== undefined ? nativeUsdPrice : warm.usd
      // The limit is cached per window exactly as a measured one would be: the poll below
      // only refreshes the fee market.
      limitCache.current = { token: resetToken, limit: warm.limit }
      if (seededUsd != null) usdCache.current = { token: resetToken, price: seededUsd }
      seededPrewarm.current = { token: resetToken, key: prewarmKey!, at: warmEntry.at }
      setGasLimit(warm.limit)
      setTiers(warm.tiers)
      setBaseFee(warm.nextBase)
      setPriority(warm.priority)
      setUsdPrice(seededUsd)
      setFailed(false)
      setFailureKind(null)
      const average = warm.tiers[1]
      if (average) {
        setBaseGwei(formatGwei(average.maxFee - average.tip))
        setTipGwei(formatGwei(average.tip))
      }
    } else {
      seededPrewarm.current = null
      // A miss starts cold: the previous window's limit/fee must never mark this window ready
      // or be published as its gas override.
      setGasLimit(null)
      setTiers(null)
      setBaseFee(null)
      setPriority(null)
      setUsdPrice(null)
      setFailed(false)
      setFailureKind(null)
    }
  }

  // A new review window always starts at the safe default: a custom selection left over
  // from the previous window (possibly invalid) must never pre-block Confirm.
  useEffect(() => {
    if (!active) {
      wasActive.current = false
      seededPrewarm.current = null
      return
    }
    if (!wasActive.current || resetToken !== lastToken.current) {
      setMode('market')
      setCustomOpen(false)
      edited.current = false
      setFailed(false)
      setFailureKind(null)
    }
    wasActive.current = true
    lastToken.current = resetToken
  }, [active, resetToken])

  // One quote per poll: gas limit (real delegated batch), the next block's base fee and
  // the priority-fee percentiles from eth_feeHistory, plus the Chainlink USD price.
  useEffect(() => {
    if (!active || embedded !== true || !provider || !eoa || chainId == null) return
    // Session batches price the self-call; direct writes price the real call target and
    // never carry a 7702 preview authorization.
    const callData = (direct?.data ?? data) ?? null
    if (!callData) return
    let cancelled = false
    const alive = () => !cancelled
    const warmKey = gasPrewarmKey({ chainId, eoa, kernel, data: callData, direct: direct ?? null })

    const load = async (): Promise<boolean> => {
      const chain = getClientChainConfig(chainId)
      if (chain.status !== 'ok') return false
      try {
        const reader = createPublicClient({
          chain: chain.config.viemChain,
          transport: custom({ request: provider.request }),
        })
        const cachedLimit =
          limitCache.current && limitCache.current.token === resetToken
            ? limitCache.current.limit
            : null
        // A first (undelegated) write carries its own delegation: quote it with a preview
        // authorization attached, or the node prices a codeless EOA (intrinsic only) and the
        // send later pays for execution the dialog never showed. A preview failure is NOT
        // downgraded to that bogus number — the tick throws, nothing is published, and the
        // next tick retries. Same measurement the prewarm runs while the user types.
        const sizeLimit = (): Promise<bigint> =>
          measureGasLimit({
            provider,
            chain: chain.config.viemChain,
            eoa,
            kernel,
            data: callData,
            direct: direct ?? null,
            ...(previewAuthorization ? { readPreview } : {}),
          })
        // One preview per window (chain/account included): a rejected signature drops the
        // entry so a later tick retries instead of pinning a failed preview for the window.
        const readPreview = async (): Promise<{
          authorization: SignedAuthorization
          nonce: number
        } | null> => {
          if (!kernel) throw new Error('outrun: session gas quote needs a kernel')
          const cached = authCache.current
          if (
            cached != null &&
            cached.token === resetToken &&
            cached.chainId === chainId &&
            cached.eoa === eoa
          ) {
            return cached.promise
          }
          const promise = previewAuthorization!(kernel, chainId)
          authCache.current = { token: resetToken, chainId, eoa, promise }
          try {
            return await promise
          } catch (error) {
            if (authCache.current?.promise === promise) authCache.current = null
            throw error
          }
        }
        // A prewarm building this exact write may still be in flight: consume its limit
        // instead of running the same measurement a second time.
        const limitPromise =
          cachedLimit != null
            ? Promise.resolve(cachedLimit)
            : (async () => (await awaitGasPrewarm(warmKey))?.limit ?? sizeLimit())()
        const usdPromise =
          nativeUsdPrice !== undefined
            ? Promise.resolve(nativeUsdPrice)
            : usdCache.current && usdCache.current.token === resetToken
              ? Promise.resolve(usdCache.current.price)
              : chain.config.nativeUsdFeed
                ? readNativeUsdPrice(reader, chain.config.nativeUsdFeed as Hex)
                : Promise.resolve(null)
        const [limit, market] = await Promise.all([
          limitPromise,
          readFeeMarket(provider, chain.config, usdPromise),
        ])
        if (!alive()) return false
        const { nextBase, floor, p10, p50, p90, usd } = market
        limitCache.current = { token: resetToken, limit }
        setFailed(false)
        setFailureKind(null)
        const built = buildGasTiers({ nextBase, floor, p10, p50, p90, gasLimit: limit })
        setGasLimit(limit)
        // A tick that changes nothing should not re-render the dialog.
        setTiers((prev) => (prev && sameTiers(prev, built) ? prev : built))
        setBaseFee(nextBase)
        setPriority(p50)
        if (usd != null) usdCache.current = { token: resetToken, price: usd }
        setUsdPrice(usd)
        // Refresh the custom inputs only while the user has not touched them; a poll
        // must never overwrite a half-typed custom price.
        if (!edited.current) {
          const average = built[1]!
          setBaseGwei(formatGwei(average.maxFee - average.tip))
          setTipGwei(formatGwei(average.tip))
        }
        return true
      } catch (error) {
        // Keep the last good quote; the send path prices itself when there is none.
        // A window that never produced a limit is a hard failure: the node rejected the
        // estimate or the prepared batch reverts, so Confirm must stay locked. The cause
        // is classified (never assumed): a provider/RPC failure is not "would revert".
        if (limitCache.current?.token !== resetToken) {
          if (process.env.NODE_ENV !== 'production') {
            console.error('[tx] gas quote failed', error)
          }
          setFailed(true)
          setFailureKind(classifyWriteError(error))
        }
        return false
      }
    }

    const seeded = seededPrewarm.current
    const seededFresh =
      seeded != null &&
      seeded.token === resetToken &&
      seeded.key === warmKey &&
      performance.now() - seeded.at <= GAS_REFRESH_MS
    let inFlight = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastFreshAt: number | null = seededFresh ? seeded.at : null

    const clearTimer = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }

    const schedule = (delayMs = GAS_REFRESH_MS): void => {
      if (cancelled || inFlight || timer !== undefined) return
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      timer = setTimeout(() => {
        timer = undefined
        void run()
      }, Math.max(0, delayMs))
    }

    const run = async (): Promise<void> => {
      if (cancelled || inFlight) return
      if (
        lastFreshAt !== null &&
        typeof document !== 'undefined' &&
        document.visibilityState !== 'visible'
      ) {
        return
      }
      clearTimer()
      inFlight = true
      try {
        const ok = await load()
        if (!cancelled && ok) lastFreshAt = performance.now()
      } finally {
        inFlight = false
        schedule(GAS_REFRESH_MS)
      }
    }

    const onVisibilityChange = (): void => {
      if (cancelled || typeof document === 'undefined') return
      if (document.visibilityState !== 'visible') {
        clearTimer()
        return
      }
      if (inFlight) return
      if (lastFreshAt === null) {
        void run()
        return
      }
      const elapsed = performance.now() - lastFreshAt
      if (elapsed >= GAS_REFRESH_MS) {
        void run()
      } else {
        schedule(GAS_REFRESH_MS - elapsed)
      }
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    // Fresh prewarm hits wait one full cadence before refreshing; cold starts load at once.
    // Ticks are completion-paced so slow wallet RPCs never overlap.
    if (seededFresh) {
      schedule(GAS_REFRESH_MS)
    } else {
      void run()
    }

    return () => {
      cancelled = true
      clearTimer()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }, [
    active,
    embedded,
    provider,
    chainId,
    eoa,
    kernel,
    data,
    direct,
    nativeUsdPrice,
    resetToken,
    previewAuthorization,
  ])

  const presets = useMemo(() => {
    if (!tiers) return null
    const labels = [copy.verse.gasSlow, copy.verse.gasMarket, copy.verse.gasFast]
    return tiers.map((tier, index) => ({ ...tier, label: labels[index]! }))
  }, [tiers, copy.verse.gasSlow, copy.verse.gasMarket, copy.verse.gasFast])

  const customBase = parseGweiInput(baseGwei)
  const customTip = parseGweiInput(tipGwei)
  // BSC's base fee is routinely 0 — the pair is valid as long as the total price is > 0
  // and covers the next block's base fee.
  const customValid = isCustomGasValid({ base: customBase, tip: customTip, nextBase: baseFee })
  const selected = mode === 'custom' ? null : (presets?.find((p) => p.key === mode) ?? null)

  useEffect(() => {
    if (embedded !== true) {
      onResolved(null)
      return
    }
    if (mode === 'custom') {
      if (!gasLimit || !customValid) {
        onResolved(null)
        return
      }
      onResolved({
        gasLimit,
        maxFeePerGas: customBase! + customTip!,
        maxPriorityFeePerGas: customTip!,
      })
      return
    }
    if (!gasLimit || !selected) {
      onResolved(null)
      return
    }
    onResolved({
      gasLimit,
      maxFeePerGas: selected.maxFee,
      maxPriorityFeePerGas: selected.tip,
    })
  }, [embedded, mode, gasLimit, selected, customBase, customTip, customValid, onResolved])

  const chain = chainId != null ? getClientChainConfig(chainId) : null
  const symbol = chain?.status === 'ok' ? chain.config.viemChain.nativeCurrency.symbol : ''
  const customFee = customValid && gasLimit != null ? gasLimit * (customBase! + customTip!) : null
  const activeFee = mode === 'custom' ? customFee : (selected?.fee ?? null)
  const ready = embedded === true && presets != null && gasLimit != null

  return {
    ready,
    failed,
    failureKind,
    invalid: mode === 'custom' && !customValid,
    options:
      ready && presets
        ? presets.map((preset) => ({
            key: preset.key,
            label: preset.label,
            fee: trimAmount(formatUnits(preset.fee, 18)),
            gwei: formatGwei(preset.maxFee),
            usd: usdPrice != null ? formatUsd(preset.fee, usdPrice) : null,
          }))
        : [],
    mode,
    select: (key) => {
      setMode(key)
      setCustomOpen(false)
    },
    rowValue: activeFee != null ? `${trimAmount(formatUnits(activeFee, 18))} ${symbol}` : '—',
    rowUsd: activeFee != null && usdPrice != null ? formatUsd(activeFee, usdPrice) : null,
    symbol,
    customOpen,
    toggleCustom: () => {
      const next = !customOpen
      setCustomOpen(next)
      setMode('custom')
      if (next) {
        if (!edited.current && presets) {
          const average = presets.find((preset) => preset.key === 'market')
          if (average) {
            setBaseGwei(formatGwei(average.maxFee - average.tip))
            setTipGwei(formatGwei(average.tip))
          }
        }
        return
      }
      if (!customValid) setMode('market')
    },
    baseGwei,
    tipGwei,
    setBase: (value) => {
      edited.current = true
      setBaseGwei(value)
      setMode('custom')
    },
    setTip: (value) => {
      edited.current = true
      setTipGwei(value)
      setMode('custom')
    },
    baseInvalid: customBase == null,
    tipInvalid: customTip == null,
    baseHint:
      baseFee != null ? `${copy.verse.gasCurrentBase} ${formatGwei(baseFee)} GWEI` : '',
    tipHint:
      priority != null ? `${copy.verse.gasCurrentPriority} ${formatGwei(priority)} GWEI` : '',
    customFee:
      customFee != null
        ? `≈ ${trimAmount(formatUnits(customFee, 18))} ${symbol}`
        : copy.verse.gasInvalid,
    feeLabel: copy.verse.gasFee,
    customLabel: copy.verse.gasCustom,
    baseLabel: copy.verse.gasMaxBase,
    tipLabel: copy.verse.gasPriority,
    doneLabel: copy.verse.gasDone,
    gweiUnit: 'GWEI',
  }
}

function sameTiers(a: GasTier[], b: GasTier[]): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (tier, index) =>
      tier.key === b[index]!.key &&
      tier.maxFee === b[index]!.maxFee &&
      tier.tip === b[index]!.tip &&
      tier.fee === b[index]!.fee,
  )
}

/** gwei with at most four decimals, no trailing zeros. */
function formatGwei(wei: bigint): string {
  const value = formatUnits(wei, 9)
  const [whole, fraction = ''] = value.split('.')
  const trimmed = fraction.slice(0, 4).replace(/0+$/, '')
  return trimmed ? `${whole}.${trimmed}` : whole
}

/** Fee readout: at most six decimals (native units are tiny). */
function trimAmount(value: string): string {
  const [whole, fraction = ''] = value.split('.')
  const trimmed = fraction.slice(0, 6).replace(/0+$/, '')
  return trimmed ? `${whole}.${trimmed}` : whole
}

/** USD readout for a wei cost; sub-cent values collapse to <$0.01. */
function formatUsd(wei: bigint, nativeUsdPrice: number): string {
  const usd = (Number(wei) / 1e18) * nativeUsdPrice
  if (!Number.isFinite(usd)) return '—'
  return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`
}

function parseGweiInput(value: string): bigint | null {
  if (!value.trim()) return null
  try {
    const parsed = parseGwei(value)
    return parsed >= 0n ? parsed : null
  } catch {
    return null
  }
}

export function sanitizeGwei(input: string): string {
  const cleaned = input.replace(/[^0-9.]/g, '')
  const [whole, ...rest] = cleaned.split('.')
  return rest.length ? `${whole}.${rest.join('').slice(0, 9)}` : whole
}
