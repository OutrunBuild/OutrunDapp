'use client'
import { useSyncExternalStore } from 'react'

/**
 * Client-live zone presence for the portfolio page's all-zones-empty gate: onchain builds read
 * every personal zone through the wallet provider (SSR hasZoneData is structurally empty
 * there), so the client scans publish whether they found any row and the page-level ExploreCta
 * subscribes to the aggregate — client-only zone data decides the empty-state card. Three
 * publish sources feed one gate: the participations scan (participations-zone.tsx), the shared
 * ledger probe (live-balances.ts — assets/savings/CDP/vault/actions rows), the cross-chain
 * balance prefilter (cross-chain-balances.ts — other chains' asset legs) and the cross-chain
 * transfer store (cross-chain-transfers.ts — a transfer still on its way keeps the assets zone
 * meaningful even when every balance has left). Without a connected wallet the prefilter never
 * publish (their rows ride SSR hasZoneData; all probes are inert there); values persist across
 * mobile tab switches (which unmount the zones) and every scan completion overwrites them.
 */

let participationsPresent = false
let ledgerPresent = false
let crossChainPresent = false
let transfersPresent = false
const listeners = new Set<() => void>()

function aggregate(): boolean {
  return participationsPresent || ledgerPresent || crossChainPresent || transfersPresent
}

function notify() {
  listeners.forEach((listener) => listener())
}

function publish(next: {
  participations?: boolean
  ledger?: boolean
  crossChain?: boolean
  transfers?: boolean
}) {
  const before = aggregate()
  if (next.participations != null) participationsPresent = next.participations
  if (next.ledger != null) ledgerPresent = next.ledger
  if (next.crossChain != null) crossChainPresent = next.crossChain
  if (next.transfers != null) transfersPresent = next.transfers
  // Subscribers gate on the aggregate: a channel flip that leaves the gate unchanged is not
  // a state change (useSyncExternalStore would bail out anyway — this keeps the contract tight)
  if (aggregate() !== before) notify()
}

export function publishLiveParticipations(present: boolean) {
  if (participationsPresent === present) return
  publish({ participations: present })
}

export function publishLiveLedgerZones(present: boolean) {
  if (ledgerPresent === present) return
  publish({ ledger: present })
}

export function publishLiveCrossChainAssets(present: boolean) {
  if (crossChainPresent === present) return
  publish({ crossChain: present })
}

/** A transfer still on its way keeps the assets zone from reading as empty. */
export function publishLiveTransfers(present: boolean) {
  if (transfersPresent === present) return
  publish({ transfers: present })
}

/** Aggregate gate snapshot; exported so tests can assert without a React renderer */
export function getLiveZonePresenceSnapshot(): boolean {
  return aggregate()
}

export function subscribeLiveZonePresence(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useLiveZonePresence(): boolean {
  return useSyncExternalStore(
    subscribeLiveZonePresence,
    getLiveZonePresenceSnapshot,
    // Server snapshot stays false: SSR carries no personal data, so presence is only known
    // client-side
    () => false,
  )
}
