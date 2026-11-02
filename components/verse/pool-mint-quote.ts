'use client'

/**
 * Live Mint POL quote: the main pool's required uAsset/memecoin for one reference POL.
 * The page's `price` is a snapshot; the launcher quotes the exact composition at execution,
 * so the form derives its POL output and linked amount from the same live quote.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Hex } from 'viem'

import { useActiveEip1193Provider } from '@/lib/web3/active-provider'

import { readLiquidityQuote } from '../global/execution-reads'
import { useAccountCenter } from '../global/use-account-center'
import { getTokenDecimals, getVerseSession } from '../global/write-session'

const REFRESH_MS = 10_000

export type PoolMintQuote = {
  /** Router-required uAsset / memecoin for `reference` LP. */
  quotedUAsset: bigint
  quotedMemecoin: bigint
  /** Reference liquidity (1 POL raw units): the amounts are linear in it. */
  reference: bigint
  /** uAsset per 1 memecoin at the pool's current composition. */
  ratio: number
  polDecimals: number
}

export function usePoolMintQuote({
  verseId,
  enabled,
}: {
  verseId: string | null
  enabled: boolean
}) {
  const center = useAccountCenter()
  const provider = useActiveEip1193Provider()
  const [quote, setQuote] = useState<PoolMintQuote | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const staticRef = useRef<{
    key: string
    reader: Awaited<ReturnType<typeof getVerseSession>>['reader']
    router: Hex
    uAsset: Hex
    memecoin: Hex
    polDecimals: number
  } | null>(null)
  const seq = useRef(0)

  const read = useCallback(async (): Promise<PoolMintQuote | null> => {
    const eoa = center.address as Hex | null
    const chainId = center.chainId
    if (!provider || !eoa || chainId == null || verseId == null) return null
    const key = `${chainId}:${eoa.toLowerCase()}:${verseId}`
    let stat = staticRef.current?.key === key ? staticRef.current : null
    if (stat == null) {
      const session = await getVerseSession({
        provider,
        chains: [chainId],
        eoa,
        verseId: BigInt(verseId),
      })
      const router = session.contracts.MemeverseSwapRouter as Hex | undefined
      if (!router) return null
      const reader = session.reader
      const [uAsset, memecoin, polDecimals] = await Promise.all([
        Promise.resolve(session.verse.uAsset),
        Promise.resolve(session.verse.memecoin),
        getTokenDecimals(reader, chainId, session.verse.pol),
      ])
      stat = { key, reader, router, uAsset, memecoin, polDecimals }
      staticRef.current = stat
    }
    const reference = 10n ** BigInt(stat.polDecimals)
    const { amountA, amountB } = await readLiquidityQuote(
      stat.reader,
      stat.router,
      stat.uAsset,
      stat.memecoin,
      reference,
    )
    if (amountA <= 0n || amountB <= 0n) return null
    return {
      quotedUAsset: amountA,
      quotedMemecoin: amountB,
      reference,
      ratio: Number(amountA) / Number(amountB),
      polDecimals: stat.polDecimals,
    }
  }, [center.address, center.chainId, provider, verseId])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const load = async () => {
      const id = ++seq.current
      setPending(true)
      try {
        const next = await read()
        if (cancelled || id !== seq.current) return
        setQuote(next)
        setFailed(next == null)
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
  }, [enabled, read])

  return { quote, pending, failed, read }
}
