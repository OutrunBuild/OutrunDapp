'use client'

// Layer 2 · write prewarm: while the user is still typing, the write they are about to
// submit is built in the background — the same reads and batch assembly the click would
// otherwise run. A click on the same draft reuses that product, so the confirm window opens with its
// review rows already final and the network fee already measured (gas prewarm).
//
// A product is trusted only when all of these hold, so a stale build can never be signed:
//   - the same draft (the host key covers every input that changes the spec),
//   - the same chain and the same payer (both in the hook key; the host key adds verse,
//     asset and every other input that changes the spec),
//   - it is younger than the host's freshness limit (default WRITE_PREWARM_TTL_MS; a host
//     whose spec carries market prices passes a shorter one),
//   - the wallet still sits on the chain the build ran against,
//   - no send by this wallet happened in between (invalidateWritePrewarms).
// A miss, a failure or any of the above falling through simply builds at click time, after
// the click has aligned the wallet — exactly the Layer 1 behaviour.
import { useCallback, useEffect, useRef, useState } from 'react'

import type { Eip1193ProviderLike } from '@/lib/web3/active-provider'
import type { WriteSpec } from '@/lib/web3/tx-executor'

/** The draft must be still this long before the build starts. */
export const WRITE_PREWARM_DEBOUNCE_MS = 400
/** A product older than this is rebuilt at click time. */
export const WRITE_PREWARM_TTL_MS = 10_000
const MAX_WRITE_PREWARMS = 8
/** A failed or off-chain build is retried this soon, without waiting for a state change. */
const WRITE_PREWARM_RETRY_MS = 2_000

/** Who is running a build. The click that just aligned the wallet passes `aligned`, so a build
 *  that resolves a session may take the alignment's chain hand-off; the background prewarm and
 *  the Confirm-time re-validate build with no caller and probe for themselves. */
export type PrewarmBuildCaller = { aligned?: boolean }

type Product = { spec: unknown; at: number; generation: number }

const products = new Map<string, Product>()
/** Builds in flight: a click during one awaits it instead of starting a second full read set. */
const flights = new Map<string, Promise<void>>()
let generation = 0

function canPrewarm(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  return true
}

/** A send ended (or began): its nonce/balance/allowance moved, so every product is stale. */
export function invalidateWritePrewarms(): void {
  generation += 1
  products.clear()
  flights.clear()
}


/**
 * Whether a prewarmed spec can be signed for THIS click. The cache key already binds chain,
 * payer and the host draft; this is the independent guard that holds even if a host key is
 * wrong or a key is ever relaxed: the spec's own chain, payer and verse scope must match the
 * click that is about to execute it.
 */
export function specMatches(input: {
  spec: WriteSpec
  chainId: number
  account: string
  /** Verse-scoped hosts: the spec must belong to this verse (and to this chain). */
  verseId?: string | null
}): boolean {
  const spec = input.spec
  if (spec.expectedChainId !== input.chainId) return false
  const payer = (spec.account ?? spec.review?.account ?? '').toLowerCase()
  if (payer !== input.account.toLowerCase()) return false
  if (input.verseId != null) {
    const scope = spec.writeScope
    if (scope == null || scope.kind !== 'verse') return false
    if (scope.chainId !== input.chainId) return false
    if (String(scope.verseId) !== String(input.verseId)) return false
  }
  return true
}

const cacheKey = (chainId: number, account: string, draftKey: string): string =>
  `${chainId}:${account.toLowerCase()}:${draftKey}`

/** The product for this draft, or null once it is stale, expired, or invalidated. */
export function readWritePrewarm<T>(
  chainId: number,
  account: string,
  draftKey: string,
  maxAgeMs: number = WRITE_PREWARM_TTL_MS,
): T | null {
  const key = cacheKey(chainId, account, draftKey)
  const product = products.get(key)
  if (!product) return null
  const limit = Math.min(maxAgeMs, WRITE_PREWARM_TTL_MS)
  if (product.generation !== generation || Date.now() - product.at > limit) {
    products.delete(key)
    return null
  }
  return product.spec as T
}

async function liveChain(provider: Eip1193ProviderLike): Promise<number | null> {
  try {
    return Number.parseInt(String(await provider.request({ method: 'eth_chainId' })), 16)
  } catch {
    return null
  }
}

/**
 * Build the write for `draftKey` while it is still, and hand the product back on a click on
 * the same draft. `enabled` arms the hook (a connected wallet, a submittable draft, no write
 * in flight); `build` runs the reads and assembles the spec — it must not switch chains.
 *
 * The click is expected to call `resolve()` AFTER aligning the wallet: a cold miss builds
 * against the live chain, which on a cross-chain write is the chain the send will use. The
 * click passes `{ aligned: true }`, so a cold-miss build may take the alignment's chain
 * hand-off (one chain probe per click); the background prewarm builds with no caller.
 */
export function useWritePrewarm<T>(options: {
  enabled: boolean
  draftKey: string
  /** The payer: a product built for one account is never served to another. */
  account: string | null
  /** Host freshness limit for a product whose spec carries market prices. */
  maxAgeMs?: number
  chainId: number | null
  provider: Eip1193ProviderLike | null
  build: (caller?: PrewarmBuildCaller) => Promise<T>
}): { resolve: (caller?: PrewarmBuildCaller) => Promise<T | null> } {
  const { enabled, draftKey, account, maxAgeMs, chainId, provider } = options
  const buildRef = useRef(options.build)
  buildRef.current = options.build
  const attempted = useRef<string | null>(null)
  const attemptedAt = useRef(0)
  // Self-healing: an expiry or a failure re-arms the draft on a timer instead of leaving it
  // cold until some unrelated state change; the regen flag skips the debounce on those
  // rebuilds.
  const [revision, setRevision] = useState(0)
  const regen = useRef(false)
  const flightSeq = useRef(0)

  useEffect(() => {
    if (!enabled || provider == null || chainId == null || account == null) return
    const key = cacheKey(chainId, account, draftKey)
    let immediate = regen.current
    regen.current = false
    // A regeneration (expiry or retry) must rebuild even though the last attempt succeeded.
    if (immediate) attempted.current = null
    // Returning to an attempted draft keeps the expiry clock anchored at the last build:
    // while that clock has time left, re-arm the self-heal timer; once it has run out (or
    // the product was invalidated), rebuild at once instead of staying cold.
    let warmRemainingMs: number | null = null
    if (!immediate && attempted.current === key) {
      const limit = Math.min(maxAgeMs ?? WRITE_PREWARM_TTL_MS, WRITE_PREWARM_TTL_MS)
      const remaining = limit - (Date.now() - attemptedAt.current)
      if (remaining > 0) {
        warmRemainingMs = remaining
      } else {
        attempted.current = null
        immediate = true
      }
    }
    let disposed = false
    let needsResume = true
    let bumpTimer: number | undefined
    const clearBump = (): void => {
      if (bumpTimer != null) {
        window.clearTimeout(bumpTimer)
        bumpTimer = undefined
      }
    }
    const bump = (delay: number): void => {
      clearBump()
      if (disposed) return
      if (!canPrewarm()) {
        needsResume = true
        return
      }
      bumpTimer = window.setTimeout(() => {
        bumpTimer = undefined
        if (disposed) return
        regen.current = true
        setRevision((n) => n + 1)
      }, delay)
    }
    const startedGeneration = generation
    const startedFlight = ++flightSeq.current
    const flightRef: { current: Promise<void> | null } = { current: null }
    // A build belongs to one flight: a newer draft or an invalidation supersedes it.
    const alive = (): boolean =>
      !disposed && startedFlight === flightSeq.current && startedGeneration === generation
    const run = (): Promise<void> =>
      (async () => {
        if (!canPrewarm()) {
          needsResume = true
          return
        }
        // The chain is a hard precondition: a spec read on another chain describes a state
        // this click will not execute against.
        if ((await liveChain(provider)) !== chainId) {
          if (alive()) bump(WRITE_PREWARM_RETRY_MS)
          return
        }
        if (!alive()) return
        let spec: T
        try {
          spec = await buildRef.current()
        } catch {
          // Best-effort: the click path builds again and reports its own failure. Try once
          // more later so a transient node error does not leave the draft cold.
          if (alive()) bump(WRITE_PREWARM_RETRY_MS)
          return
        }
        if (!alive()) return
        // The user may have switched chains while the reads were in flight; the product
        // would describe the chain the wallet just left.
        if ((await liveChain(provider)) !== chainId) {
          if (alive()) bump(WRITE_PREWARM_RETRY_MS)
          return
        }
        if (!alive()) return
        attempted.current = key
        attemptedAt.current = Date.now()
        products.set(key, { spec, at: Date.now(), generation })
        if (products.size > MAX_WRITE_PREWARMS) {
          const oldest = products.keys().next()
          if (!oldest.done && oldest.value !== key) products.delete(oldest.value)
        }
        // Rebuild before the product goes stale, so a long pause keeps a fresh one warm.
        bump(Math.min(maxAgeMs ?? WRITE_PREWARM_TTL_MS, WRITE_PREWARM_TTL_MS))
      })()
    // A regeneration starts at once; the first build waits out the draft debounce.
    let timer: number | undefined
    const start = (): void => {
      if (disposed) return
      if (!canPrewarm()) {
        needsResume = true
        return
      }
      needsResume = false
      const promise = run()
      flightRef.current = promise
      flights.set(key, promise)
      void promise.finally(() => {
        if (flights.get(key) === flightRef.current) flights.delete(key)
      })
    }
    const onResume = (): void => {
      if (disposed || !canPrewarm() || !needsResume) return
      if (attempted.current === key && !immediate) {
        needsResume = false
        regen.current = true
        setRevision((n) => n + 1)
      } else {
        start()
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onResume)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onResume)
    }
    if (immediate) start()
    else if (warmRemainingMs != null) {
      bump(warmRemainingMs)
    } else if (canPrewarm()) {
      needsResume = false
      timer = window.setTimeout(start, WRITE_PREWARM_DEBOUNCE_MS)
    }
    return () => {
      disposed = true
      if (timer != null) window.clearTimeout(timer)
      clearBump()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onResume)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onResume)
      }
      flightSeq.current += 1
    }
  }, [enabled, draftKey, account, chainId, provider, revision, maxAgeMs])

  return {
    resolve: useCallback(
      async (caller?: PrewarmBuildCaller): Promise<T | null> => {
        if (chainId == null || account == null) return null
        const key = cacheKey(chainId, account, draftKey)
        const warm = readWritePrewarm<T>(chainId, account, draftKey, maxAgeMs)
        if (warm != null) return warm
        // A build for this exact draft may still be running: waiting beats a second read set.
        const flight = flights.get(key)
        if (flight) {
          await flight
          const landed = readWritePrewarm<T>(chainId, account, draftKey, maxAgeMs)
          if (landed != null) return landed
        }
        try {
          return await buildRef.current(caller)
        } catch {
          return null
        }
      },
      [account, chainId, draftKey, maxAgeMs],
    ),
  }
}
