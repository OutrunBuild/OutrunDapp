'use client'
import { useSyncExternalStore } from 'react'

import { useAccountCenter } from '../global/use-account-center'

/**
 * Live participation USD total, published by the participations scan fold and consumed by
 * the page-head hero (the rows themselves stay zone-local). Same external-store pattern as
 * live-presence.ts: every completed scan overwrites the value and it survives mobile tab
 * switches. The zone clears it on teardown. The snapshot rides the publishing
 * account and the hook nulls out on a mismatch — a previous account's total never renders
 * under a switched account while the rescan is still in flight.
 */

let state: { account: string; total: number | null } | null = null
const listeners = new Set<() => void>()

export function publishParticipationUsdTotal(account: string, total: number | null): void {
  if (state != null && state.account === account && state.total === total) return
  state = { account, total }
  listeners.forEach((listener) => listener())
}

/** Snapshot; exported so tests can assert without a React renderer */
export function getParticipationUsdTotalSnapshot(): { account: string; total: number | null } | null {
  return state
}

export function subscribeParticipationUsdTotal(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useParticipationUsdTotal(): number | null {
  const snapshot = useSyncExternalStore(
    subscribeParticipationUsdTotal,
    getParticipationUsdTotalSnapshot,
    // Server snapshot stays null: SSR keeps accountless semantics
    () => null,
  )
  const center = useAccountCenter()
  if (snapshot == null || center.source !== 'real' || !center.connected || center.address == null) {
    return null
  }
  return snapshot.account.toLowerCase() === center.address.toLowerCase() ? snapshot.total : null
}
