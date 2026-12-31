'use client'
// Cross-chain transfer store: the browser-local list of Bridge sends still on their way, the
// polling that turns "sent" into "arrived", and the open/closed state of the status window.
//
// This module is shared by the portfolio page and the verse page, so it deliberately
// owns no React tree: components subscribe through `useBridgeTransfers` / `useTransferWindow`
// and render whatever they like. Module scope holds plain data only — no `window`, `document`
// or `localStorage` at evaluation time — because these components are server-rendered and
// `useSyncExternalStore` demands a stable server snapshot.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { Hex, PublicClient } from 'viem'

import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import { getClientChainConfig } from '@/lib/web3/chains'
import {
  ARRIVED_RETIRE_MS,
  buildBridgeTransferRecord,
  commitTransferJournal,
  loadTransferJournal,
  mergeTransferJournals,
  parseTransferJournal,
  pruneTransferJournal,
  TRANSFER_JOURNAL_KEY,
  UNTRACKED_RETIRE_MS,
  type BridgeTransferDraft,
  type BridgeTransferRecord,
} from '@/lib/web3/cross-chain-transfer-journal'
import {
  bridgeTransitPhase,
  isBridgeArrived,
  nextArrivalPollDelayMs,
  readDeliveredTxHashes,
  readInboundLane,
  readInboundPayloadHash,
  readOftEndpoint,
  BRIDGE_RETRY_AFTER_MS,
  type InboundLane,
  type LaneClient,
} from '@/lib/web3/lz-arrival'
import { retryStillPending } from '@/lib/web3/lz-retry'
import type { ReceiptLogView } from '@/lib/web3/transfer-receipt'

import { publishLiveTransfers, useLivePresence } from './live-presence'
import { useAccountCenter } from './use-account-center'
import { notifyVerseWrite } from './verse-write-signal'

export type BridgeTransferView = BridgeTransferRecord & {
  phase: 'transit' | 'delayed' | 'stuck' | 'arrived' | 'untracked'
  sentAgoMs: number
  /**
   * True when the last arrival poll observed the destination still holding the message and it
   * has been long enough for the executor to have given up. This is a cached display value,
   * not a live promise: the click re-reads the slot before building the retry
   * (`use-transfer-retry.ts`), so a message executed between polls returns `already`.
   */
  retryReady?: boolean
}

export type TransferWindowState = { open: boolean; source: 'button' | 'send' | null }

/** One line of arrival feedback: what landed, where, and which transfer it was. */
export type TransferArrivalNotice = {
  id: string
  symbol: string
  amountLD: string
  decimals: number
  dstChainId: number
  arrivedAt: number
  /** Destination-chain delivery transaction, when the endpoint logs were readable in time. */
  deliveredTxHash: string | null
}

const CLOSED_WINDOW: TransferWindowState = { open: false, source: null }
const EMPTY_VIEWS: readonly BridgeTransferView[] = Object.freeze([])
const EMPTY_ARRIVALS: readonly TransferArrivalNotice[] = Object.freeze([])
/** Newest notices kept; a burst of landings must not stack a wall of lines. */
const ARRIVAL_NOTICE_CAP = 3
/** Untracked records retry their own receipt on a fixed cadence (spec §4.2). */
const UNTRACKED_RETRY_MS = 60_000
/** Arrival may be observed long after the delivery block; widen the log window on each retry. */
const DELIVERY_RETRY_DELAYS_MS = [30_000, 120_000] as const
const DELIVERY_RETRY_LOOKBACKS = [20_000n, 50_000n] as const

let records: BridgeTransferRecord[] = []
let viewsByAccount = new Map<string, BridgeTransferView[]>()
const listeners = new Set<() => void>()
const endpointCache = new Map<string, Hex>()
let pollTimer: ReturnType<typeof setTimeout> | null = null
let retireTimer: ReturnType<typeof setTimeout> | null = null
let deliveryRetryTimer: ReturnType<typeof setTimeout> | null = null
let deliveryRetryInFlight = false
const deliveryAttempts = new Map<string, number>()
/** record id -> the destination still holds this message (its payload hash slot is occupied). */
const payloadSlots = new Map<string, boolean>()
let pollAccount: string | null = null
let journalLoaded = false
let tickInFlight = false
let windowState: TransferWindowState = CLOSED_WINDOW
let arrivals: readonly TransferArrivalNotice[] = EMPTY_ARRIVALS
let storageListenerAttached = false
let visibilityListenerAttached = false

/**
 * The destination OFT's EndpointV2, kept per destination chain and OFT: the lane poll reads it
 * for every lane it tracks, and a retry is only offered after that poll, so the retry click is
 * served from here instead of reading it again behind its alignment. The OFT's endpoint is fixed
 * at deployment, so the entry never goes stale; a failed read is not kept.
 */
export async function readCachedOftEndpoint(
  client: LaneClient,
  chainId: number,
  oft: Hex,
): Promise<Hex> {
  const endpointKey = `${chainId}:${oft.toLowerCase()}`
  let endpoint = endpointCache.get(endpointKey)
  if (endpoint == null) {
    endpoint = await readOftEndpoint(client, oft)
    endpointCache.set(endpointKey, endpoint)
  }
  return endpoint
}

export function toBridgeTransferView(record: BridgeTransferRecord, now: number): BridgeTransferView {
  return {
    ...record,
    phase: record.state === 'transit' ? bridgeTransitPhase(now, record.confirmedAt) : record.state,
    sentAgoMs: now - record.broadcastAt,
  }
}

function invalidateViews(): void {
  viewsByAccount = new Map()
}

function notify(): void {
  invalidateViews()
  listeners.forEach((listener) => listener())
}

/**
 * Whether a manual retry can actually land, from the last observed slot: the record must still be
 * an unexecuted crossing, its destination slot must be known to hold the verified message, and the
 * executor must have had its own attempts (see `BRIDGE_RETRY_AFTER_MS`). This only gates the
 * button; the click re-reads the live slot before sending. An unread slot is "unknown", which is
 * not a promise — the row simply shows no button.
 */
export function bridgeRetryReady(
  record: BridgeTransferRecord,
  now: number,
  slotHeld: boolean | undefined,
): boolean {
  if (record.state !== 'transit') return false
  if (record.nonce == null || record.sender == null || record.srcEid == null) return false
  if (now - record.confirmedAt < BRIDGE_RETRY_AFTER_MS) return false
  return slotHeld === true
}

/** Records of one account, newest first. Reference-stable until the records or the clock change. */
export function getBridgeTransfers(account: string | null): readonly BridgeTransferView[] {
  if (account == null) return EMPTY_VIEWS
  const key = account.toLowerCase()
  const cached = viewsByAccount.get(key)
  if (cached != null) return cached
  const now = Date.now()
  const built = records
    .filter((record) => record.account === key)
    .sort((a, b) => b.broadcastAt - a.broadcastAt)
    .map((record) => ({
      ...toBridgeTransferView(record, now),
      retryReady: bridgeRetryReady(record, now, payloadSlots.get(record.id)),
    }))
  viewsByAccount.set(key, built)
  return built
}

function pendingRecords(account: string, now = Date.now()): BridgeTransferRecord[] {
  return records.filter(
    (record) =>
      record.account === account &&
      (record.state === 'transit' ||
        (record.state === 'untracked' && now - record.broadcastAt < UNTRACKED_RETIRE_MS)),
  )
}

function hasUnfinished(account: string, now = Date.now()): boolean {
  return pendingRecords(account, now).length > 0
}

function notifyLivePresence(): void {
  publishLiveTransfers(pollAccount != null && hasUnfinished(pollAccount))
}

/** Store one record. The journal merge keeps a same-hash record single and terminal states locked. */
export function recordBridgeTransfer(record: BridgeTransferRecord): Promise<BridgeTransferRecord[]> {
  // Optimistic memory write first: the send dialog opens immediately. The locked commit
  // below merges with the disk (including other tabs) and lands the shared table.
  records = mergeTransferJournals(records, [record])
  notify()
  notifyLivePresence()
  reschedulePoll()
  return persistJournal(records)
}

// The Web Lock inside commitTransferJournal serializes cross-tab commits; the sequence
// number only stops an older background commit from replacing a newer in-memory table.
let journalCommitSeq = 0

async function persistJournal(
  next: readonly BridgeTransferRecord[],
): Promise<BridgeTransferRecord[]> {
  const seq = ++journalCommitSeq
  try {
    const merged = await commitTransferJournal(next)
    if (seq === journalCommitSeq) {
      records = merged
      invalidateViews()
      return merged
    }
    return records
  } catch {
    // The journal is a display cache: a lock/storage failure must not fail the send.
    return records
  }
}

export function subscribeBridgeTransfers(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    if (journalLoaded) syncJournalFromDisk()
    else ensureJournalLoaded()
    attachClientListeners()
    // A hydration swap (or any last-unsubscribe window) clears the timer but keeps the account;
    // resubscribing must put the pending records back on the clock.
    reschedulePoll()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) detachClientListeners()
  }
}

function ensureJournalLoaded(): void {
  if (journalLoaded) return
  journalLoaded = true
  const loaded = pruneTransferJournal(loadTransferJournal(), Date.now())
  if (loaded.length > 0) {
    records = loaded
    invalidateViews()
  }
}

/** Re-entry after a period with no subscribers: pick up other tabs' writes and prune the clock. */
function syncJournalFromDisk(): void {
  const disk = pruneTransferJournal(loadTransferJournal(), Date.now())
  if (records.length === 0) {
    // Nothing in memory: adopt the disk copy without writing an identical empty table back.
    if (disk.length === 0) return
    records = disk
    invalidateViews()
    return
  }
  records = mergeTransferJournals(disk, records)
  invalidateViews()
  void persistJournal(records)
}

function onStorage(event: StorageEvent): void {
  if (event.key === null) {
    // localStorage.clear() from any tab: the journal is gone, not a stale snapshot to merge.
    records = []
    invalidateViews()
    notify()
    notifyLivePresence()
    reschedulePoll()
    return
  }
  if (event.key !== TRANSFER_JOURNAL_KEY) return
  // Another tab wrote the shared table. Merge instead of replacing: this tab may hold a
  // just-recorded row that has not been committed yet. A row that WAS on the previous disk
  // and is absent from the new one was retired by the writer, so drop the local copy too
  // (pruning on the union must not resurrect it).
  const now = Date.now()
  const disk = pruneTransferJournal(loadTransferJournal(), now)
  const diskIds = new Set(disk.map((record) => record.id))
  const retired = new Set(
    parseTransferJournal(event.oldValue)
      .map((record) => record.id)
      .filter((id) => !diskIds.has(id)),
  )
  records = mergeTransferJournals(
    disk,
    records.filter((record) => !retired.has(record.id)),
    now,
  )
  invalidateViews()
  notify()
  notifyLivePresence()
  reschedulePoll()
}

function onVisibilityChange(): void {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
  void tick()
  if (deliveryRetryTimer == null) void retryDeliveries()
}

function attachClientListeners(): void {
  if (typeof window !== 'undefined' && !storageListenerAttached) {
    window.addEventListener('storage', onStorage)
    storageListenerAttached = true
  }
  if (typeof document !== 'undefined' && !visibilityListenerAttached) {
    document.addEventListener('visibilitychange', onVisibilityChange)
    visibilityListenerAttached = true
  }
}

function detachClientListeners(): void {
  if (typeof window !== 'undefined' && storageListenerAttached) {
    window.removeEventListener('storage', onStorage)
    storageListenerAttached = false
  }
  if (typeof document !== 'undefined' && visibilityListenerAttached) {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    visibilityListenerAttached = false
  }
  clearTimer('poll')
  clearTimer('retire')
  clearTimer('delivery')
}

function clearTimer(which: 'poll' | 'retire' | 'delivery'): void {
  if (which === 'poll' && pollTimer != null) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
  if (which === 'retire' && retireTimer != null) {
    clearTimeout(retireTimer)
    retireTimer = null
  }
  if (which === 'delivery' && deliveryRetryTimer != null) {
    clearTimeout(deliveryRetryTimer)
    deliveryRetryTimer = null
  }
}

/** Idempotent: (re)plans one timer for the account's pending records, or parks until a record changes. */
export function ensureBridgeTransferPolling(account: string | null): void {
  const next = account?.toLowerCase() ?? null
  if (next !== pollAccount) {
    pollAccount = next
    // A notice describes one wallet's landing; it must not follow the user to another wallet.
    if (arrivals.length > 0) {
      arrivals = EMPTY_ARRIVALS
      notify()
    }
  }
  attachClientListeners()
  reschedulePoll()
}

/** Ask the lane right now instead of waiting for the next scheduled poll (a retry just landed). */
export function requestTransferRefresh(): void {
  if (pollAccount == null || tickInFlight) return
  clearTimer('poll')
  void tick()
}

/** Drop records whose clock ran out; persist the removal and refresh views. */
function pruneExpired(now: number): boolean {
  const kept = pruneTransferJournal(records, now)
  if (kept.length === records.length) return false
  records = kept
  const alive = new Set(records.map((record) => record.id))
  for (const id of Array.from(deliveryAttempts.keys())) {
    if (!alive.has(id)) deliveryAttempts.delete(id)
  }
  for (const id of Array.from(payloadSlots.keys())) {
    if (!alive.has(id)) payloadSlots.delete(id)
  }
  invalidateViews()
  void persistJournal(kept)
  return true
}

function reschedulePoll(): void {
  clearTimer('poll')
  const now = Date.now()
  if (pruneExpired(now)) notify()
  // Arrival retirement is its own clock: a later transfer still polling must not postpone it.
  scheduleRetire()
  scheduleDeliveryRetry()
  if (pollAccount == null) return
  const pending = pendingRecords(pollAccount, now)
  if (pending.length === 0) return
  const delay = Math.min(
    ...pending.map((record) =>
      record.state === 'untracked' ? UNTRACKED_RETRY_MS : nextArrivalPollDelayMs(now, record.confirmedAt),
    ),
  )
  pollTimer = setTimeout(() => {
    pollTimer = null
    void tick()
  }, delay)
}

/** Retire finished records on their own schedule: polling is not what removes them. */
function scheduleRetire(): void {
  clearTimer('retire')
  const expiries = records
    .filter((record) => record.state === 'arrived' && record.arrivedAt != null)
    .map((record) => record.arrivedAt! + ARRIVED_RETIRE_MS)
  if (expiries.length === 0) return
  const next = Math.min(...expiries)
  retireTimer = setTimeout(
    () => {
      retireTimer = null
      retireNow()
    },
    Math.max(0, next - Date.now()),
  )
}

function retireNow(): void {
  if (pruneExpired(Date.now())) {
    notify()
    notifyLivePresence()
  }
  scheduleRetire()
  scheduleDeliveryRetry()
}

/** Arrived records without a delivery hash get a widening log scan; the UI stays usable without it. */
function scheduleDeliveryRetry(): void {
  clearTimer('delivery')
  if (pollAccount == null || listeners.size === 0) return
  const due = records.filter(
    (record) =>
      record.account === pollAccount &&
      record.state === 'arrived' &&
      record.deliveredTxHash == null,
  )
  if (due.length === 0) return
  const nextAttempt = Math.min(...due.map((record) => deliveryAttempts.get(record.id) ?? 1))
  if (nextAttempt > DELIVERY_RETRY_DELAYS_MS.length) return
  deliveryRetryTimer = setTimeout(
    () => {
      deliveryRetryTimer = null
      void retryDeliveries()
    },
    DELIVERY_RETRY_DELAYS_MS[nextAttempt - 1],
  )
}

async function retryDeliveries(): Promise<void> {
  const account = pollAccount
  if (account == null || listeners.size === 0) return
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  if (deliveryRetryInFlight) return
  deliveryRetryInFlight = true
  try {
    await retryDeliveriesOnce(account)
  } finally {
    deliveryRetryInFlight = false
  }
}

async function retryDeliveriesOnce(account: string): Promise<void> {
  const candidates = records.filter(
    (record) =>
      record.account === account &&
      record.state === 'arrived' &&
      record.deliveredTxHash == null &&
      record.nonce != null &&
      record.receiver != null &&
      record.srcEid != null &&
      record.sender != null,
  )
  if (candidates.length === 0) {
    scheduleDeliveryRetry()
    return
  }
  const found = new Map<string, Hex>()
  const groups = new Map<
    string,
    { dstChainId: number; client: PublicClient; records: BridgeTransferRecord[] }
  >()
  for (const record of candidates) {
    const resolved = getClientChainConfig(record.dstChainId)
    const client = resolved.status === 'ok' ? getBrowserReadClient(record.dstChainId) : null
    if (client == null) continue
    const key = `${record.dstChainId}:${(record.receiver as string).toLowerCase()}:${record.srcEid}:${(record.sender as string).toLowerCase()}`
    const group = groups.get(key) ?? {
      dstChainId: record.dstChainId,
      client,
      records: [],
    }
    group.records.push(record)
    groups.set(key, group)
  }
  await Promise.all(
    [...groups.values()].map(async (group) => {
      const endpoint = await readCachedOftEndpoint(
        group.client,
        group.dstChainId,
        group.records[0]!.receiver as Hex,
      ).catch(() => null)
      if (endpoint == null) {
        for (const record of group.records) {
          deliveryAttempts.set(record.id, (deliveryAttempts.get(record.id) ?? 1) + 1)
        }
        return
      }
      const first = group.records[0]!
      const lane: InboundLane = {
        endpoint,
        dstOft: first.receiver as Hex,
        srcEid: first.srcEid!,
        sender: first.sender as Hex,
      }
      const maxAttempt = Math.max(
        ...group.records.map((record) =>
          Math.min(deliveryAttempts.get(record.id) ?? 1, DELIVERY_RETRY_LOOKBACKS.length),
        ),
      )
    try {
      const hashes = await readDeliveredTxHashes(
        group.client,
        endpoint,
        lane,
        group.records.map((record) => record.nonce!),
        DELIVERY_RETRY_LOOKBACKS[maxAttempt - 1],
      )
      for (const record of group.records) {
        const hash = hashes.get(record.nonce!)
        if (hash) found.set(record.id, hash)
      }
    } catch {
      // Transport failure: the next retry uses a wider window.
    }
      for (const record of group.records) {
        deliveryAttempts.set(record.id, (deliveryAttempts.get(record.id) ?? 1) + 1)
      }
    }),
  )
  if (found.size > 0) {
    records = records.map((record) => {
      const hash = found.get(record.id)
      return hash && record.deliveredTxHash == null
        ? { ...record, deliveredTxHash: hash }
        : record
    })
    records = await persistJournal(records)
    notify()
  }
  scheduleDeliveryRetry()
}

type LaneGroup = {
  dstChainId: number
  client: PublicClient
  lane: InboundLane
  records: BridgeTransferRecord[]
}

/**
 * One polling round. Arrival reads are grouped by lane (one `lazyInboundNonce` per lane, then a
 * payload-hash read only for the records that lane has passed); untracked records retry their
 * own source receipt. Any read failure skips its lane/record and leaves the state untouched.
 */
async function tick(): Promise<void> {
  if (tickInFlight) return
  tickInFlight = true
  const hadListeners = listeners.size > 0
  try {
    await runTick(hadListeners)
  } finally {
    tickInFlight = false
  }
}

async function runTick(hadListeners: boolean): Promise<void> {
  const account = pollAccount
  if (account == null) return
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    reschedulePoll()
    return
  }
  const now = Date.now()
  pruneExpired(now)
  const pending = pendingRecords(account, now)
  const updates = new Map<string, BridgeTransferRecord>()
  const arrivedByGroup = new Map<LaneGroup, BridgeTransferRecord[]>()
  let sawArrival = false
  let slotChanged = false

  const groups = new Map<string, LaneGroup>()
  for (const record of pending) {
    if (
      record.state !== 'transit' ||
      record.nonce == null ||
      record.receiver == null ||
      record.srcEid == null ||
      record.sender == null
    ) {
      continue
    }
    const resolved = getClientChainConfig(record.dstChainId)
    if (resolved.status !== 'ok') continue
    const client = getBrowserReadClient(record.dstChainId)
    if (client == null) continue
    // A lane is (receiver, srcEid, sender): two source chains into the same destination OFT
    // are different lanes and must never share a nonce/slot read.
    const key = `${record.dstChainId}:${record.receiver}:${record.srcEid}:${record.sender.toLowerCase()}`
    let group = groups.get(key)
    if (group == null) {
      let endpoint: Hex
      try {
        endpoint = await readCachedOftEndpoint(client, record.dstChainId, record.receiver as Hex)
      } catch {
        continue
      }
      group = {
        dstChainId: record.dstChainId,
        client,
        lane: {
          endpoint,
          dstOft: record.receiver as Hex,
          srcEid: record.srcEid,
          sender: record.sender as Hex,
        },
        records: [],
      }
      groups.set(key, group)
    }
    group.records.push(record)
  }

  // Issue every lane read in the same tick so viem's Multicall3 batching can aggregate them.
  const groupList = Array.from(groups.values())
  const laneNonces = await Promise.all(
    groupList.map(async (group) => {
      try {
        return await readInboundLane(group.client, group.lane)
      } catch {
        return null
      }
    }),
  )
  await Promise.all(
    groupList.flatMap((group, index) => {
      const lazyNonce = laneNonces[index]
      if (lazyNonce == null) return []
      return group.records.map(async (record) => {
        try {
          // Past the retry threshold the slot answers "can a manual retry land at all", so it is
          // read even though the lane has not passed this nonce yet (a verified-but-unexecuted
          // message never advances it). Before that the extra read is skipped.
          const pastRetry = now - record.confirmedAt >= BRIDGE_RETRY_AFTER_MS
          if (BigInt(record.nonce!) > lazyNonce && !pastRetry) return
          const slot = await readInboundPayloadHash(group.client, group.lane, record.nonce!)
          // Same predicate as the click preflight: a zero slot is executed and a LayerZero
          // nil sentinel is not executable until re-verified, so neither is retry-ready.
          const held = retryStillPending(slot)
          if (payloadSlots.get(record.id) !== held) {
            payloadSlots.set(record.id, held)
            slotChanged = true
          }
          if (isBridgeArrived(lazyNonce, slot, record.nonce!)) {
            const arrived = {
              ...record,
              state: 'arrived' as const,
              arrivedAt: now,
              deliveredTxHash: null,
            }
            updates.set(record.id, arrived)
            const landed = arrivedByGroup.get(group) ?? []
            landed.push(arrived)
            arrivedByGroup.set(group, landed)
            sawArrival = true
          }
        } catch {
          // Transport failure: keep the previous state; the next tick retries.
        }
      })
    }),
  )

  // One bounded PacketDelivered log scan per lane that just landed; a missing hash stays null.
  await Promise.all(
    Array.from(arrivedByGroup, async ([group, landed]) => {
      try {
        const hashes = await readDeliveredTxHashes(
          group.client,
          group.lane.endpoint,
          group.lane,
          landed.map((record) => record.nonce!),
        )
        for (const record of landed) {
          const hash = hashes.get(record.nonce!)
          if (hash) updates.set(record.id, { ...record, deliveredTxHash: hash })
        }
      } catch {
        // Logs unavailable: the arrival still stands, the notice just has no destination link.
      }
    }),
  )

  await Promise.all(
    pending
      .filter((record) => record.state === 'untracked')
      .map(async (record) => {
        const client = getBrowserReadClient(record.srcChainId)
        if (client == null) return
        try {
          const receipt = (await client.getTransactionReceipt({ hash: record.id as Hex })) as {
            status?: string
            logs?: readonly ReceiptLogView[]
          } | null
          if (receipt?.status !== 'success' || receipt.logs == null) return
          const rebuilt = buildBridgeTransferRecord({
            srcTxHash: record.id as Hex,
            account: record.account as Hex,
            srcChainId: record.srcChainId,
            dstChainId: record.dstChainId,
            dstEid: record.dstEid ?? 0,
            token: record.token as Hex,
            symbol: record.symbol,
            tokenKind: record.tokenKind,
            typedAmountLD: BigInt(record.amountLD),
            decimals: record.decimals,
            receiptLogs: receipt.logs,
            // Stored at confirmation: the retry rebuilds the same record, so both stamps stay put.
            now: record.broadcastAt,
          })
          if (rebuilt.state === 'transit') updates.set(record.id, rebuilt)
        } catch {
          // Receipt not readable yet: keep the untracked record for the next tick.
        }
      }),
  )

  if (updates.size > 0) {
    const next = records.map((record) => updates.get(record.id) ?? record)
    records = await persistJournal(next)
    if (listeners.size > 0) notifyLivePresence()
    if (sawArrival) {
      notifyVerseWrite()
      // Arrival is an event the user did not trigger: it gets a quiet notice, never a dialog.
      // While the status window is open the list itself already shows the change.
      const accountUnchanged = pollAccount === account
      if (accountUnchanged && !windowState.open && (!hadListeners || listeners.size > 0)) {
        const landed = Array.from(updates.values())
          .filter((record) => record.state === 'arrived')
          .map((record) => ({
            id: record.id,
            symbol: record.symbol,
            amountLD: record.amountLD,
            decimals: record.decimals,
            dstChainId: record.dstChainId,
            arrivedAt: record.arrivedAt ?? Date.now(),
            deliveredTxHash: record.deliveredTxHash ?? null,
          }))
        const landedIds = new Set(landed.map((notice) => notice.id))
        arrivals = [
          ...arrivals.filter((notice) => !landedIds.has(notice.id)),
          ...landed,
        ].slice(-ARRIVAL_NOTICE_CAP)
      }
    }
  }
  // A changed slot flips a row's retry button: rebuild the cached views so the next render sees it.
  if (slotChanged) invalidateViews()
  // Every round refreshes the views: `transit → delayed → stuck` are clock-driven, and a round
  // that found nothing still moved the clock.
  // A round that began with subscribers and lost the last one mid-await must not re-arm itself.
  if (hadListeners && listeners.size === 0) return
  notify()
  reschedulePoll()
}

export function openTransferWindow(source: 'button' | 'send' = 'button'): void {
  windowState = { open: true, source }
  notify()
  // The retry button hangs on a lane read: ask now so the list opens with the current answer
  // instead of whatever the last scheduled poll saw (up to a minute old on a late record).
  requestTransferRefresh()
}

export function closeTransferWindow(): void {
  if (!windowState.open) return
  windowState = CLOSED_WINDOW
  notify()
}

export function useTransferWindow(): TransferWindowState {
  const address = useAccountCenter().address
  const previous = useRef(address)
  useEffect(() => {
    // The window describes one wallet's transfers: a wallet switch closes it, and switching back
    // does not reopen it.
    if (previous.current === address) return
    previous.current = address
    closeTransferWindow()
  }, [address])
  return useSyncExternalStore(subscribeBridgeTransfers, () => windowState, () => CLOSED_WINDOW)
}

const serverViews = () => EMPTY_VIEWS

export function useBridgeTransfers(): readonly BridgeTransferView[] {
  const address = useAccountCenter().address
  useEffect(() => {
    ensureJournalLoaded()
    ensureBridgeTransferPolling(address)
  }, [address])
  const views = useSyncExternalStore(subscribeBridgeTransfers, () => getBridgeTransfers(address), serverViews)
  const pending = views.some((view) => view.phase !== 'arrived')
  const presence = useLivePresence()
  useEffect(() => {
    presence.publishLiveTransfers(pending)
  }, [pending, presence])
  return views
}

/** Record a just-confirmed send once, then open the status window by itself. */
export function useRecordBridgeTransfer(draft: BridgeTransferDraft | null): void {
  const recorded = useRef<string | null>(null)
  useEffect(() => {
    if (draft == null) return
    const id = draft.srcTxHash.toLowerCase()
    if (recorded.current === id) return
    recorded.current = id
    void recordBridgeTransfer(buildBridgeTransferRecord(draft))
    openTransferWindow('send')
  }, [draft])
}

export function getTransferArrivals(): readonly TransferArrivalNotice[] {
  return arrivals
}

export function dismissTransferArrival(id: string): void {
  if (!arrivals.some((notice) => notice.id === id)) return
  arrivals = arrivals.filter((notice) => notice.id !== id)
  notify()
}

export function useTransferArrivals(): readonly TransferArrivalNotice[] {
  return useSyncExternalStore(subscribeBridgeTransfers, getTransferArrivals, () => EMPTY_ARRIVALS)
}

/** Tests only: drop timers, listeners and memory so each case starts from a cold store. */
export function resetBridgeTransferStoreForTests(): void {
  clearTimer('poll')
  clearTimer('retire')
  clearTimer('delivery')
  detachClientListeners()
  deliveryAttempts.clear()
  listeners.clear()
  records = []
  invalidateViews()
  endpointCache.clear()
  payloadSlots.clear()
  pollAccount = null
  journalLoaded = false
  tickInFlight = false
  windowState = CLOSED_WINDOW
  arrivals = EMPTY_ARRIVALS
}
