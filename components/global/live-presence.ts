'use client'
import { createContext, useContext, useSyncExternalStore } from 'react'

export type ZoneState = 'pending' | 'present' | 'empty' | 'error'

/** One instance per connected page, keyed by wallet in PortfolioConnectHandoff. A single
 *  positive read is enough to show rows; absence needs all probes, not just the first one. */
export function createLivePresence() {
  const probes: Record<'ledger' | 'crossChain' | 'participations', ZoneState> = {
    ledger: 'pending', crossChain: 'pending', participations: 'pending',
  }
  let transfers = false
  let attempt = 0
  const listeners = new Set<() => void>()
  const snapshot = (): ZoneState => {
    const states = Object.values(probes)
    if (transfers || states.includes('present')) return 'present'
    if (states.includes('pending')) return 'pending'
    return states.includes('error') ? 'error' : 'empty'
  }
  const notify = () => listeners.forEach((listener) => listener())
  function publish(key: keyof typeof probes, state: ZoneState) {
    if (probes[key] === state) return
    const before = snapshot()
    probes[key] = state
    if (snapshot() !== before) notify()
  }
  return {
    snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    publishLiveLedgerZones: (state: ZoneState) => publish('ledger', state),
    publishLiveCrossChainAssets: (state: ZoneState) => publish('crossChain', state),
    publishLiveParticipations: (state: ZoneState) => publish('participations', state),
    publishLiveTransfers(present: boolean) {
      if (transfers === present) return
      const before = snapshot()
      transfers = present
      if (snapshot() !== before) notify()
    },
    attempt: () => attempt,
    retry() {
      if (snapshot() !== 'error') return
      attempt++
      probes.ledger = probes.crossChain = probes.participations = 'pending'
      notify()
    },
  }
}

// Standalone zone consumers and the transfer journal also work outside the portfolio tree.
const shared = createLivePresence()
export const LivePresenceContext = createContext(shared)
export function useLivePresence() {
  return useContext(LivePresenceContext)
}
export function useLiveProbeAttempt() {
  const store = useLivePresence()
  return useSyncExternalStore(store.subscribe, store.attempt, () => 0)
}
export function useLiveZoneState(): ZoneState {
  const store = useLivePresence()
  return useSyncExternalStore(store.subscribe, store.snapshot, () => 'pending' as const)
}
export function useLiveZonePresence(): boolean {
  return useLiveZoneState() === 'present'
}

export function publishLiveParticipations(present: boolean) {
  shared.publishLiveParticipations(present ? 'present' : 'empty')
}
export function publishLiveLedgerZones(present: boolean) {
  shared.publishLiveLedgerZones(present ? 'present' : 'empty')
}
export function publishLiveCrossChainAssets(present: boolean) {
  shared.publishLiveCrossChainAssets(present ? 'present' : 'empty')
}
export const publishLiveTransfers = shared.publishLiveTransfers
export const getLiveZonePresenceSnapshot = () => shared.snapshot() === 'present'
export function subscribeLiveZonePresence(listener: () => void): () => void {
  let present = getLiveZonePresenceSnapshot()
  return shared.subscribe(() => {
    if (present === getLiveZonePresenceSnapshot()) return
    present = getLiveZonePresenceSnapshot()
    listener()
  })
}
