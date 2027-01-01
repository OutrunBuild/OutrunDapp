'use client'
// Browser-local recent transaction activity store.
//
// Shared by `useTxCenter` (writer) and `AccountMenu` / `AccountDialog` (readers) without
// owning a React Provider tree: module scope holds plain data only (no `window`/`localStorage`
// read at module evaluation time), keeping SSR and `useSyncExternalStore` stable.
import { useEffect, useSyncExternalStore } from 'react'
import type { Hex } from 'viem'

import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import type { RevertKind } from '@/lib/web3/kernel'
import type { TxErrorKind } from '@/lib/web3/tx-center'
import {
  commitTxActivityJournal,
  isTxHash,
  loadTxActivityJournal,
  mergeTxActivityJournals,
  parseTxActivityJournal,
  pruneTxActivityJournal,
  TX_ACTIVITY_JOURNAL_KEY,
  TX_ACTIVITY_JOURNAL_VERSION,
  type TxActivityAction,
  type TxActivityRecord,
} from '@/lib/web3/tx-activity-journal'

const EMPTY_ACTIVITY: readonly TxActivityRecord[] = Object.freeze([])
/** Reconciliation cadence for reload-orphaned pending transactions carrying an on-chain hash. */
const RECONCILE_POLL_MS = 6_000

let records: TxActivityRecord[] = []
let viewsByAccount = new Map<string, readonly TxActivityRecord[]>()
const listeners = new Set<() => void>()
/** Record ids currently owned by an active `useTxCenter` run in this tab. */
const inTabActiveIds = new Set<string>()
/** Record ids currently being reconciled against RPC after a reload. */
const reconcilingIds = new Set<string>()
let journalLoaded = false
let storageListenerAttached = false
let idCounter = 0
const tabToken =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10)

function notify(): void {
  viewsByAccount = new Map()
  listeners.forEach((listener) => listener())
}

function attachStorageListener(): void {
  if (storageListenerAttached || typeof window === 'undefined') return
  storageListenerAttached = true
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== TX_ACTIVITY_JOURNAL_KEY) return
    const incoming = parseTxActivityJournal(event.newValue)
    // Preserve live records this tab is actively driving alongside the incoming snapshot.
    const liveLocal = records.filter((entry) => inTabActiveIds.has(entry.id))
    records = mergeTxActivityJournals(incoming, liveLocal)
    notify()
  })
}

function ensureLoaded(): void {
  if (journalLoaded || typeof window === 'undefined') return
  journalLoaded = true
  attachStorageListener()
  // Unsigned pending records are never persisted to storage, so anything loaded here is
  // either terminal or a hashed in-flight write that can be reconciled against RPC.
  const loaded = pruneTxActivityJournal(loadTxActivityJournal())
  records = mergeTxActivityJournals(records, loaded)
}

function subscribe(listener: () => void): () => void {
  ensureLoaded()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getAccountRecords(account: string | null | undefined): readonly TxActivityRecord[] {
  if (!account) return EMPTY_ACTIVITY
  if (typeof window === 'undefined') return EMPTY_ACTIVITY
  ensureLoaded()
  const normalized = account.toLowerCase()
  let cached = viewsByAccount.get(normalized)
  if (!cached) {
    const filtered = records.filter((entry) => entry.account === normalized)
    cached = filtered.length === 0 ? EMPTY_ACTIVITY : Object.freeze(filtered)
    viewsByAccount.set(normalized, cached)
  }
  return cached
}

function nextRecordId(now: number): string {
  idCounter += 1
  return `tx-${now.toString(36)}-${tabToken}-${idCounter.toString(36)}`
}

/**
 * Create a new in-flight transaction record in memory and return its local record id.
 * Persistence to `localStorage` is deferred until broadcast (`attachTxActivityHash`) or
 * settlement (`settleTxActivity`) so pre-signature rejections and closed wallet prompts
 * never leave phantom pending entries across tabs or reloads.
 */
export function startTxActivity(input: {
  account: string
  chainId: number
  action: TxActivityAction
  summary: string | null
  now?: number
}): string {
  ensureLoaded()
  const now = input.now ?? Date.now()
  const id = nextRecordId(now)
  const record: TxActivityRecord = {
    version: TX_ACTIVITY_JOURNAL_VERSION,
    id,
    account: input.account.toLowerCase(),
    chainId: input.chainId,
    action: input.action,
    summary: input.summary,
    status: 'pending',
    txHash: null,
    errorKind: null,
    createdAt: now,
    updatedAt: now,
  }
  inTabActiveIds.add(id)
  records = mergeTxActivityJournals(records, [record], now)
  notify()
  return id
}

/** Attach a real 32-byte on-chain transaction hash to an active pending record. */
export function attachTxActivityHash(id: string, txHash: string | null, now = Date.now()): void {
  if (!isTxHash(txHash)) return
  ensureLoaded()
  const normalizedHash = txHash.toLowerCase()
  const existing = records.find((entry) => entry.id === id)
  if (!existing) return
  if (existing.txHash === normalizedHash) return
  const updated: TxActivityRecord = {
    ...existing,
    txHash: normalizedHash,
    updatedAt: Math.max(existing.updatedAt, now),
  }
  records = mergeTxActivityJournals(records, [updated], now)
  notify()
  void commitTxActivityJournal((stored) => mergeTxActivityJournals(stored, [updated], now), {
    now,
  })
}

/** Move an active record to its terminal state (`confirmed` or `failed`). */
export function settleTxActivity(
  id: string,
  outcome: {
    status: 'confirmed' | 'failed'
    txHash?: string | null
    errorKind?: TxErrorKind | RevertKind | null
    now?: number
  },
): void {
  ensureLoaded()
  inTabActiveIds.delete(id)
  const now = outcome.now ?? Date.now()
  const existing = records.find((entry) => entry.id === id)
  if (!existing) return
  const nextHash =
    outcome.txHash !== undefined
      ? isTxHash(outcome.txHash)
        ? outcome.txHash.toLowerCase()
        : existing.txHash
      : existing.txHash
  const updated: TxActivityRecord = {
    ...existing,
    status: outcome.status,
    txHash: nextHash,
    errorKind: outcome.status === 'failed' ? (outcome.errorKind ?? existing.errorKind) : null,
    updatedAt: Math.max(existing.updatedAt, now),
  }
  records = mergeTxActivityJournals(records, [updated], now)
  notify()
  void commitTxActivityJournal((stored) => mergeTxActivityJournals(stored, [updated], now), {
    now,
  })
}

/** Remove an optimistic pending record that never reached the chain (e.g. pre-broadcast rejection). */
export function discardTxActivity(id: string): void {
  ensureLoaded()
  inTabActiveIds.delete(id)
  if (!records.some((entry) => entry.id === id)) return
  records = records.filter((entry) => entry.id !== id)
  notify()
  void commitTxActivityJournal((stored) => stored.filter((entry) => entry.id !== id))
}

/** Clear settled (`confirmed` / `failed`) history for one account while preserving live `pending` items. */
export function clearTxActivity(account: string): void {
  ensureLoaded()
  const normalized = account.toLowerCase()
  const keep = (entry: TxActivityRecord) =>
    entry.account !== normalized || entry.status === 'pending'
  if (records.every(keep)) return
  records = records.filter(keep)
  notify()
  void commitTxActivityJournal((stored) => stored.filter(keep))
}

/**
 * Reconcile any hashed `pending` records for `account` that are no longer driven by an active
 * run in this tab (e.g. the user refreshed or reopened the page mid-confirmation).
 */
export async function reconcilePendingTxActivity(account: string): Promise<void> {
  ensureLoaded()
  const normalized = account.toLowerCase()
  const candidates = records.filter(
    (entry) =>
      entry.account === normalized &&
      entry.status === 'pending' &&
      isTxHash(entry.txHash) &&
      !inTabActiveIds.has(entry.id) &&
      !reconcilingIds.has(entry.id),
  )
  if (candidates.length === 0) return

  await Promise.all(
    candidates.map(async (entry) => {
      reconcilingIds.add(entry.id)
      try {
        const client = getBrowserReadClient(entry.chainId)
        if (!client || !isTxHash(entry.txHash)) return
        const receipt = await client
          .getTransactionReceipt({ hash: entry.txHash as Hex })
          .catch(() => null)
        if (!receipt) return
        if (receipt.status === 'success') {
          settleTxActivity(entry.id, { status: 'confirmed', txHash: entry.txHash })
        } else {
          settleTxActivity(entry.id, {
            status: 'failed',
            txHash: entry.txHash,
            errorKind: 'reverted',
          })
        }
      } finally {
        reconcilingIds.delete(entry.id)
      }
    }),
  )
}

/** Subscribe to recent transaction activity for `account` (newest first). */
export function useTxActivity(account: string | null | undefined): readonly TxActivityRecord[] {
  const list = useSyncExternalStore(
    subscribe,
    () => getAccountRecords(account),
    () => EMPTY_ACTIVITY,
  )
  const hasOrphanedPending = list.some(
    (entry) =>
      entry.status === 'pending' && entry.txHash != null && !inTabActiveIds.has(entry.id),
  )
  useEffect(() => {
    if (!account || !hasOrphanedPending) return
    const poll = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void reconcilePendingTxActivity(account)
    }
    poll()
    const timer = window.setInterval(poll, RECONCILE_POLL_MS)
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') poll()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [account, hasOrphanedPending])
  return list
}

/** Count of currently in-flight (`pending`) transactions for `account`. */
export function usePendingTxCount(account: string | null | undefined): number {
  const list = useTxActivity(account)
  let count = 0
  for (const entry of list) {
    if (entry.status === 'pending') count += 1
  }
  return count
}

/** Test-only store reset so unit tests stay isolated across runs. */
export function __resetTxActivityStoreForTest(): void {
  records = []
  viewsByAccount = new Map()
  inTabActiveIds.clear()
  reconcilingIds.clear()
  journalLoaded = false
  idCounter = 0
  notify()
}
