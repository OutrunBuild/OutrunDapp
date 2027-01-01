'use client'

// Live swap-quote layer for the trade desk card. The executable pair quotes through the
// router's `quoteSwap` on the wallet provider (the same reader the write path uses), so the
// card's displayed output, min-received and price impact are the values execution will see.
// There is no local fallback: a request that cannot be quoted leaves the card empty and the
// CTA naming the failure (a spot × amount estimate ignores pool depth).
//
// Cadence: amount edits debounce; while a valid quote is on screen a 10s timer refreshes it
// (per-block polling on the landing set's L2s would spray RPC; 10s ≈ 3–5 blocks) and pauses
// on hidden tabs; the click path re-checks freshness against the same cache
// (`quoteForContext`) and only re-reads when the quote aged out — a cached quote is always
// checked against the clicked request's key, never trusted by slot position.
import { useEffect, useRef, useState } from 'react'
import { formatUnits, type Hex } from 'viem'

import { getClientChainConfig } from '@/lib/web3/chains'
import { slipDown } from '@/lib/web3/base-units'
import { psmAbi } from '@/lib/web3/abis/psm'
import { referralRegistryAbi } from '@/lib/web3/abis/referral-registry'
import { getStoredReferrer } from '@/lib/web3/referral-storage'
import { limitForDirection, type PoolKey } from '@/lib/web3/session-actions'
import { toBaseUnits } from '@/lib/web3/base-units'

import {
  readPoolKey,
  readPsmQuote,
  readPTToken,
  readSwapQuote,
  readSwapQuoteWithReferrer,
  readSwapSpotOutPerIn,
  type ContractReader,
} from '@/lib/web3/execution-reads'
import { getTokenDecimals } from '../global/write-session'
import { resolveBrowserVerseSession } from '@/lib/web3/execution-reads'
import { startLivePolling } from './live-poll'

export const QUOTE_DEBOUNCE_MS = 400
export const QUOTE_REFRESH_MS = 10_000
export const QUOTE_TTL_MS = 10_000

export type SwapDirection = 'stable-to-meme' | 'meme-to-stable'

/** Meme-leg candidate ids (the card's meme-side select rows). Each id swaps its own pool:
 *  memecoin↔uAsset primary, POL↔uAsset and PT↔uAsset auxiliary pools (four-pools.md). */
export type MemeTokenId = 'meme' | 'pol' | 'pt'

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const

/** Meme-leg address per selected row. Null = the verse has no such token (zero `getPT` —
 *  unreachable for a rendered card, PT deploys at launch; kept as deployment-skew defense) —
 *  the pair cannot execute. */
export function memeTokenAddressOf(
  memeTokenId: MemeTokenId,
  addresses: { memecoin: Hex; pol: Hex; pt: Hex | null },
): Hex | null {
  if (memeTokenId === 'meme') return addresses.memecoin
  if (memeTokenId === 'pol') return addresses.pol
  return addresses.pt
}

/** PT is a launch-time deployment constant — one read per verse per page life. */
const ptTokenCache = new Map<string, Promise<Hex>>()

/** PSM bindings are deployment constants too: one read per cage instance per page life. */
const psmBindingCache = new Map<string, Promise<Hex>>()

/**
 * Per-(chain, eoa) on-chain binding lookup cache. Only populated when localStorage actually holds a
 * candidate referrer, so traders without a stored ref link pay zero extra RPCs. Permanent once
 * non-zero; unbound (zero) results are cached per page life and cleared on error.
 */
const onChainReferrerCache = new Map<string, Promise<Hex>>()

async function resolveEffectiveReferrerHint(
  reader: ContractReader,
  chainId: number,
  registry: Hex | undefined,
  eoa: Hex,
): Promise<Hex | undefined> {
  const stored = getStoredReferrer(eoa)
  if (!stored || !registry || eoa.toLowerCase() === ZERO_ADDRESS) return undefined
  const cacheKey = `${chainId}:${eoa.toLowerCase()}`
  let pending = onChainReferrerCache.get(cacheKey)
  if (!pending) {
    pending = reader.read({
      address: registry,
      abi: referralRegistryAbi,
      functionName: 'referrerOf',
      args: [eoa],
    }) as Promise<Hex>
    onChainReferrerCache.set(cacheKey, pending)
    pending.catch(() => {
      if (onChainReferrerCache.get(cacheKey) === pending) onChainReferrerCache.delete(cacheKey)
    })
  }
  try {
    const bound = await pending
    if (bound && bound.toLowerCase() !== ZERO_ADDRESS) {
      // Already permanently bound on-chain — omit hookData so the router uses the on-chain binding
      // instead of letting a stale localStorage link override per-swap attribution.
      return undefined
    }
    return stored
  } catch {
    // Fail safe: never risk overriding an existing on-chain binding when the read fails.
    return undefined
  }
}

async function readPsmBinding(
  reader: ContractReader,
  psm: Hex,
  field: 'uAsset' | 'reserveToken',
): Promise<Hex> {
  const cacheKey = `${psm}:${field}`
  let pending = psmBindingCache.get(cacheKey)
  if (!pending) {
    pending = reader.read({ address: psm, abi: psmAbi, functionName: field }) as Promise<Hex>
    psmBindingCache.set(cacheKey, pending)
    pending.catch(() => {
      if (psmBindingCache.get(cacheKey) === pending) psmBindingCache.delete(cacheKey)
    })
  }
  return pending
}

async function resolveMemeLegAddress(
  memeTokenId: MemeTokenId,
  session: { reader: ContractReader; verse: { memecoin: Hex; pol: Hex }; contracts: Record<string, string> },
  chainId: number,
  verseId: string,
): Promise<Hex | null> {
  if (memeTokenId !== 'pt') {
    return memeTokenAddressOf(memeTokenId, { memecoin: session.verse.memecoin, pol: session.verse.pol, pt: null })
  }
  const splitter = session.contracts.POLSplitter as Hex | undefined
  if (!splitter) return null
  const cacheKey = `${chainId}:${verseId}`
  let pt = ptTokenCache.get(cacheKey)
  if (!pt) {
    pt = readPTToken(session.reader, splitter, BigInt(verseId))
    ptTokenCache.set(cacheKey, pt)
    pt.catch(() => {
      if (ptTokenCache.get(cacheKey) === pt) ptTokenCache.delete(cacheKey)
    })
  }
  const address = await pt
  return address === ZERO_ADDRESS ? null : address
}

export type SwapQuoteContext = {
  chainId: number
  verseId: string
  reader: ContractReader
  router: Hex
  hook: Hex
  hookLens?: Hex
  /** Effective referrer hint to forward in v1 hookData (only when unbound on-chain). */
  referrerHint?: Hex
  kernel: Hex
  manifestVersion: string
  tokenIn: Hex
  tokenOut: Hex
  key: PoolKey
  zeroForOne: boolean
  /** Decimals of the POOL legs (uAsset/memecoin) — spot reads and impact use these. */
  decimalsIn: number
  decimalsOut: number
  /** Decimals of the CARD's legs: the reserve token when the stable side is a reserve. */
  cardDecimalsIn: number
  cardDecimalsOut: number
  /** Card input amount in card-input base units */
  amountIn: bigint
  /** The amount string this context was resolved for (display units) */
  amount: string
  /** Set when the stable side is a PSM reserve: the pair's swap leg always runs
   *  memecoin↔uAsset, and this PSM bridges the reserve to that uAsset (or back). */
  reserve?: {
    /** PSM instance bound to the verse's uAsset family */
    psm: Hex
    /** The reserve token bound to that PSM (e.g. USDC) */
    reserveToken: Hex
    reserveDecimals: number
    /** The verse's uAsset (the swap leg's stable side) */
    uAsset: Hex
  }
}

export type SwapQuoteValue = {
  /** quoteSwap.estimatedUserOutputAmount (raw units of tokenOut) */
  out: bigint
  /** Effective pool fee in bps (net of any active referral discount). */
  feeBps: bigint
  /** Pool spot (display tokenOut per tokenIn) read in the SAME pass as the quote — the
   *  price-impact reference shares the quote's clock, never the page-load age. null = the
   *  spot leg failed or the pool is empty; only the impact row degrades. */
  spotOutPerIn: number | null
  /** Token decimals of both POOL legs — spot reads and impact use these */
  decimalsIn: number
  decimalsOut: number
  /** Decimals of the CARD's legs: the reserve token when the stable side is a reserve */
  cardDecimalsIn: number
  cardDecimalsOut: number
  /** The display-unit amount this quote answers — a quote is only valid against its own input */
  amount: string
  /** Key of the quoted request — a display value is only valid for its own key */
  key: string
  at: number
  /** PSM leg of a reserve-pair quote. Present only when the selected stable side is a PSM
   *  reserve rather than the verse's uAsset. `psmAmountIn`/`psmAmountOut` are the PSM call's
   *  input and output in their own raw units (buy: reserve→uAsset, sell: uAsset→reserve);
   *  `feeInInput` is the combined router + PSM cost converted into this card's input token,
   *  for the single fee row. */
  psm?: {
    address: Hex
    reserveToken: Hex
    /** Router swap leg only, in uAsset base units */
    uAssetAmount: bigint
    /** PSM side: uAsset minted from the reserve (buy) or reserve paid for the uAsset (sell) */
    psmAmountIn: bigint
    psmAmountOut: bigint
    /** Combined fee (router + PSM) in card-input base units */
    feeInInput: bigint
  }
}

/** Pool keys are deployment constants; one read per pair per page life is enough. */
const poolKeyCache = new Map<string, PoolKey>()
/** Single-slot quote cache: one swap card, one latest quote. */
let quoteCache: SwapQuoteValue | null = null

export function swapQuoteKey(
  chainId: number,
  verseId: string,
  trader: Hex,
  tokenIn: Hex,
  tokenOut: Hex,
  cardStableToken: Hex,
  amountIn: bigint,
  referrerHint: Hex = ZERO_ADDRESS,
): string {
  const base = `${chainId}:${verseId}:${trader}:${tokenIn}:${tokenOut}:${cardStableToken}:${amountIn}`
  return referrerHint !== ZERO_ADDRESS ? `${base}:${referrerHint}` : base
}

/** Cache identity of a quote request. The pool legs and the input amount do not identify the
 *  card request on their own: the verse's uAsset and its PSM reserve map to the same pool legs
 *  and the same memecoin input amount, so the card's stable leg (zero address = uAsset, the
 *  reserve address otherwise) is part of the identity. `trader` is too — `quoteSwap` prices the
 *  dynamic-fee batch state of the trader. The PSM address is implied by (chainId, verseId). */
function quoteKeyOf(ctx: SwapQuoteContext, trader: Hex): string {
  return swapQuoteKey(
    ctx.chainId,
    ctx.verseId,
    trader,
    ctx.tokenIn,
    ctx.tokenOut,
    ctx.reserve?.reserveToken ?? ZERO_ADDRESS,
    ctx.amountIn,
    ctx.referrerHint ?? ZERO_ADDRESS,
  )
}

/** Resolve everything a quote (and the write path packing a spec) needs for this amount.
 *  The heavy halves (verse session, pool key, decimals, PT address) sit in shared caches, so
 *  repeat calls with a changed amount cost nothing beyond the quote read itself. Throws when
 *  the selected meme leg has no token (zero address) — the hook surfaces it as a failed read. */
export async function resolveSwapQuoteContext(input: {
  eoa: Hex
  chainId: number
  verseId: string
  direction: SwapDirection
  memeTokenId: MemeTokenId
  /** The verse's raise uAsset symbol (deployment key `OutrunPSM.<symbol>`); null =
   *  unresolved from the deployment tables — the reserve-branch PSM lookup misses and the
   *  context resolves to null (fail closed). */
  uAssetSymbol: string | null
  /** Selected stable-side token: the verse's uAsset, or a PSM reserve address. */
  stableToken: { kind: 'uasset' } | { kind: 'reserve'; address: Hex }
  amount: string
}): Promise<SwapQuoteContext | null> {
  const resolved = getClientChainConfig(input.chainId)
  if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null
  const contracts = resolved.config.contracts.addresses
  // Display quotes ride the chain-scoped browser RPC: the view chain's prices are
  // wallet-independent reads (the trader address rides the quote calls as a parameter).
  const session = await resolveBrowserVerseSession({
    chainId: input.chainId,
    verseId: BigInt(input.verseId),
  })
  const memeAddress = await resolveMemeLegAddress(input.memeTokenId, session, input.chainId, input.verseId)
  if (memeAddress == null) {
    throw new Error('outrun: meme leg token missing for this verse')
  }
  // A reserve selection does not change the pool: the swap leg is always memecoin↔uAsset and
  // the PSM bridges the reserve to that uAsset. Only the card's input/output token changes.
  let reserve: SwapQuoteContext['reserve']
  if (input.stableToken.kind === 'reserve') {
    const psm = contracts[`OutrunPSM.${input.uAssetSymbol}`] as Hex | undefined
    if (!psm) return null
    const [reserveToken, psmUAsset] = await Promise.all([
      readPsmBinding(session.reader, psm, 'reserveToken'),
      readPsmBinding(session.reader, psm, 'uAsset'),
    ])
    // The row must describe the PSM this verse would actually route through: a selection that
    // does not match the PSM's bound reserve means the deployment table drifted.
    if (reserveToken.toLowerCase() !== input.stableToken.address.toLowerCase()) return null
    if (psmUAsset.toLowerCase() !== session.verse.uAsset.toLowerCase()) return null
    const reserveDecimals = await getTokenDecimals(session.reader, input.chainId, reserveToken)
    reserve = { psm, reserveToken, reserveDecimals, uAsset: session.verse.uAsset }
  }
  const poolTokenIn = (
    input.direction === 'stable-to-meme' ? session.verse.uAsset : memeAddress
  ) as Hex
  const poolTokenOut = (
    input.direction === 'stable-to-meme' ? memeAddress : session.verse.uAsset
  ) as Hex
  const router = contracts.MemeverseSwapRouter as Hex | undefined
  if (!router) return null
  const hookLens = contracts.MemeverseUniswapHookLens as Hex | undefined
  const referralRegistry = contracts.MemeverseReferralRegistry as Hex | undefined
  const pairCacheKey = `${input.chainId}:${poolTokenIn}:${poolTokenOut}`
  let key = poolKeyCache.get(pairCacheKey)
  if (!key) {
    key = await readPoolKey(session.reader, router, poolTokenIn, poolTokenOut)
    poolKeyCache.set(pairCacheKey, key)
  }
  // decimalsIn/decimalsOut describe the POOL legs (the swap card's own tokenIn/tokenOut);
  // cardDecimals* describe what the user actually types and receives. They differ only on a
  // reserve leg, where the pool still quotes memecoin↔uAsset.
  const cardTokenIn = input.direction === 'stable-to-meme' ? (reserve?.reserveToken ?? poolTokenIn) : poolTokenIn
  const cardTokenOut = input.direction === 'stable-to-meme' ? poolTokenOut : (reserve?.reserveToken ?? poolTokenOut)
  const [poolDecimalsIn, poolDecimalsOut, cardDecimalsIn, cardDecimalsOut, referrerHint] =
    await Promise.all([
      getTokenDecimals(session.reader, input.chainId, poolTokenIn),
      getTokenDecimals(session.reader, input.chainId, poolTokenOut),
      getTokenDecimals(session.reader, input.chainId, cardTokenIn),
      getTokenDecimals(session.reader, input.chainId, cardTokenOut),
      resolveEffectiveReferrerHint(session.reader, input.chainId, referralRegistry, input.eoa),
    ])
  const amountIn = toBaseUnits(input.amount, cardDecimalsIn)
  // Dust below one base unit parses to 0n: no quote and no executable call — the click path
  // treats null as resolve-failed and the live path as an unavailable quote.
  if (amountIn === 0n) return null
  return {
    chainId: input.chainId,
    verseId: input.verseId,
    reader: session.reader,
    router,
    hook: session.hook,
    ...(hookLens ? { hookLens } : {}),
    ...(referrerHint ? { referrerHint } : {}),
    kernel: resolved.config.kernel7702Implementation as Hex,
    manifestVersion: resolved.config.contracts.abiVersion,
    tokenIn: poolTokenIn,
    tokenOut: poolTokenOut,
    key,
    zeroForOne: poolTokenIn.toLowerCase() === key.currency0.toLowerCase(),
    decimalsIn: poolDecimalsIn,
    decimalsOut: poolDecimalsOut,
    cardDecimalsIn,
    cardDecimalsOut,
    amountIn,
    amount: input.amount,
    ...(reserve ? { reserve } : {}),
  }
}

/** Swap-leg input in pool currency units. A reserve buy starts from the reserve, so the pool
 *  leg's input is what the PSM mint pays out for it; a uAsset buy or any sell (memecoin in)
 *  uses the card amount directly on the pool leg. */
async function poolLegInputOf(ctx: SwapQuoteContext): Promise<bigint> {
  if (!ctx.reserve || ctx.tokenIn !== ctx.reserve.uAsset) return ctx.amountIn
  return readPsmQuote(ctx.reader, ctx.reserve.psm, 'mint', ctx.amountIn)
}

/** PSM par math runs on 18-dec face value: a reserve amount in its own decimals expressed at
 *  18 decimals. */
export function faceOf(reserveAmount: bigint, reserveDecimals: number): bigint {
  return reserveDecimals >= 18
    ? reserveAmount / 10n ** BigInt(reserveDecimals - 18)
    : reserveAmount * 10n ** BigInt(18 - reserveDecimals)
}

/** 18-dec face value back into a reserve token's own decimals. */
export function unfaceOf(faceAmount: bigint, reserveDecimals: number): bigint {
  return reserveDecimals >= 18
    ? faceAmount * 10n ** BigInt(reserveDecimals - 18)
    : faceAmount / 10n ** BigInt(18 - reserveDecimals)
}

export async function fetchSwapQuote(ctx: SwapQuoteContext, eoa: Hex): Promise<SwapQuoteValue> {
  // The executable quote and the spot the impact row measures it against ride one poll pass
  // (a block may land between the legs; bounded by one RTT, never the page-load age).
  const [poolAmountIn, spotOutPerIn] = await Promise.all([
    poolLegInputOf(ctx),
    readSwapSpotOutPerIn(ctx.reader, ctx.router, ctx.hook, ctx.key, ctx.tokenIn, ctx.decimalsIn, ctx.decimalsOut),
  ])
  const swapParams = {
    zeroForOne: ctx.zeroForOne,
    amountSpecified: -poolAmountIn,
    sqrtPriceLimitX96: limitForDirection(ctx.zeroForOne),
  }
  const referrerHint = ctx.referrerHint
  let quote
  if (referrerHint && ctx.hookLens) {
    try {
      quote = await readSwapQuoteWithReferrer(
        ctx.reader,
        ctx.hookLens,
        ctx.hook,
        ctx.key,
        swapParams,
        eoa,
        referrerHint,
      )
    } catch {
      quote = await readSwapQuote(ctx.reader, ctx.router, ctx.key, swapParams, eoa)
    }
  } else {
    quote = await readSwapQuote(ctx.reader, ctx.router, ctx.key, swapParams, eoa)
  }
  const swapOut = quote.estimatedUserOutputAmount
  // Router fee in POOL-INPUT currency. Exact-in charges the LP leg on the input; when the
  // protocol leg settles on the output it is converted back at this quote's own rate.
  // `estimatedProtocolFeeAmount` is already net of `referralDiscountAmount` (HookLens:178).
  const routerFeePoolIn =
    quote.estimatedLpFeeAmount +
    (quote.protocolFeeOnInput
      ? quote.estimatedProtocolFeeAmount
      : swapOut > 0n
        ? (quote.estimatedProtocolFeeAmount * poolAmountIn) / swapOut
        : 0n)
  // Effective pool fee bps (net of any active referral discount). When the protocol fee settles
  // on the output (`protocolFeeOnInput = false`), the core swap actually exchanges
  // `coreInput = poolAmountIn - estimatedLpFeeAmount` into `coreGrossOutput = swapOut +
  // estimatedProtocolFeeAmount` (OrdinarySwapMath.deriveFinalSettlement:544-558). Converting
  // output-side fees through that true core rate cancels the LP survival factor identically at
  // every fee level (including 50% opening decay), whereas `poolAmountIn / swapOut` inflates
  // output fees by `1 / (1 - totalFee)`.
  let effectiveFeeBps = quote.feeBps
  if (quote.referralDiscountAmount != null && quote.referralDiscountAmount > 0n) {
    if (quote.protocolFeeOnInput) {
      const netFee = quote.estimatedLpFeeAmount + quote.estimatedProtocolFeeAmount
      const grossFee = netFee + quote.referralDiscountAmount
      if (grossFee > 0n) {
        effectiveFeeBps = (quote.feeBps * netFee + grossFee / 2n) / grossFee
      }
    } else {
      const coreInput =
        poolAmountIn > quote.estimatedLpFeeAmount
          ? poolAmountIn - quote.estimatedLpFeeAmount
          : 0n
      const coreGrossOutput = swapOut + quote.estimatedProtocolFeeAmount
      if (coreInput > 0n && coreGrossOutput > 0n) {
        const netProtocolIn = (quote.estimatedProtocolFeeAmount * coreInput) / coreGrossOutput
        const discountIn = (quote.referralDiscountAmount * coreInput) / coreGrossOutput
        const netFee = quote.estimatedLpFeeAmount + netProtocolIn
        const grossFee = netFee + discountIn
        if (grossFee > 0n) {
          effectiveFeeBps = (quote.feeBps * netFee + grossFee / 2n) / grossFee
        }
      }
    }
  }
  const base = {
    feeBps: effectiveFeeBps,
    spotOutPerIn,
    decimalsIn: ctx.decimalsIn,
    decimalsOut: ctx.decimalsOut,
    cardDecimalsIn: ctx.cardDecimalsIn,
    cardDecimalsOut: ctx.cardDecimalsOut,
    amount: ctx.amount,
    key: quoteKeyOf(ctx, eoa),
    at: Date.now(),
  }
  if (!ctx.reserve) return { ...base, out: swapOut }

  // Reserve leg. Two distinct legs with different currencies, so each fee is first expressed
  // in its own currency and then converted into the card's input token for the single row.
  const isBuy = ctx.tokenIn === ctx.reserve.uAsset
  if (isBuy) {
    // Card in = reserve R; PSM mints U = quoteMint(R) uAsset; the pool spends U for memecoin.
    // PSM fee: the face value of R minus what the mint actually delivered.
    const psmFeeFace = faceOf(ctx.amountIn, ctx.reserve.reserveDecimals) - poolAmountIn
    const psmFeeCardIn =
      psmFeeFace > 0n ? unfaceOf(psmFeeFace, ctx.reserve.reserveDecimals) : 0n
    // Router fee is charged on U (uAsset); express it in the reserve the user actually paid.
    const routerFeeCardIn =
      poolAmountIn > 0n ? (routerFeePoolIn * ctx.amountIn) / poolAmountIn : 0n
    return {
      ...base,
      out: swapOut,
      psm: {
        address: ctx.reserve.psm,
        reserveToken: ctx.reserve.reserveToken,
        uAssetAmount: poolAmountIn,
        psmAmountIn: ctx.amountIn,
        psmAmountOut: poolAmountIn,
        feeInInput: routerFeeCardIn + psmFeeCardIn,
      },
    }
  }
  // Card in = memecoin; the pool pays U = swapOut uAsset; PSM redeems it for the reserve.
  const reserveOut = await readPsmQuote(ctx.reader, ctx.reserve.psm, 'redeem', swapOut)
  // PSM fee: the uAsset handed to the PSM minus the face value of what it paid back,
  // converted to memecoin at this quote's own rate.
  const psmFeeFace =
    swapOut > faceOf(reserveOut, ctx.reserve.reserveDecimals)
      ? swapOut - faceOf(reserveOut, ctx.reserve.reserveDecimals)
      : 0n
  const psmFeeCardIn = swapOut > 0n ? (psmFeeFace * poolAmountIn) / swapOut : 0n
  return {
    ...base,
    out: reserveOut,
    psm: {
      address: ctx.reserve.psm,
      reserveToken: ctx.reserve.reserveToken,
      uAssetAmount: swapOut,
      psmAmountIn: swapOut,
      psmAmountOut: reserveOut,
      // The router fee is already charged in memecoin on this direction.
      feeInInput: routerFeePoolIn + psmFeeCardIn,
    },
  }
}

/** Cache-checked quote for an already-resolved context: the click path reuses a young quote
 *  that belongs to this exact request, otherwise it re-reads. */
export async function quoteForContext(
  ctx: SwapQuoteContext,
  eoa: Hex,
): Promise<SwapQuoteValue> {
  const expected = quoteKeyOf(ctx, eoa)
  const cached = quoteCache
  if (cached && cached.key === expected && Date.now() - cached.at <= QUOTE_TTL_MS) {
    return cached
  }
  const next = await fetchSwapQuote(ctx, eoa)
  quoteCache = next
  return next
}

export type SwapLiveQuoteInput = {
  active: boolean
  eoa: Hex | null
  chainId: number | null
  verseId: string | null
  direction: SwapDirection
  /** Selected meme-leg row — part of the quote identity: a leg switch quotes immediately */
  memeTokenId: MemeTokenId
  /** The verse's raise uAsset symbol (locates the PSM instance); null = unresolved —
   *  PSM-keyed lookups miss and the quote fails closed */
  uAssetSymbol: string | null
  /** Selected stable-side token — part of the quote identity too */
  stableToken: { kind: 'uasset' } | { kind: 'reserve'; address: Hex }
  amount: string
}

export type SwapLiveQuote = {
  /** The latest attempt for the current request errored — the card falls back to the
   *  reference conversion until a retry succeeds */
  failed: boolean
  value: SwapQuoteValue | null
}

export function useSwapLiveQuote(input: SwapLiveQuoteInput): SwapLiveQuote {
  // A fetched quote carries the request identity that produced it and is rendered only while
  // the card still asks for that request: an identity switch is a pending state, never the
  // previous pair's settled numbers. The card keeps its own amount check for the debounce
  // window (the amount is not part of the identity key).
  const [loaded, setLoaded] = useState<{ identity: string; value: SwapQuoteValue } | null>(null)
  const [failed, setFailed] = useState(false)
  // Latest-probe-wins: a slow fetch for a superseded request must not overwrite a newer one.
  const seq = useRef(0)

  const parsed = Number(input.amount)
  const amountValid = Number.isFinite(parsed) && parsed > 0
  const armed =
    input.active &&
    input.eoa != null &&
    input.chainId != null &&
    input.verseId != null &&
    amountValid

  // Debounce only the amount; identity/pair changes quote immediately (the identity key
  // resyncs the debounced value so a direction flip never waits out the timer).
  const stableKey =
    input.stableToken.kind === 'uasset' ? 'uasset' : input.stableToken.address.toLowerCase()
  const identityKey = `${input.eoa ?? ''}|${input.chainId ?? ''}|${input.verseId ?? ''}|${input.direction}|${input.memeTokenId}|${stableKey}`
  const [debouncedAmount, setDebouncedAmount] = useState(input.amount)
  const prevIdentity = useRef(identityKey)
  useEffect(() => {
    if (prevIdentity.current !== identityKey) {
      prevIdentity.current = identityKey
      setDebouncedAmount(input.amount)
      // Drop the stored quote on an identity switch: coming back to an already quoted
      // identity must not resurrect an old settled value (a same-identity refresh keeps it).
      setLoaded(null)
      return
    }
    if (input.amount === debouncedAmount) return
    const id = setTimeout(() => setDebouncedAmount(input.amount), QUOTE_DEBOUNCE_MS)
    return () => clearTimeout(id)
  }, [identityKey, input.amount, debouncedAmount])

  useEffect(() => {
    const { eoa, chainId, verseId, direction, memeTokenId, stableToken, uAssetSymbol } = input
    if (!armed || eoa == null || chainId == null || verseId == null) {
      seq.current += 1
      setLoaded(null)
      setFailed(false)
      return
    }
    let cancelled = false
    const run = ++seq.current
    const load = async () => {
      setFailed(false)
      try {
        const ctx = await resolveSwapQuoteContext({
          eoa,
          chainId,
          verseId,
          direction,
          memeTokenId,
          uAssetSymbol,
          stableToken,
          amount: debouncedAmount,
        })
        if (run !== seq.current || cancelled) return
        // A resolvable-to-null context (deployment drift: PSM binding, router, token leg) cannot
        // be quoted at all — surface it as unavailable instead of leaving the spinner running.
        if (!ctx) {
          setLoaded(null)
          setFailed(true)
          return
        }
        const next = await fetchSwapQuote(ctx, eoa)
        // Only the winning run may seed the shared cache the click path reads: a superseded
        // fetch landing late must not replace the newer request's quote.
        if (run !== seq.current || cancelled) return
        quoteCache = next
        setLoaded({ identity: identityKey, value: next })
      } catch (error) {
        // Dev-only: the card collapses every quote failure into one state, so the cause
        // (revert vs provider error vs session walk) must stay visible somewhere.
        if (process.env.NODE_ENV !== 'production') {
          console.error('[swap] quote failed', error)
        }
        // A same-amount quote already on screen stays: it came from the chain for this exact
        // request (identity + amount matched) and the click path re-validates key and TTL, so a
        // transient refresh failure must not blank a usable card. Only a failure for a
        // different amount drops the stored value.
        if (run === seq.current && !cancelled) {
          setFailed(true)
          setLoaded((prev) =>
            prev != null && prev.identity === identityKey && prev.value.amount === debouncedAmount
              ? prev
              : null,
          )
        }
      }
    }
    const stop = startLivePolling({ intervalMs: QUOTE_REFRESH_MS, task: load })
    return () => {
      cancelled = true
      seq.current += 1
      stop()
    }
  }, [
    armed,
    input.eoa,
    input.chainId,
    input.verseId,
    input.direction,
    input.memeTokenId,
    // The stable-side selection is part of the quote identity: declaring it (as the scalar
    // projection, since the token object is rebuilt every render) re-runs this effect on a
    // uAsset↔reserve switch — the debounced-amount resync alone bails out on an unchanged amount.
    stableKey,
    // Stamped onto the fetched value so a stale value cannot render under a new identity.
    identityKey,
    input.uAssetSymbol,
    debouncedAmount,
  ])

  const value = loaded != null && loaded.identity === identityKey ? loaded.value : null
  return { failed, value }
}

/** Linear reference TOTAL for a quote: per-unit pool spot × display input amount — the
 *  Uniswap `midPrice.quote(inputAmount)` shape. Both sides of priceImpactOf are totals;
 *  mixing the per-unit spot with the total output only works at input = 1. A null spot or a
 *  non-positive/NaN amount flows through as null (priceImpactOf degrades to its null slot). */
export function spotReferenceOf(spotOutPerIn: number | null, amountDisplay: number): number | null {
  if (!(spotOutPerIn != null && spotOutPerIn > 0) || !(amountDisplay > 0)) return null
  return spotOutPerIn * amountDisplay
}

/** Price impact, Uniswap convention: the executable quote's shortfall against the pool spot
 *  read in the SAME pass as the quote (1 − actual/reference), minus the swap fee so the row
 *  carries pure price-movement cost and the fee stays a separate row. Clamped at 0 — a quote
 *  above the reference is upside, not negative impact. null = not computable (a null
 *  reference — unreadable spot or amount — flows through as null). */
export function priceImpactOf(referenceOut: number | null, actualOut: number, feeBps: bigint): number | null {
  if (referenceOut == null || !(referenceOut > 0) || !(actualOut > 0)) return null
  const impact = 1 - actualOut / referenceOut - Number(feeBps) / 10_000
  return impact > 0 ? impact : 0
}

export const IMPACT_WARNING = 0.05
export const IMPACT_DANGER = 0.2

/** Warning tier ≥5%, danger tier ≥20% (the danger tier disables the CTA outright; 20% is a
 *  user-set bound, looser than Uniswap's BLOCKED_PRICE_IMPACT_NON_EXPERT at 15%). */
export function impactTone(impact: number | null): 'warning' | 'danger' | null {
  if (impact == null) return null
  if (impact >= IMPACT_DANGER) return 'danger'
  if (impact >= IMPACT_WARNING) return 'warning'
  return null
}

/** minOut = out × (1 − slippage), floored to whole units — the same shape the spec's
 *  amountOutMinimum carries. Delegates to the shared rounding so no second formula drifts. */
export function minOutOf(out: bigint, slippageBps: number): bigint {
  return slipDown(out, slippageBps)
}

/** Display number of raw token units. */
export function toDisplay(raw: bigint, decimals: number): number {
  return Number(formatUnits(raw, decimals))
}

/** The quote's output in CARD units. A reserve sell quotes `out` in the reserve token's own
 *  decimals, so formatting it with the pool leg's `decimalsOut` would scale it by the decimal
 *  difference (6-dec reserve vs 18-dec uAsset: ~1e-12). */
export function cardOutOf(quote: Pick<SwapQuoteValue, 'out' | 'cardDecimalsOut'>): number {
  return toDisplay(quote.out, quote.cardDecimalsOut)
}
