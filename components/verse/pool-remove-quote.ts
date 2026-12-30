'use client'

/**
 * Live Remove Liquidity quote: the router's current base/quote out for the typed LP amount.
 * The page data's lpPerQuote / reference ratio are snapshots; the router settles at the
 * pool's current state, so the form displays (and the confirm repeats) the same amount the
 * click will burn for. Rides the chain-scoped browser RPC — the view chain's quote is a
 * wallet-independent read.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Hex } from 'viem'

import { swapRouterAbi } from '@/lib/web3/abis/swap-router'
import { toBaseUnits } from '@/lib/web3/base-units'

import {
  readLiquidityQuote,
  readStaticCall,
  resolvePoolTokens,
  type ContractReader,
} from '@/lib/web3/execution-reads'
import { getTokenDecimals } from '../global/write-session'
import { resolveVerseRouterSession } from './verse-safe-a-router-session'

const REFRESH_DEBOUNCE_MS = 400

export type PoolRemoveQuote = {
  base: number
  quote: number
  ratio: number
}

type RemoveStatic = {
  key: string
  reader: ContractReader
  router: Hex
  base: Hex
  quote: Hex
  /** LP units for the typed amount. The main pool is 1:1 with POL, so its amount is read
   *  in POL decimals; the other pools use the LP token's own decimals. */
  lpDecimals: number
  baseDecimals: number
  quoteDecimals: number
}

export function usePoolRemoveQuote({
  poolId,
  verseId,
  chainId,
  lpAmount,
  enabled,
}: {
  poolId: string
  verseId: string | null
  /** The page's view chain (execution chain) — the pool lives on its view chain */
  chainId: number | null
  lpAmount: string
  enabled: boolean
}) {
  const [entry, setEntry] = useState<{ key: string; value: PoolRemoveQuote } | null>(null)
  const staticRef = useRef<RemoveStatic | null>(null)
  const seq = useRef(0)

  const read = useCallback(
    async (amount: string): Promise<PoolRemoveQuote | null> => {
      if (chainId == null || verseId == null) return null
      const key = `${chainId}:${verseId}:${poolId}`
      let stat = staticRef.current?.key === key ? staticRef.current : null
      if (stat == null) {
        const resolved = await resolveVerseRouterSession(chainId, BigInt(verseId))
        if (!resolved) return null
        const { session, router } = resolved
        const reader = session.reader
        const { base, quote } = await resolvePoolTokens(
          reader,
          session,
          poolId,
          BigInt(verseId),
        )
        // Main pool: the removed amount is POL, 1:1 with LP. Auxiliary pools: the burn
        // amount is the LP token, so its decimals come from the token itself.
        let lpDecimals: number
        if (poolId === 'main') {
          lpDecimals = await getTokenDecimals(reader, chainId, session.verse.pol)
        } else {
          // A pool pair's LP token is a deployment constant: the live quote's read warms the
          // same cache the submit path uses, so the click never re-reads it.
          const lpToken = await readStaticCall<Hex>(reader, chainId, {
            address: router,
            abi: swapRouterAbi,
            functionName: 'lpToken',
            args: [base, quote],
          })
          lpDecimals = await getTokenDecimals(reader, chainId, lpToken)
        }
        const [baseDecimals, quoteDecimals] = await Promise.all([
          getTokenDecimals(reader, chainId, base),
          getTokenDecimals(reader, chainId, quote),
        ])
        stat = { key, reader, router, base, quote, lpDecimals, baseDecimals, quoteDecimals }
        staticRef.current = stat
      }
      const liquidity = toBaseUnits(amount, stat.lpDecimals)
      if (liquidity <= 0n) return null
      const { amountA, amountB } = await readLiquidityQuote(
        stat.reader,
        stat.router,
        stat.base,
        stat.quote,
        liquidity,
      )
      if (amountA <= 0n) return null
      return {
        base: Number(amountA) / 10 ** stat.baseDecimals,
        quote: Number(amountB) / 10 ** stat.quoteDecimals,
        ratio: Number(amountB) / Number(amountA),
      }
    },
    [chainId, poolId, verseId],
  )

  const quoteKey = `${chainId ?? ''}:${verseId ?? ''}:${poolId}:${lpAmount}`
  useEffect(() => {
    if (!enabled || lpAmount.trim() === '') {
      seq.current += 1
      setEntry(null)
      return
    }
    let cancelled = false
    const id = ++seq.current
    const key = `${chainId ?? ''}:${verseId ?? ''}:${poolId}:${lpAmount}`
    // A new amount/context invalidates the old quote immediately: during the 400ms debounce
    // and on any failed read the hook returns null (the dialog falls back to its reference).
    setEntry((prev) => (prev != null && prev.key === key ? prev : null))
    const timer = window.setTimeout(() => {
      void read(lpAmount)
        .then((next) => {
          if (cancelled || id !== seq.current) return
          setEntry(next != null ? { key, value: next } : null)
        })
        .catch(() => {
          // A failed read clears the keyed quote (read-failure fallback), never serving a
          // stale amount or context.
          if (cancelled || id !== seq.current) return
          setEntry(null)
        })
    }, REFRESH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [enabled, lpAmount, chainId, poolId, verseId, read])

  const quote = entry != null && entry.key === quoteKey ? entry.value : null
  return { quote }
}
