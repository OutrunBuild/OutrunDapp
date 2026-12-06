'use client'

// Data-visible write signal for personal-value probes. A confirmed write is not yet a
// readable write: probes read through credential-free public RPC endpoints, which are
// load-balanced and routinely answer from a backend that has not synced the just-confirmed
// block. This store therefore separates the two moments:
//
// - the optimistic layer (the shared refund flow's confirmed outcome) updates local state at
//   once on the transaction confirmation;
// - the data layer is woken when the write's receipt is actually served by the read channel
//   (`getTransactionReceipt` succeeds), so the first re-read is conditioned on the write being
//   visible instead of racing it. The old implementation approximated this with fixed
//   +3s/+8s bumps; the fixed 3s was the visible delay on every write whose first read missed.
//
// Receipt visibility is polled at 400ms up to 8s; the 3s/8s fallback bumps remain for a read
// channel that cannot serve the receipt, and a visible receipt still gets one late
// confirmation on the 8s horizon (the receipt and the state read can land on different
// load-balanced backends). A newer write cancels the previous run, so this stays a bounded
// burst per write, never an open-ended poll.
import { useSyncExternalStore } from 'react'
import type { Hex } from 'viem'

import { getBrowserReadClient } from '@/lib/web3/browser-rpc'

import { invalidateStaticReads } from '@/lib/web3/execution-reads'
import { invalidateUndeployedVerseSession } from './write-session'

/** The confirmed write's identity, when the caller has one: a stage advance is the one write
 *  that deploys verse contracts, so it also retires the client-side execution caches. */
export type VerseWriteNotice = {
  /** Chain the confirmed write landed on (the receipt poll's chain). */
  chainId: number
  /** Verse-scoped writes only; portfolio writes leave it out. */
  verseId?: string
  stageOnly?: 'locked' | 'refund'
  /** The write's receipt hash. Probes wait for this receipt to become visible on the browser
   *  read channel; absent = the caller asserts the write is already visible (cross-chain
   *  arrival) and the legacy fallback window applies. */
  txHash?: string
}

let nonce = 0
const listeners = new Set<() => void>()

/** Receipt visibility poll: 400ms is the read channel's practical catch-up quantum; the 3s
 *  fallback keeps the pre-existing worst case, the 8s deadline bounds a dead channel. */
const SETTLE_POLL_MS = 400
const SETTLE_FALLBACK_MS = 3_000
const SETTLE_DEADLINE_MS = 8_000
/** A visibility bump closer than this to the deadline is already the settled read; scheduling
 *  the late confirmation would only duplicate the probe batch. */
const SETTLE_LATE_MIN_MS = 1_000

type SettleRun = {
  chainId: number | null
  txHash: string | null
  startedAt: number
  visible: boolean
  timers: Set<ReturnType<typeof setTimeout>>
}

let settle: SettleRun | null = null

/** Bump once and wake every subscribed probe. */
function bump(): void {
  nonce += 1
  for (const listener of listeners) listener()
}

function clearRun(run: SettleRun): void {
  for (const timer of run.timers) clearTimeout(timer)
  run.timers.clear()
}

function schedule(run: SettleRun, delay: number, fire: () => void): void {
  const timer = setTimeout(() => {
    run.timers.delete(timer)
    if (settle !== run) return
    fire()
  }, delay)
  run.timers.add(timer)
}

/** Poll the browser read channel until it serves the write's receipt, then wake the probes
 *  once. The fallback timers keep the old 3s/8s worst case if the channel is unreadable. */
function pollReceipt(run: SettleRun): void {
  const { chainId, txHash } = run
  if (chainId == null || txHash == null) return
  let client: ReturnType<typeof getBrowserReadClient>
  try {
    client = getBrowserReadClient(chainId)
  } catch {
    // An unreadable chain config is the same as a missing channel: the fallback window owns
    // the refresh, and a write confirmation must never throw from this signal.
    return
  }
  if (client == null) return
  let request: Promise<unknown>
  try {
    request = client.getTransactionReceipt({ hash: txHash as Hex })
  } catch {
    return
  }
  void request.then(
    () => {
      if (settle !== run || run.visible) return
      run.visible = true
      clearRun(run)
      bump()
      // One late confirmation on the old 8s horizon: the receipt and the state read can land
      // on different load-balanced backends, so visibility is strong evidence, not proof. A
      // newer write cancels this run (the run stays `settle` until the backstop or teardown).
      const remaining = SETTLE_DEADLINE_MS - (Date.now() - run.startedAt)
      if (remaining <= SETTLE_LATE_MIN_MS) {
        settle = null
        return
      }
      schedule(run, remaining, () => {
        if (settle !== run) return
        bump()
        clearRun(run)
        settle = null
      })
    },
    () => {
      if (settle !== run || run.visible) return
      if (Date.now() - run.startedAt >= SETTLE_DEADLINE_MS) return
      schedule(run, SETTLE_POLL_MS, () => pollReceipt(run))
    },
  )
}

/** Bumped once the write is visible to the probes' read channel (plus fallback bumps when the
 *  receipt cannot be observed); called from two places only: the tx center chokepoint, and the
 *  cross-chain transfer store at the moment a transfer's arrival is first seen (the
 *  destination balance is a write the tx center never saw).
 *
 * A stage-advance notice additionally drops the warmed write session and static reads for that
 * verse: `changeStage` is where PT/YT, LP and governance components deploy, so a session
 * resolved before it holds zero addresses that never self-correct. */
export function notifyVerseWrite(notice?: VerseWriteNotice): void {
  if (notice?.stageOnly != null) {
    if (notice.verseId != null) invalidateUndeployedVerseSession(notice.verseId)
    invalidateStaticReads(notice.chainId)
  }
  if (settle != null) clearRun(settle)
  // No subscribers = nobody to wake: skip the receipt poll and its timers entirely.
  if (listeners.size === 0) {
    settle = null
    return
  }
  const run: SettleRun = {
    chainId: notice?.chainId ?? null,
    txHash: notice?.txHash ?? null,
    startedAt: Date.now(),
    visible: false,
    timers: new Set(),
  }
  settle = run
  if (run.chainId == null || run.txHash == null) {
    // No receipt to wait on: the caller's event is already the visibility condition
    // (cross-chain arrival), or the write path gave us no hash. Preserve the old window.
    bump()
  } else {
    pollReceipt(run)
  }
  schedule(run, SETTLE_FALLBACK_MS, () => {
    // The receipt has not shown up yet: run the probes on the old 3s rhythm, and let the
    // visibility poll still deliver the fresh re-read if the channel catches up.
    if (!run.visible) bump()
  })
  schedule(run, SETTLE_DEADLINE_MS, () => {
    // Hard deadline: a dead channel must not silence the refresh.
    if (!run.visible) bump()
    clearRun(run)
    settle = null
  })
}

/** Subscribe to data-visible write bumps; returns the unsubscribe function. */
export function subscribeVerseWrites(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    // Last consumer left (page teardown): the pending run has nobody to wake — drop it so
    // module state stays fully bounded.
    if (listeners.size === 0 && settle != null) {
      clearRun(settle)
      settle = null
    }
  }
}

/** Current data-visible write nonce — changes when a confirmed write becomes readable on the
 *  probes' read channel (and on its fallback bumps). useSyncExternalStore closes the
 *  bump-between-render-and-subscribe window the manual useState+subscribe version left open,
 *  and the shared getter doubles as the server snapshot (module nonce starts at 0 on both
 *  sides, so hydration stays consistent). */
export function useVerseWriteNonce(): number {
  const getSnapshot = () => nonce
  return useSyncExternalStore(subscribeVerseWrites, getSnapshot, getSnapshot)
}

/** Test seam: the module-level run would leak across cases otherwise. */
export function resetVerseWriteSignalForTests(): void {
  if (settle != null) clearRun(settle)
  settle = null
  nonce = 0
}
