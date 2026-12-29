'use client'

import { Activity, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

import type { Locale } from '@/lib/data/site-data'
import type { VerseTabData } from '@/lib/data/verse-tab-load'

import { AccountCenterContext } from '../global/account-center-context'
import { getCopy } from '../global/copy'
import { useClaimTabAvailable } from './claim-center'
import { buildVerseTabPanelClient } from './verse-tab-client'
import { isAccountMismatched } from './verse-tab-account-strip'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Button } from '@/components/ui/button'

export type VerseTabKey = 'liquidity' | 'pol' | 'vault' | 'dao' | 'claim'

/** Identifiers the tab-data route binds its reads to (validated server-side again). */
export type VerseTabRequestInfo = {
  verseId: string
  chainId: number
  stage?: 'locked' | 'unlocked'
  locale: Locale
  initialView?: 'withdraw'
  /** Account the SSR payload was read for; a different connected wallet flips the
   *  panel cache scope (see verse-tab-account-strip.ts). */
  ssrAccount?: string | null
}

/** Test/mount injection point: resolves one panel's data without the route fetch. */
export type VerseTabDataLoader = (tab: VerseTabKey) => Promise<VerseTabData | null>

const TAB_ORDER: readonly VerseTabKey[] = ['liquidity', 'pol', 'vault', 'dao', 'claim']

/** The first-contentful-paint boundary above which the browser is already having a slow first
 *  screen (web.dev LCP "good" upper bound, 2.5 s); below it, idle tab prefetch is allowed. */
export const FAST_FIRST_PAINT_MS = 2_500

export type AutoPrefetchSignals = {
  saveData?: boolean
  effectiveType?: string
  firstContentfulPaintMs?: number | null
}

/** Whether the post-first-paint background prefetch may run. Save-Data and 2G-class networks
 *  skip automatic prefetch (intent/click still loads); a slow first paint skips it too, so
 *  the hidden tabs never compete with a first screen that is already behind. */
export function autoPrefetchAllowed(signals: AutoPrefetchSignals): boolean {
  if (signals.saveData) return false
  if (signals.effectiveType === 'slow-2g' || signals.effectiveType === '2g') return false
  if (
    signals.firstContentfulPaintMs != null &&
    signals.firstContentfulPaintMs > FAST_FIRST_PAINT_MS
  ) {
    return false
  }
  return true
}

type NetworkInformationLike = {
  saveData?: boolean
  effectiveType?: string
}

function readAutoPrefetchSignals(): AutoPrefetchSignals {
  const nav =
    typeof navigator === 'undefined'
      ? undefined
      : (navigator as Navigator & { connection?: NetworkInformationLike })
  let firstContentfulPaintMs: number | null | undefined
  try {
    const entry = performance
      .getEntriesByType?.('paint')
      .find((paint) => paint.name === 'first-contentful-paint')
    if (entry) firstContentfulPaintMs = entry.startTime
  } catch {
    // Performance paint entries are optional; absence leaves the time check neutral.
  }
  return {
    saveData: nav?.connection?.saveData,
    effectiveType: nav?.connection?.effectiveType,
    firstContentfulPaintMs,
  }
}

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number
  cancelIdleCallback?: (id: number) => void
}

function scheduleIdle(task: () => void): () => void {
  const view = window as IdleWindow
  if (typeof view.requestIdleCallback === 'function') {
    const id = view.requestIdleCallback(task, { timeout: 1_500 })
    return () => view.cancelIdleCallback?.(id)
  }
  const id = window.setTimeout(task, 1)
  return () => window.clearTimeout(id)
}

function panelsFromChildren(
  children: Partial<Record<VerseTabKey, ReactNode>> | undefined,
): Partial<Record<VerseTabKey, ReactNode>> {
  const panels: Partial<Record<VerseTabKey, ReactNode>> = {}
  if (children == null) return panels
  for (const key of TAB_ORDER) {
    const node = children[key]
    if (node !== undefined) panels[key] = node
  }
  return panels
}

/**
 * Tab container: Locked/Unlocked detail page = head card (=Overview) + trade desk +
 * Liquidity/POL/Yield Vault/DAO/Claim Center. The initial panel(s) arrive as RSC children;
 * hidden panels load on demand from the tab-data route (`/api/verse-tab`, plain fetch) and
 * cache in this page's memory, keyed by the page/verse/view-chain/locale scope. Route
 * fetches are independent, so no tab ever waits behind another tab's slow read. A write never unmounts
 * the active panel: client probes subscribe to the write signal themselves, and when the fresh
 * server render lands the active hidden panel is refreshed in place (old panel stays mounted
 * until the fresh node resolves, preserving dialogs/inputs and success feedback).
 * Intent (pointerenter/focus/touchstart) prefetches the hovered tab; after a fast first paint
 * on a network that is not Save-Data/2G, the remaining tabs are prefetched sequentially while
 * idle. A slow or constrained first screen skips the automatic pass and relies on intent/click.
 *
 * The claim tab is standing inside ClaimCenterProvider; the claimAvailable gate and deferred
 * activation remain the fail-safe contract for a mount outside that provider. The fifth tab
 * carries a live count badge (rendered by the page inside the claim-center provider).
 * initialTab=URL ?tab= deep link (passed in after server-side whitelist validation): used as
 * the controlled initial value, and on mount it scrolls the tab area into view — otherwise the
 * viewport stays at the page top and the tab switch is invisible.
 */
export function VerseTabs({
  locale,
  children,
  initialTab,
  claimBadge,
  tabRequest,
  loadTabData,
  cacheKey = '',
}: {
  locale: Locale
  children?: Partial<Record<VerseTabKey, ReactNode>>
  initialTab?: VerseTabKey
  /** Claim-count badge node for the fifth tab item (null = plain tab) */
  claimBadge?: ReactNode
  /** Route identifiers for hidden-panel data; absent keeps the legacy eager-children mode (tests/mounts). */
  tabRequest?: VerseTabRequestInfo
  /** Injected data loader (tests); production fetches the tab-data route from `tabRequest`. */
  loadTabData?: VerseTabDataLoader
  /** Page/verse/view-chain/locale scope; changing it drops the client panel cache. */
  cacheKey?: string
}) {
  const copy = getCopy(locale)
  const deskCopy = copy.verseDesk
  const claimAvailable = useClaimTabAvailable()
  const [tab, setTab] = useState<VerseTabKey>(initialTab ?? 'liquidity')
  const tabRef = useRef(tab)
  tabRef.current = tab
  const [panels, setPanels] = useState<Partial<Record<VerseTabKey, ReactNode>>>(() =>
    panelsFromChildren(children),
  )
  const panelsRef = useRef(panels)
  panelsRef.current = panels
  const [pending, setPending] = useState<Partial<Record<VerseTabKey, true>>>({})
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const [failed, setFailed] = useState<Partial<Record<VerseTabKey, true>>>({})
  const failedRef = useRef(failed)
  failedRef.current = failed
  const [serverRevision, setServerRevision] = useState(0)
  const childrenRef = useRef(children)
  childrenRef.current = children
  const previousChildrenRef = useRef(children)
  // Direct context read (null-safe outside the provider): the connected wallet identity
  // scopes the panel cache. A switch to a wallet the cookie does not name (refused cookie)
  // flips the scope, dropping cached panels instead of mixing two accounts' numbers.
  const account = useContext(AccountCenterContext)
  const walletAddress = account?.connected ? account.address : null
  const accountMismatch = isAccountMismatched(walletAddress, tabRequest?.ssrAccount)
  const scopeKey = `${cacheKey}|${accountMismatch ? 'account-mismatch' : ''}`
  const [panelScope, setPanelScope] = useState(scopeKey)
  const lastScopeRef = useRef(scopeKey)
  const lastRevisionRef = useRef(serverRevision)
  const requestRef = useRef(tabRequest)
  requestRef.current = tabRequest
  const dataLoaderRef = useRef(loadTabData)
  dataLoaderRef.current = loadTabData
  const hasLoader = tabRequest != null || loadTabData != null
  const inflightRef = useRef(new Map<VerseTabKey, Promise<void>>())
  const controllersRef = useRef(new Map<VerseTabKey, AbortController>())
  const generationRef = useRef(0)
  const sectionRef = useRef<HTMLElement>(null)
  const claimDeepLink = useRef(initialTab === 'claim')
  // Any user-driven tab click disarms the pending ?tab=claim activation: the link must
  // honor intent, not yank the user back after they navigated elsewhere while reading.
  const userNavigated = useRef(false)

  const setPanelMap = useCallback((next: Partial<Record<VerseTabKey, ReactNode>>) => {
    panelsRef.current = next
    setPanels(next)
  }, [])

  const loadNode = useCallback(async (key: VerseTabKey, signal: AbortSignal): Promise<ReactNode | null> => {
    const injected = dataLoaderRef.current
    if (injected) {
      const data = await injected(key)
      return data ? buildVerseTabPanelClient(data) : null
    }
    const request = requestRef.current
    if (!request) return null
    const params = new URLSearchParams({
      verseId: request.verseId,
      chain: String(request.chainId),
      tab: key,
      locale: request.locale,
    })
    if (request.stage) params.set('stage', request.stage)
    if (request.initialView) params.set('initialView', request.initialView)
    const response = await fetch(`/api/verse-tab?${params.toString()}`, { signal })
    if (!response.ok) return null
    const data = (await response.json()) as VerseTabData
    return buildVerseTabPanelClient(data)
  }, [])

  const ensureLoaded = useCallback((key: VerseTabKey, force = false): Promise<void> => {
    if (!requestRef.current && !dataLoaderRef.current) return Promise.resolve()
    const hasPanel = Object.prototype.hasOwnProperty.call(panelsRef.current, key)
    if (hasPanel && !force && !failedRef.current[key]) return Promise.resolve()
    const existing = inflightRef.current.get(key)
    if (existing) return existing
    const generation = generationRef.current
    if (!hasPanel || failedRef.current[key]) {
      const nextPending = { ...pendingRef.current, [key]: true as const }
      pendingRef.current = nextPending
      setPending(nextPending)
    }
    const controller = new AbortController()
    controllersRef.current.set(key, controller)
    // Register the run before its cleanup can fire, even if a loader throws synchronously.
    const task = (async () => loadNode(key, controller.signal))()
      .catch(() => null)
      .then((node) => {
        if (generation !== generationRef.current) return
        inflightRef.current.delete(key)
        controllersRef.current.delete(key)
        if (node == null) {
          // Keep the mounted draft/receipt, but hide the stale data and actions until retry.
          failedRef.current = { ...failedRef.current, [key]: true }
          setFailed(failedRef.current)
        } else {
          setPanelMap({ ...panelsRef.current, [key]: node })
          if (failedRef.current[key]) {
            const nextFailed = { ...failedRef.current }
            delete nextFailed[key]
            failedRef.current = nextFailed
            setFailed(nextFailed)
          }
        }
        if (pendingRef.current[key]) {
          const nextPending = { ...pendingRef.current }
          delete nextPending[key]
          pendingRef.current = nextPending
          setPending(nextPending)
        }
      })
    inflightRef.current.set(key, task)
    return task
  }, [loadNode, setPanelMap])

  // Server children arrive on the initial render and again after a router.refresh; they are
  // the freshest server-rendered panels and replace any client-cached copy for those keys.
  // A new children object after mount means a fresh server render: bump the revision so the
  // active hidden panel refreshes from the post-invalidation server view.
  useEffect(() => {
    if (children == null) return
    const next = { ...panelsRef.current }
    let changed = false
    for (const key of TAB_ORDER) {
      const node = children[key]
      if (node !== undefined && next[key] !== node) {
        next[key] = node
        changed = true
      }
    }
    if (changed) setPanelMap(next)
    if (previousChildrenRef.current !== children) {
      previousChildrenRef.current = children
      // A simultaneous scope change already invalidates the cache; avoid a duplicate reload.
      // lastScopeRef is still the previous scope here: the scope effect below runs after this one.
      const scopeChanged = lastScopeRef.current !== scopeKey
      if (!scopeChanged && (requestRef.current || dataLoaderRef.current)) {
        setServerRevision((revision) => revision + 1)
      }
    }
  }, [children, scopeKey, setPanelMap])

  const invalidation = `${scopeKey}|${serverRevision}`

  // Scope move (view chain / verse / locale): hard reset immediately — rows from the previous
  // scope must never render beside the new scope. The render-time panelScope guard hides them
  // before this effect runs.
  useEffect(() => {
    if (lastScopeRef.current === scopeKey) return
    lastScopeRef.current = scopeKey
    generationRef.current += 1
    controllersRef.current.forEach((controller) => controller.abort())
    controllersRef.current.clear()
    inflightRef.current.clear()
    const base = panelsFromChildren(childrenRef.current)
    panelsRef.current = base
    setPanels(base)
    setPanelScope(scopeKey)
    pendingRef.current = {}
    setPending({})
    failedRef.current = {}
    setFailed({})
  }, [scopeKey])

  // Fresh server render in the same scope (post-write router.refresh): drop inactive cached
  // panels so they reload fresh on the next visit, keep the active hidden panel mounted, and
  // refresh it in place so dialogs/forms/success feedback survive while the server data lands.
  useEffect(() => {
    if (lastRevisionRef.current === serverRevision) return
    lastRevisionRef.current = serverRevision
    generationRef.current += 1
    controllersRef.current.forEach((controller) => controller.abort())
    controllersRef.current.clear()
    inflightRef.current.clear()
    const base = panelsFromChildren(childrenRef.current)
    const active = tabRef.current
    const activeInBase = Object.prototype.hasOwnProperty.call(base, active)
    const hadActivePanel = Object.prototype.hasOwnProperty.call(panelsRef.current, active)
    const next = { ...base }
    if (hadActivePanel && !activeInBase) next[active] = panelsRef.current[active]
    panelsRef.current = next
    setPanels(next)
    pendingRef.current = {}
    setPending({})
    // A new revision is not a successful retry. Never uncover a previously failed panel
    // before its replacement has actually arrived.
    failedRef.current = !activeInBase && failedRef.current[active] ? { [active]: true } : {}
    setFailed(failedRef.current)
    if (!activeInBase) void ensureLoaded(active, true)
  }, [serverRevision, ensureLoaded])

  // Route fetches are independent: a selected tab starts immediately, even while another
  // tab's read is still in flight. The generation guard in ensureLoaded drops late panels
  // for abandoned selections; the visible panel always follows the latest click.
  useEffect(() => {
    if (!requestRef.current && !dataLoaderRef.current) return
    if (tab === 'claim' && !claimAvailable) return
    if (Object.prototype.hasOwnProperty.call(panelsRef.current, tab) && !failedRef.current[tab]) return
    void ensureLoaded(tab)
  }, [tab, claimAvailable, invalidation, ensureLoaded])

  // Abort every in-flight tab fetch on unmount so a dead page never resolves into state.
  useEffect(() => {
    const controllers = controllersRef.current
    return () => {
      controllers.forEach((controller) => controller.abort())
      controllers.clear()
    }
  }, [])

  // Adaptive background prefetch: only after a fast first paint and only on networks that did
  // not ask to save data; sequential so one hidden panel never stampedes the server. The
  // effect freezes the starting tab/order and stops if the cache generation is invalidated.
  useEffect(() => {
    if (!requestRef.current && !dataLoaderRef.current) return
    if (!autoPrefetchAllowed(readAutoPrefetchSignals())) return
    let cancelled = false
    let cancelIdle: (() => void) | undefined
    const generation = generationRef.current
    const active = tabRef.current
    const keys = TAB_ORDER.filter(
      (key) => key !== active && (key !== 'claim' || claimAvailable),
    )
    const scheduleNext = (index: number) => {
      cancelIdle?.()
      cancelIdle = scheduleIdle(() => {
        cancelIdle = undefined
        void runFrom(index)
      })
    }
    const runFrom = async (index: number): Promise<void> => {
      let cursor = index
      while (cursor < keys.length) {
        if (cancelled || generationRef.current !== generation) return
        if (inflightRef.current.size > 0) {
          await Promise.all(inflightRef.current.values())
          if (!cancelled && generationRef.current === generation) scheduleNext(cursor)
          return
        }
        const key = keys[cursor++]!
        if (Object.prototype.hasOwnProperty.call(panelsRef.current, key) || failedRef.current[key]) {
          continue
        }
        await ensureLoaded(key)
        if (cancelled || generationRef.current !== generation) return
        scheduleNext(cursor)
        return
      }
    }
    scheduleNext(0)
    return () => {
      cancelled = true
      cancelIdle?.()
    }
  }, [ensureLoaded, claimAvailable, invalidation])

  // Visibility fallback (outside-the-provider contract): if the claim item is ever withheld
  // while active, the bar must keep a valid selection.
  useEffect(() => {
    if (tab === 'claim' && !claimAvailable) setTab('liquidity')
  }, [tab, claimAvailable])

  // One-shot deferred deep-link activation (outside-the-provider contract): ?tab=claim
  // arriving before the tab becomes available is honored once it appears — unless the user
  // already navigated manually in the meantime. The mount scroll already aligned the
  // section, so no re-scroll here.
  useEffect(() => {
    if (claimDeepLink.current && claimAvailable && !userNavigated.current) {
      claimDeepLink.current = false
      setTab('claim')
    }
  }, [claimAvailable])

  useEffect(() => {
    if (!initialTab) return
    // Deep-link positioning: async blocks like chart canvas/fonts/images pushing in will shift
    // the layout above, so a single scrollIntoView
    // gets pushed away — a ResizeObserver watches document height changes and realigns on each;
    // it detaches after 3.5s to avoid fighting scrolling forever.
    // behavior must be explicit instant: the global html{scroll-behavior:smooth} resolves auto
    // into a smooth animation (per-frame/per-attempt restarts only crawl slowly); explicit
    // instant keeps later client tab switches from fighting the deep-link scroll
    const section = sectionRef.current
    if (!section) return
    const start = performance.now()
    const align = () => section.scrollIntoView({ block: 'start', behavior: 'instant' })
    align()
    let disconnected = false
    let stopTimer: number | undefined = undefined
    let ro: ResizeObserver | null = null
    const stop = () => {
      if (disconnected) return
      disconnected = true
      if (stopTimer != null) window.clearTimeout(stopTimer)
      ro?.disconnect()
    }
    ro = new ResizeObserver(() => {
      if (performance.now() - start < 3500) align()
      else stop()
    })
    ro.observe(document.body)
    stopTimer = window.setTimeout(stop, 3600)
    return () => stop()
  }, [initialTab])

  // Intent prefetch runs in parallel with any other tab's read now (independent route
  // fetches); ensureLoaded still dedupes per tab, so hover storms fetch each tab once.
  const prefetch = (key: VerseTabKey) => {
    if (key !== tabRef.current) void ensureLoaded(key)
  }
  const intentPrefetch = (key: VerseTabKey) => ({
    onPointerEnter: () => prefetch(key),
    onFocus: () => prefetch(key),
    onTouchStart: () => prefetch(key),
    onClick: () => {
      // A selected tab's toggle emits no value change on a repeat click; a failed current
      // panel still needs a user-driven retry.
      if (key === tabRef.current && failedRef.current[key]) void ensureLoaded(key)
    },
  })

  const selectTab = (value: string | undefined) => {
    if (!value) return
    const next = value as VerseTabKey
    userNavigated.current = true
    if (next === tabRef.current) {
      if (failedRef.current[next]) void ensureLoaded(next)
      return
    }
    setTab(next)
    tabRef.current = next
  }

  const scopeCurrent = panelScope === scopeKey
  const visiblePanels = scopeCurrent ? panels : panelsFromChildren(children)
  const visibleFailed = scopeCurrent ? failed : {}
  const loaded = Object.prototype.hasOwnProperty.call(visiblePanels, tab)
  const loadFailed = visibleFailed[tab] === true
  const busy = hasLoader && (loadFailed ? scopeCurrent && pending[tab] === true : !loaded)

  // A failed soft refresh hides the panel (draft preserved underneath); if keyboard focus
  // was inside it, hiding would drop focus to <body> — move it to the retry control instead.
  const retryRef = useRef<HTMLButtonElement>(null)
  const focusWasInPanelRef = useRef(false)
  useEffect(() => {
    if (!loadFailed) {
      focusWasInPanelRef.current = false
      return
    }
    if (!focusWasInPanelRef.current) return
    focusWasInPanelRef.current = false
    retryRef.current?.focus()
  }, [loadFailed])

  return (
    <section
      ref={sectionRef}
      className="verse-tabs ax-glow-card"
      aria-label={deskCopy.tabsGroup}
      onFocusCapture={(event) => {
        if ((event.target as HTMLElement).closest('.verse-tabs__panel')) {
          focusWasInPanelRef.current = true
        }
      }}
    >
      <ToggleGroup className="verse-tabs__bar" value={[tab]} onValueChange={(value) => selectTab(value[0])}>
        <ToggleGroupItem value="liquidity" {...intentPrefetch('liquidity')}>
          {deskCopy.tabLiquidity}
        </ToggleGroupItem>
        <ToggleGroupItem value="pol" {...intentPrefetch('pol')}>
          {deskCopy.tabPol}
        </ToggleGroupItem>
        <ToggleGroupItem value="vault" {...intentPrefetch('vault')}>
          {deskCopy.tabVault}
        </ToggleGroupItem>
        <ToggleGroupItem value="dao" {...intentPrefetch('dao')}>
          {deskCopy.tabDao}
        </ToggleGroupItem>
        {claimAvailable ? (
          <ToggleGroupItem value="claim" {...intentPrefetch('claim')}>
            {deskCopy.tabClaim}
            {claimBadge}
          </ToggleGroupItem>
        ) : null}
      </ToggleGroup>
      <div className="verse-tabs__panel" data-tab={tab} aria-busy={busy || undefined} hidden={busy || loadFailed}>
        {/* A DOM hidden ancestor alone cannot hide dialogs portaled into document.body. */}
        <Activity mode={loadFailed ? 'hidden' : 'visible'}>
          {visiblePanels[tab] ?? null}
        </Activity>
      </div>
      {busy ? (
        <p className="verse-tabs__panel" role="status" aria-live="polite">{copy.common.loading}</p>
      ) : loadFailed ? (
        <div className="verse-tabs__panel" role="alert">
          <p>{copy.verse.unavailable}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            ref={retryRef}
            onClick={() => void ensureLoaded(tab, true)}
          >
            {copy.common.routeFallback.retry}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
