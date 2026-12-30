'use client'

/**
 * Live dual-asset Flash Swap quote. The YT amount is what the user types; the
 * user's slippage is applied exactly once, to the amount they actually pay (buy) or receive
 * (sell), and the other leg's amount is the exact quote at that slipped size.
 *
 * uAsset mode chains three `quoteSwap` reads: the flash leg, the wrapper at the base size
 * (to learn the user's pre-slippage amount), then the wrapper at the slipped size (to learn
 * the exact requirement the signed batch carries). POL mode reads the flash leg only.
 *
 * Cadence: 400ms debounce on typed amount/slippage, 10s refresh while open (hidden tabs
 * skip), latest-wins. There is no sample fallback: a leg that cannot be quoted leaves the
 * caller with `quote = null`.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Hex } from 'viem'

import { splitterAbi } from '@/lib/web3/abis/splitter'
import { slipDown, slipUp, toBaseUnits } from '@/lib/web3/base-units'
import {
  assembleFlashQuote,
  flashBuyCost,
  flashSellOut,
  type FlashAsset,
  type FlashMode,
  type FlashQuote,
} from '@/lib/web3/flash-route'
import { limitForDirection, type PoolKey } from '@/lib/web3/session-actions'

import {
  peekStaticCall,
  readPoolKey,
  readSwapQuote,
  rememberStaticCall,
  type ContractReader,
} from '@/lib/web3/execution-reads'
import { useAccountCenter } from '../global/use-account-center'
import { getTokenDecimals } from '../global/write-session'
import { resolveBrowserVerseSession } from '@/lib/web3/execution-reads'
import { startLivePolling } from './live-poll'

const REFRESH_MS = 10_000
const DEBOUNCE_MS = 400
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

/** Pool keys are deployment constants; one read per reader+pair serves the 10s poll and click. */
const poolKeyCache = new WeakMap<ContractReader, Map<string, PoolKey>>()

async function cachedReadPoolKey(
  reader: ContractReader,
  router: Hex,
  tokenA: Hex,
  tokenB: Hex,
): Promise<PoolKey> {
  let byPair = poolKeyCache.get(reader)
  if (!byPair) {
    byPair = new Map()
    poolKeyCache.set(reader, byPair)
  }
  const key = `${router.toLowerCase()}:${tokenA.toLowerCase()}:${tokenB.toLowerCase()}`
  const hit = byPair.get(key)
  if (hit) return hit
  const value = await readPoolKey(reader, router, tokenA, tokenB)
  byPair.set(key, value)
  return value
}

export type FlashQuoteRead = {
  quote: FlashQuote | null
  /** POL/uAsset pool key (uAsset mode only) — the call builder needs the same key. */
  wrapperKey: PoolKey | null
}

type FlashTokens = { pt: Hex; yt: Hex; pol: Hex; uAsset: Hex }
type FlashDecimals = { yt: number; pol: number; uAsset: number }

/**
 * Read the route quote through the main router. Exported for unit tests.
 *
 * `trader` is the executing account: it is the hook's dynamic-fee key and the payer/recipient
 * of both legs, so quote and execution must pass the same address.
 */
export async function readFlashQuote(input: {
  reader: ContractReader
  router: Hex
  verseId: bigint
  mode: FlashMode
  asset: FlashAsset
  ytAmount: bigint
  slippageBps: number
  eoa: Hex
  tokens: FlashTokens
}): Promise<FlashQuoteRead> {
  const { reader, router, mode, asset, ytAmount, slippageBps, eoa, tokens } = input
  if (ytAmount <= 0n) return { quote: null, wrapperKey: null }

  const ptIsCurrency0 = tokens.pt.toLowerCase() < tokens.pol.toLowerCase()
  const uAssetIsCurrency0 = tokens.uAsset.toLowerCase() < tokens.pol.toLowerCase()

  const [ptPolKey, wrapperKey] = await Promise.all([
    cachedReadPoolKey(reader, router, tokens.pt, tokens.pol),
    asset === 'uasset'
      ? cachedReadPoolKey(reader, router, tokens.pol, tokens.uAsset)
      : Promise.resolve(null),
  ])

  const flashZeroForOne = mode === 'buy' ? ptIsCurrency0 : !ptIsCurrency0
  const flash = await readSwapQuote(
    reader,
    router,
    ptPolKey,
    {
      zeroForOne: flashZeroForOne,
      amountSpecified: mode === 'buy' ? -ytAmount : ytAmount,
      sqrtPriceLimitX96: limitForDirection(flashZeroForOne),
    },
    eoa,
  )

  if (asset === 'pol') {
    const quote = assembleFlashQuote({
      mode,
      asset,
      ytAmount,
      slippageBps,
      flash,
      flashZeroForOne,
    })
    return { quote, wrapperKey: null }
  }

  const wrapperZeroForOne = mode === 'buy' ? uAssetIsCurrency0 : !uAssetIsCurrency0
  const wrapperParams = (amountSpecified: bigint) => ({
    zeroForOne: wrapperZeroForOne,
    amountSpecified,
    sqrtPriceLimitX96: limitForDirection(wrapperZeroForOne),
  })

  if (mode === 'buy') {
    const cost = flashBuyCost({ ytAmount, polOut: flash.estimatedUserOutputAmount })
    if (cost === 0n) return { quote: null, wrapperKey }
    // Base: what C POL costs in uAsset (exact-out at the flash's own cost).
    const costQuote = await readSwapQuote(reader, router, wrapperKey!, wrapperParams(cost), eoa)
    const uAssetIn = costQuote.estimatedUserInputAmount
    if (uAssetIn === 0n) return { quote: null, wrapperKey }
    const uAssetMax = slipUp(uAssetIn, slippageBps)
    if (uAssetMax === 0n) return { quote: null, wrapperKey }
    // Slipped size: the POL that budget buys — the flash's signed cap.
    const budgetQuote = await readSwapQuote(reader, router, wrapperKey!, wrapperParams(-uAssetMax), eoa)
    const quote = assembleFlashQuote({
      mode,
      asset,
      ytAmount,
      slippageBps,
      flash,
      wrapperBase: uAssetIn,
      wrapper: budgetQuote,
      flashZeroForOne,
      wrapperZeroForOne,
    })
    return { quote, wrapperKey }
  }

  const polOut = flashSellOut({ ytAmount, polIn: flash.estimatedUserInputAmount })
  if (polOut === 0n) return { quote: null, wrapperKey }
  // Base: what O POL yields in uAsset.
  const outQuote = await readSwapQuote(reader, router, wrapperKey!, wrapperParams(-polOut), eoa)
  const uAssetOut = outQuote.estimatedUserOutputAmount
  if (uAssetOut === 0n) return { quote: null, wrapperKey }
  const uAssetMin = slipDown(uAssetOut, slippageBps)
  if (uAssetMin === 0n) return { quote: null, wrapperKey }
  // Slipped size: the POL needed to buy that uAsset — the flash's signed floor and the
  // wrapper's exact-out budget (both must be the same number).
  const reqQuote = await readSwapQuote(reader, router, wrapperKey!, wrapperParams(uAssetMin), eoa)
  const quote = assembleFlashQuote({
    mode,
    asset,
    ytAmount,
    slippageBps,
    flash,
    wrapperBase: uAssetOut,
      wrapper: reqQuote,
    flashZeroForOne,
    wrapperZeroForOne,
  })
  return { quote, wrapperKey }
  }

type FlashStatic = {
  key: string
  reader: ContractReader
  router: Hex
  splitter: Hex
  tokens: FlashTokens
  decimals: FlashDecimals
}

export type FlashQuoteState = {
  quote: FlashQuote | null
  wrapperKey: PoolKey | null
  /** Decimals of the three legs (resolved with the session); null until the first read. */
  decimals: FlashDecimals | null
  /** Canonical addresses the quote was priced with; the call builder reuses them. */
  tokens: FlashTokens | null
  pending: boolean
  failed: boolean
  /** Fresh read for the click path, using the current input identity. */
  read: () => Promise<FlashQuote | null>
}

export function useFlashQuote({
  verseId,
  chainId,
  mode,
  asset,
  ytAmount,
  slippageBps,
  enabled,
}: {
  verseId: string | null
  /** The page's view chain (execution chain) — the flash legs live on its view chain */
  chainId: number | null
  mode: FlashMode
  asset: FlashAsset
  ytAmount: string
  slippageBps: number
  enabled: boolean
}): FlashQuoteState {
  const center = useAccountCenter()
  const [quote, setQuote] = useState<FlashQuote | null>(null)
  const [wrapperKey, setWrapperKey] = useState<PoolKey | null>(null)
  const [decimals, setDecimals] = useState<FlashDecimals | null>(null)
  const [tokens, setTokens] = useState<FlashTokens | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const staticRef = useRef<FlashStatic | null>(null)
  const seq = useRef(0)

  const resolveStatic = useCallback(async (): Promise<FlashStatic | null> => {
    const eoa = center.address as Hex | null
    if (chainId == null || !eoa || verseId == null) return null
    const key = `${chainId}:${verseId}`
    const cached = staticRef.current?.key === key ? staticRef.current : null
    if (cached) return cached
    const session = await resolveBrowserVerseSession({
      chainId,
      verseId: BigInt(verseId),
    })
    const router = session.contracts.MemeverseSwapRouter as Hex | undefined
    const splitter = session.contracts.POLSplitter as Hex | undefined
    if (!router || !splitter) return null
    const ptYtPolCall = {
      address: splitter,
      abi: splitterAbi,
      functionName: 'getPTAndYTAndPOL',
      args: [BigInt(verseId)],
    }
    const cachedTrio = peekStaticCall<[Hex, Hex, Hex]>(chainId, ptYtPolCall)
    const raw = (cachedTrio ?? (await session.reader.read(ptYtPolCall))) as unknown
    const tuple = Array.isArray(raw) ? raw : Object.values(raw as Record<string, unknown>)
    const [pt, yt, pol] = tuple.map((value) => value as Hex)
    if (!pt || !yt || !pol) return null
    if (
      !cachedTrio &&
      pt.toLowerCase() !== ZERO_ADDRESS &&
      yt.toLowerCase() !== ZERO_ADDRESS &&
      pol.toLowerCase() !== ZERO_ADDRESS
    ) {
      rememberStaticCall(chainId, ptYtPolCall, [pt, yt, pol] as [Hex, Hex, Hex])
    }
    const [ytDecimals, polDecimals, uAssetDecimals] = await Promise.all([
      getTokenDecimals(session.reader, chainId, yt),
      getTokenDecimals(session.reader, chainId, pol),
      getTokenDecimals(session.reader, chainId, session.verse.uAsset),
    ])
    const stat: FlashStatic = {
      key,
      reader: session.reader,
      router,
      splitter,
      tokens: { pt, yt, pol, uAsset: session.verse.uAsset },
      decimals: {
        yt: ytDecimals,
        pol: polDecimals,
        uAsset: uAssetDecimals,
      },
    }
    staticRef.current = stat
    return stat
  }, [center.address, chainId, verseId])

  const readFull = useCallback(async (): Promise<
    (FlashQuoteRead & { decimals: FlashDecimals; tokens: FlashTokens }) | null
  > => {
    const stat = await resolveStatic()
    if (stat == null || verseId == null) return null
    const parsed = toBaseUnits(ytAmount, stat.decimals.yt)
    if (parsed <= 0n) return null
    const result = await readFlashQuote({
      reader: stat.reader,
      router: stat.router,
      verseId: BigInt(verseId),
      mode,
      asset,
      ytAmount: parsed,
      slippageBps,
      eoa: center.address as Hex,
      tokens: stat.tokens,
    })
    return { ...result, decimals: stat.decimals, tokens: stat.tokens }
  }, [asset, center.address, mode, resolveStatic, slippageBps, verseId, ytAmount])

  const read = useCallback(async (): Promise<FlashQuote | null> => {
    const result = await readFull()
    return result?.quote ?? null
  }, [readFull])

  useEffect(() => {
    if (!enabled || ytAmount.trim() === '') {
      setQuote(null)
      setWrapperKey(null)
      setFailed(false)
      setPending(false)
      return
    }
    let cancelled = false
    setPending(true)
    const load = async (): Promise<void> => {
      if (cancelled) return
      const id = ++seq.current
      try {
        const next = await readFull()
        if (cancelled || id !== seq.current) return
        setQuote(next?.quote ?? null)
        setWrapperKey(next?.wrapperKey ?? null)
        if (next != null) {
          setDecimals(next.decimals)
          setTokens(next.tokens)
        }
        // A missing quote is a state, not an error: the CTA stays closed either way.
        setFailed(false)
      } catch {
        if (cancelled || id !== seq.current) return
        setQuote(null)
        setWrapperKey(null)
        setFailed(true)
      } finally {
        if (!cancelled && id === seq.current) setPending(false)
      }
    }
    const stop = startLivePolling({ intervalMs: REFRESH_MS, initialDelayMs: DEBOUNCE_MS, task: load })
    return () => {
      cancelled = true
      stop()
    }
  }, [enabled, readFull, ytAmount])

  return { quote, wrapperKey, decimals, tokens, pending, failed, read }
}
