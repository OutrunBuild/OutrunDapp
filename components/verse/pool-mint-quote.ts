'use client'

/**
 * Live Mint POL quote: the main pool's required uAsset/memecoin for one reference POL.
 * The page's `price` is a snapshot; the launcher quotes the exact composition at execution,
 * so the form derives its POL output and linked amount from the same live quote.
 * Rides the chain-scoped browser RPC — the view chain's quote is a wallet-independent read.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Hex } from 'viem'

import { readLiquidityQuote, resolveBrowserVerseSession } from '@/lib/web3/execution-reads'
import { getTokenDecimals } from '../global/write-session'
import { startLivePolling } from './live-poll'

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
  chainId,
  enabled,
}: {
  verseId: string | null
  /** The page's view chain (execution chain) — the pool lives on its view chain */
  chainId: number | null
  enabled: boolean
}) {
  // Keyed by the read scope: a chain/verse switch must not expose the previous pool's quote
  // while the new read is in flight.
  const scopeKey = `${chainId}:${verseId}`
  const [quoteState, setQuoteState] = useState<{ key: string; quote: PoolMintQuote | null } | null>(
    null,
  )
  const staticRef = useRef<{
    key: string
    reader: Awaited<ReturnType<typeof resolveBrowserVerseSession>>['reader']
    router: Hex
    uAsset: Hex
    memecoin: Hex
    polDecimals: number
  } | null>(null)
  const seq = useRef(0)

  const read = useCallback(async (): Promise<PoolMintQuote | null> => {
    if (chainId == null || verseId == null) return null
    const key = `${chainId}:${verseId}`
    let stat = staticRef.current?.key === key ? staticRef.current : null
    if (stat == null) {
      const session = await resolveBrowserVerseSession({
        chainId,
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
  }, [chainId, verseId])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const key = scopeKey
    const load = async (): Promise<void> => {
      const id = ++seq.current
      try {
        const next = await read()
        if (cancelled || id !== seq.current) return
        setQuoteState({ key, quote: next })
      } catch {
        // A failed poll clears the quote: the dialog falls back to the page price.
        if (!cancelled && id === seq.current) setQuoteState({ key, quote: null })
      }
    }
    const stop = startLivePolling({ intervalMs: REFRESH_MS, task: load })
    return () => {
      cancelled = true
      stop()
    }
  }, [enabled, read, scopeKey])

  const quote = quoteState != null && quoteState.key === scopeKey ? quoteState.quote : null
  return { quote }
}
