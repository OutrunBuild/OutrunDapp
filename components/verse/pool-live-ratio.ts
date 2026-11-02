'use client'

/**
 * Live pool ratio for the Add Liquidity form. The page data carries the reference ratio
 * (SSR sample / last indexer snapshot); that snapshot drifts, and the router settles at the
 * pool's CURRENT ratio. Wiring the live ratio into the form keeps the displayed rate, the
 * linked amount and the LP estimate on the same number the click will use.
 *
 * Read once on open, then every 10s while the form is open (hidden tabs skip). The click
 * path calls `readRatio()` for a fresh value; a failed/empty-pool read leaves the caller on
 * its reference ratio.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Hex } from 'viem'

import { useActiveEip1193Provider } from '@/lib/web3/active-provider'

import { readLiquidityQuote, resolvePoolTokens } from '../global/execution-reads'
import { getVerseSession } from '../global/write-session'
import { useAccountCenter } from '../global/use-account-center'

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
  enabled,
}: {
  poolId: string
  verseId: string | null
  enabled: boolean
}): PoolLiveRatio {
  const center = useAccountCenter()
  const provider = useActiveEip1193Provider()
  const [ratio, setRatio] = useState<number | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const seq = useRef(0)

  const readRatio = useCallback(async (): Promise<number | null> => {
    const eoa = center.address as Hex | null
    const chainId = center.chainId
    if (!provider || !eoa || chainId == null || verseId == null) return null
    const session = await getVerseSession({
      provider,
      chains: [chainId],
      eoa,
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
  }, [center.address, center.chainId, poolId, provider, verseId])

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
