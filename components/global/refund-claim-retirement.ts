'use client'

// Locally retired refund legs: a confirmed claim is one-shot and final per leg, but the ledger
// probe that derives the portfolio's refund rows reads through the public browser RPC, which
// can answer from a backend that has not synced the just-confirmed block. The shared claim
// flow retires the claimed kinds on the confirmed outcome, and every ledger merge drops those
// kinds before the probe result lands — the probe then confirms the same state. Leg-level
// retirement is intentional: a claim built while an interest leg was unreadable must not hide
// that leg if a later probe can read it. Keying by account keeps a wallet switch from
// inheriting another wallet's retirement.
import { useSyncExternalStore } from 'react'

import type { Participation } from '@/lib/data/site-data'

export type RefundClaimKind = Participation['kind']
export type RefundClaimRetirements = ReadonlyMap<string, ReadonlySet<RefundClaimKind>>

/** Bound the session set: claims are permanent, so the oldest entries are the least likely to
 *  be re-rendered again. One verse on one chain is one entry, regardless of leg count. */
export const MAX_RETIRED_CLAIMS = 128

const retired = new Map<string, Set<RefundClaimKind>>()
let snapshot: RefundClaimRetirements = new Map()
const listeners = new Set<() => void>()

/** Stable identity of one refund row: the same verse is a separate claim per chain. */
export function refundClaimKey(account: string, chainId: number, verseId: string): string {
  return `${account.toLowerCase()}:${chainId}:${String(verseId)}`
}

function publish(): void {
  // A fresh Map/Set graph is the snapshot identity change useSyncExternalStore compares.
  snapshot = new Map(
    [...retired].map(([key, kinds]) => [key, new Set(kinds)] as const),
  )
  for (const listener of listeners) listener()
}

/** Mark a confirmed claim's legs as retired. Idempotent: claiming the same leg twice cannot
 *  grow the entry. */
export function retireRefundClaim(input: {
  account: string
  chainId: number
  verseId: string
  kinds: readonly RefundClaimKind[]
}): void {
  if (input.kinds.length === 0) return
  const key = refundClaimKey(input.account, input.chainId, input.verseId)
  const next = new Set(retired.get(key))
  let changed = false
  for (const kind of input.kinds) {
    if (next.has(kind)) continue
    next.add(kind)
    changed = true
  }
  if (!changed) return
  retired.set(key, next)
  if (retired.size > MAX_RETIRED_CLAIMS) {
    const oldest = retired.keys().next().value
    if (oldest != null) retired.delete(oldest)
  }
  publish()
}

/** Claimed kinds for this (account, chain, verse), or null when nothing was retired. */
export function claimedRefundKinds(
  account: string | null,
  chainId: number,
  verseId: string,
  claims: RefundClaimRetirements,
): ReadonlySet<RefundClaimKind> | null {
  if (account == null) return null
  return claims.get(refundClaimKey(account, chainId, verseId)) ?? null
}

/** Legs a row still has after removing the locally retired kinds. */
export function refundLegsRemaining<T extends { kind: RefundClaimKind }>(
  legs: readonly T[],
  claimed: ReadonlySet<RefundClaimKind> | null,
): T[] {
  if (claimed == null) return [...legs]
  return legs.filter((leg) => !claimed.has(leg.kind))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The retired legs for the current browser session; both claim surfaces write it, every
 *  portfolio ledger merge reads it. */
export function useRetiredRefundClaims(): RefundClaimRetirements {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot)
}

/** Test seam: the module-level map would leak across cases otherwise. */
export function resetRefundClaimRetirementsForTests(): void {
  retired.clear()
  publish()
}
