// Click-path timing (docs/engineering/performance.md · 点击链路 RPC 预算): two measures on the
// Performance timeline — click → confirm window open, and window open → network fee landed —
// so the two waits the user feels can be read before and after a change (`readTxTiming()`, the
// devtools Performance panel, or the dev console line printed when the fee lands). The click
// is the last activation of a button anywhere on the page (pointer or keyboard), so no write
// entry instruments its own CTA. Development only: production keeps no listener and draws no
// marks.

/** `clickToOpen` is null when the window was not opened by a button activation a moment
 *  earlier (a restored session, an effect-driven open): the fee wait is still reported. */
export type TxTiming = { clickToOpen: number | null; openToFee: number }

/** An activation older than this is not the click this window answers. */
const MAX_CLICK_GAP_MS = 10_000

const dev = process.env.NODE_ENV !== 'production'
let listening = false
let activatedAt: number | null = null
let openedAt: number | null = null
let clickToOpen: number | null = null
let feeMarked = false
let last: TxTiming | null = null

function onActivation(event: Event): void {
  // Only a control activation counts: clicking into the amount field is not the click the
  // confirm window answers.
  const target = event.target as HTMLElement | null
  if (target?.closest?.('button, [role="button"], [role="menuitem"]')) {
    activatedAt = performance.now()
  }
}

function listen(): void {
  if (listening) return
  listening = true
  window.addEventListener('click', onActivation, true)
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      onActivation(event)
    },
    true,
  )
}

function measure(name: string, start: number, end: number): void {
  if (typeof performance.measure !== 'function') return
  try {
    performance.measure(name, { start, end })
  } catch {
    // A timeline without user-timing buffers is no reason to break a write.
  }
}

// The listener must already be running when the click lands, so development starts it on load.
if (dev && typeof window !== 'undefined') listen()

/** The confirm window opened for a write: closes the first measure, starts the second. */
export function markTxOpen(): void {
  if (!dev) return
  const now = performance.now()
  openedAt = now
  feeMarked = false
  last = null
  clickToOpen = activatedAt != null && now - activatedAt < MAX_CLICK_GAP_MS ? now - activatedAt : null
  if (clickToOpen != null) measure('outrun:tx click→open', activatedAt!, now)
}

/** The network fee landed in the open window: closes the second measure. */
export function markTxFee(): void {
  if (!dev || feeMarked || openedAt == null) return
  feeMarked = true
  const openToFee = performance.now() - openedAt
  measure('outrun:tx open→fee', openedAt, openedAt + openToFee)
  last = { clickToOpen, openToFee }
  // The console line is for the person measuring in `next dev`; a test run stays quiet.
  if (process.env.NODE_ENV === 'development') {
    const click = clickToOpen != null ? `${Math.round(clickToOpen)}ms` : 'n/a'
    console.info(`[tx] click→open ${click} · open→fee ${Math.round(openToFee)}ms`)
  }
}

/** The last completed pair, or null while a window is still waiting for its fee. */
export function readTxTiming(): TxTiming | null {
  return last
}
