'use client'

/**
 * Live pool ratio for the Add Liquidity form. The page data carries the reference ratio
 * (SSR sample / last indexer snapshot); that snapshot drifts, and the router settles at the
 * pool's CURRENT ratio. Wiring the live ratio into the form keeps the displayed rate, the
 * linked amount and the LP estimate on the same number the click will use.
 *
 * Read once on open, then every 10s while the form is open (hidden tabs skip). A
 * failed/empty-pool read leaves the caller on its reference ratio. Rides the chain-scoped
 * browser RPC — the view chain's pool price is a wallet-independent read.
 */
import { useCallback, useEffect, useState } from 'react'

import { readLiquidityQuote, resolvePoolTokens } from '@/lib/web3/execution-reads'
import { startLivePolling } from './live-poll'
import { resolveVerseRouterSession } from './verse-safe-a-router-session'

const REFRESH_MS = 10_000
/** Reference liquidity for the ratio quote: the amounts are linear in liquidity, so a
 *  small unit keeps rounding noise negligible. */
const REFERENCE_LIQUIDITY = 10n ** 18n

export type PoolLiveRatio = {
  /** Quote units per one base unit at the pool's current price; null until a read lands. */
  ratio: number | null
  pending: boolean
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
  // Keyed by the read scope: a chain/verse/pool switch must not expose the previous pool's
  // ratio while the new read is in flight.
  const scopeKey = `${chainId ?? 'none'}:${verseId ?? 'none'}:${poolId}`
  const [ratioState, setRatioState] = useState<{ key: string; ratio: number | null } | null>(null)
  const [pending, setPending] = useState(false)

  const readRatio = useCallback(async (): Promise<number | null> => {
    if (chainId == null || verseId == null) return null
    const resolved = await resolveVerseRouterSession(chainId, BigInt(verseId))
    if (!resolved) return null
    const { session, router } = resolved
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
    const key = scopeKey
    const load = async (): Promise<void> => {
      setPending(true)
      try {
        const next = await readRatio()
        if (cancelled) return
        setRatioState({ key, ratio: next })
      } catch {
        // A failed poll clears the ratio: the form falls back to its reference ratio.
        if (!cancelled) setRatioState({ key, ratio: null })
      } finally {
        if (!cancelled) setPending(false)
      }
    }
    const stop = startLivePolling({ intervalMs: REFRESH_MS, task: load })
    return () => {
      cancelled = true
      stop()
    }
  }, [enabled, readRatio, scopeKey])

  const ratio = ratioState != null && ratioState.key === scopeKey ? ratioState.ratio : null
  // A scope switch starts a fresh read: treat its in-flight window as pending before the
  // effect runs, so the consumer does not briefly fall back to the reference ratio.
  const scopePending = enabled && (ratioState == null || ratioState.key !== scopeKey)
  return { ratio, pending: pending || scopePending }
}
