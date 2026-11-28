'use client'

// Session warm-up for the write surfaces, triggered by use rather than by page mount: a
// visitor who only reads the page costs no read — the same rule the participation form keeps
// for its hover warm (participation-panel.tsx). With the static half warm and the
// aligned-chain hand-off skipping the probe, a click's `getVerseSession` is zero round trips.
// Three triggers, one per kind of surface:
//   - useVerseSessionPrefetch            — the caller owns the trigger (the form's hover/focus)
//   - useVerseSessionPrefetchOn          — a dialog's own `open` state
//   - useVerseSessionPrefetchOnInteract  — a tab-mounted panel: a deep link mounts it on page
//     load, so there mount is a read, and the first pointer/focus interaction is the use.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Hex } from 'viem'

import { useActiveEip1193Provider } from '@/lib/web3/active-provider'

import { useAccountCenter } from './use-account-center'
import { warmVerseSession, type VerseSessionInput } from './write-session'

export type VerseSessionPrefetchInput = VerseSessionInput

/** A failed warm-up is retried by a later render, at most once per window per key. */
const WARM_RETRY_MS = 2_000

/**
 * Warm the session static half while `input` is non-null; pass null while the surface is not
 * in use (closed, or no wallet) and nothing is read. One warm-up per provider + chain + verse
 * + account; a different chain, account or connection warms again.
 */
export function useVerseSessionPrefetch(input: VerseSessionPrefetchInput | null): void {
  const provider = input?.provider ?? null
  const chainKey = input?.chains.join(',') ?? null
  const eoa = input?.eoa ?? null
  const verseId = input?.verseId ?? null
  const warmed = useRef<{ key: string; request: unknown } | null>(null)
  const lastFailure = useRef<{ key: string; at: number } | null>(null)
  const latest = useRef(input)
  // The ref is written in an effect, never during render; declared first so it has settled
  // before the warm-up effect below reads it.
  useEffect(() => {
    latest.current = input
  })

  // No dependency list on purpose: a failed warm-up is retried by a later render (below).
  useEffect(() => {
    if (!provider || chainKey == null || !eoa || verseId == null) return
    const request = provider.request
    const key = `${chainKey}:${verseId}:${eoa.toLowerCase()}`
    if (warmed.current?.key === key && warmed.current.request === request) return
    const failure = lastFailure.current
    if (failure?.key === key && performance.now() - failure.at < WARM_RETRY_MS) return
    warmed.current = { key, request }
    void warmVerseSession(latest.current!).catch(() => {
      // A failure is not pinned: the wallet may have just landed on the chain, or the node
      // hiccuped. The next render after the backoff window tries again.
      if (warmed.current?.key === key && warmed.current.request === request) warmed.current = null
      lastFailure.current = { key, at: performance.now() }
    })
  })
}

/** What a surface will write on: one chain, or the exact allow-set its click resolves against
 *  (`chainIds`) so a click landing mid-warm-up joins the in-flight resolve instead of racing it. */
export type VerseSessionPrefetchTarget = {
  chainId: number
  chainIds?: readonly number[]
  verseId: bigint | null
}

/**
 * Dialog-side wiring: the wallet (provider + account) comes from the app shell; a write dialog
 * passes its own `open` state and the chain + verse it will write on. Nothing is read while the
 * dialog is closed, or without a connected wallet / a resolvable verse.
 */
export function useVerseSessionPrefetchOn(
  open: boolean,
  target: VerseSessionPrefetchTarget | null,
): void {
  const provider = useActiveEip1193Provider()
  const eoa = useAccountCenter().address
  const chainIds = target?.chainIds
  const chainId = target?.chainId ?? null
  const verseId = target?.verseId ?? null
  useVerseSessionPrefetch(
    open && verseId != null && provider && eoa != null
      ? {
          provider,
          chains: chainIds ?? [chainId!],
          eoa: eoa as Hex,
          verseId,
        }
      : null,
  )
}

/**
 * Tab-mounted panel wiring: the warm-up starts at the first pointer or focus interaction
 * inside the surface. Returns the two handler props to spread on the panel's root element.
 */
export function useVerseSessionPrefetchOnInteract(
  target: VerseSessionPrefetchTarget,
): { onPointerEnter: () => void; onFocusCapture: () => void } {
  const [engaged, setEngaged] = useState(false)
  useVerseSessionPrefetchOn(engaged, target)
  return useMemo(
    () => ({ onPointerEnter: () => setEngaged(true), onFocusCapture: () => setEngaged(true) }),
    [],
  )
}
