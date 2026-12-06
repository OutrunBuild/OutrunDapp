'use client'

/**
 * Live pool ratio for the Add Liquidity form. The page data carries the reference ratio
 * (SSR sample / last indexer snapshot); that snapshot drifts, and the router settles at the
 * pool's CURRENT ratio. Wiring the live ratio into the form keeps the displayed rate, the
 * linked amount and the LP estimate on the same number the click will use.
 *
 * Read once on open, then every 10s while the form is open (hidden tabs skip). The click
 * path calls `readRatio()` for a fresh value; a failed/empty-pool read leaves the caller on
 * its reference ratio. Rides the chain-scoped browser RPC — the view chain's pool price is
 * a wallet-independent read.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Hex } from 'viem'

import {
  readLiquidityQuote,
  resolveBrowserVerseSession,
  resolvePoolTokens,
} from '@/lib/web3/execution-reads'

const REFRESH_MS = 10_000
/** Reference liquidity for the ratio quote: the amounts are linear in liquidity, so a
 *  small unit keeps rounding noise negligible. */
const REFERENCE_LIQUIDITY = 10n ** 18n

export type PoolLiveRatio = {
  /** Quote units per one base unit at the pool's current price; null until a read lands. */
  ratio: number | null
  pending: boolean
  failed: boolean
  /** Fresh read for the click path (throws when the pool cannot quote). */
  readRatio: () => Promise<number | null>
}

export function usePoolLiveRatio({
  poolId,
  verseId,
  chainId,
  enabled,
}: {
  poolId: string
  verseId: string | null
  /** The page's view chain (execution chain) — the pool lives on its view chain */
  chainId: number | null
  enabled: boolean
}): PoolLiveRatio {
  const [ratio, setRatio] = useState<number | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const seq = useRef(0)

  const readRatio = useCallback(async (): Promise<number | null> => {
    if (chainId == null || verseId == null) return null
    const session = await resolveBrowserVerseSession({
      chainId,
      verseId: BigInt(verseId),
    })
    const router = session.contracts.MemeverseSwapRouter as Hex | undefined
    if (!router) return null
    const { base, quote } = await resolvePoolTokens(
      session.reader,
      session,
      poolId,
      BigInt(verseId),
    )
    const { amountA, amountB } = await readLiquidityQuote(
      session.reader,
      router,
      base,
      quote,
      REFERENCE_LIQUIDITY,
    )
    if (amountA <= 0n) return null
    return Number(amountB) / Number(amountA)
  }, [chainId, poolId, verseId])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const load = async () => {
      const id = ++seq.current
      setPending(true)
      try {
        const next = await readRatio()
        if (cancelled || id !== seq.current) return
        if (next == null) {
          setFailed(true)
          return
        }
        setRatio(next)
        setFailed(false)
      } catch {
        if (!cancelled && id === seq.current) setFailed(true)
      } finally {
        if (!cancelled && id === seq.current) setPending(false)
      }
    }
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, REFRESH_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [enabled, readRatio])

  return { ratio, pending, failed, readRatio }
}
