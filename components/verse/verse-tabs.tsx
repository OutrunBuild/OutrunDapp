'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import type { Locale } from '@/lib/data/site-data'

import { useVerseWriteNonce } from '../global/verse-write-signal'
import { getCopy } from '../global/copy'
import { useClaimTabAvailable } from './claim-center'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

export type VerseTabKey = 'liquidity' | 'pol' | 'vault' | 'dao' | 'claim'

export type VerseTabLoader = (tab: VerseTabKey) => Promise<ReactNode | null>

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
 * hidden panels are loaded on demand through `loadTab` (a bound server action) and cached in
 * this page's memory, keyed by the page cache scope + account + data-visible write nonce.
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
  loadTab,
  cacheKey = '',
}: {
  locale: Locale
  children?: Partial<Record<VerseTabKey, ReactNode>>
  initialTab?: VerseTabKey
  /** Claim-count badge node for the fifth tab item (null = plain tab) */
  claimBadge?: ReactNode
  /** Bound server action that renders one hidden panel; absent keeps the legacy eager-children mode (tests/mounts). */
  loadTab?: VerseTabLoader
  /** Page/verse/view-chain/locale scope; changing it drops the client panel cache. */
  cacheKey?: string
}) {
  const copy = getCopy(locale)
  const deskCopy = copy.verseDesk
  const claimAvailable = useClaimTabAvailable()
  const writeNonce = useVerseWriteNonce()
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
  const scopeKey = `${cacheKey}|${writeNonce}`
  const previousScopeRef = useRef(scopeKey)
  const loaderRef = useRef(loadTab)
  loaderRef.current = loadTab
  const inflightRef = useRef(new Map<VerseTabKey, Promise<void>>())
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

  const ensureLoaded = useCallback((key: VerseTabKey): Promise<void> => {
    const loader = loaderRef.current
    if (!loader) return Promise.resolve()
    if (Object.prototype.hasOwnProperty.call(panelsRef.current, key)) return Promise.resolve()
    const existing = inflightRef.current.get(key)
    if (existing) return existing
    const generation = generationRef.current
    const nextPending = { ...pendingRef.current, [key]: true as const }
    pendingRef.current = nextPending
    setPending(nextPending)
    if (failedRef.current[key]) {
      const nextFailed = { ...failedRef.current }
      delete nextFailed[key]
      failedRef.current = nextFailed
      setFailed(nextFailed)
    }
    const task = (async () => {
      try {
        const node = await loader(key)
        if (generation !== generationRef.current) return
        if (node == null) {
          const nextFailed = { ...failedRef.current, [key]: true as const }
          failedRef.current = nextFailed
          setFailed(nextFailed)
          return
        }
        const nextPanels = { ...panelsRef.current, [key]: node }
        panelsRef.current = nextPanels
        setPanels(nextPanels)
      } catch {
        if (generation !== generationRef.current) return
        const nextFailed = { ...failedRef.current, [key]: true as const }
        failedRef.current = nextFailed
        setFailed(nextFailed)
      } finally {
        if (generation === generationRef.current) {
          inflightRef.current.delete(key)
          if (pendingRef.current[key]) {
            const nextPending = { ...pendingRef.current }
            delete nextPending[key]
            pendingRef.current = nextPending
            setPending(nextPending)
          }
        }
      }
    })()
    inflightRef.current.set(key, task)
    return task
  }, [])

  // Server children arrive on the initial render and again after a router.refresh; they are
  // the freshest server-rendered panels and replace any client-cached copy for those keys.
  // A new children object after mount means a fresh server render: cached hidden panels were
  // loaded before the server's post-write invalidation/prime may have completed, so drop them
  // and let the active hidden tab reload from the refreshed server render.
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
      const scopeChanged = previousScopeRef.current !== scopeKey
      if (!scopeChanged && loaderRef.current) {
        setServerRevision((revision) => revision + 1)
      }
    }
    previousScopeRef.current = scopeKey
  }, [children, scopeKey, setPanelMap])

  const invalidation = `${scopeKey}|${serverRevision}`
  const lastInvalidation = useRef(invalidation)
  useEffect(() => {
    if (lastInvalidation.current === invalidation) return
    lastInvalidation.current = invalidation
    generationRef.current += 1
    inflightRef.current.clear()
    const base = panelsFromChildren(childrenRef.current)
    panelsRef.current = base
    setPanels(base)
    pendingRef.current = {}
    setPending({})
    failedRef.current = {}
    setFailed({})
  }, [invalidation])

  // Load the selected tab when it has no panel yet. Retries are user-driven: a failed tab
  // stays in the unavailable state until its tab is clicked again.
  useEffect(() => {
    if (!loaderRef.current) return
    if (tab === 'claim' && !claimAvailable) return
    if (Object.prototype.hasOwnProperty.call(panelsRef.current, tab)) return
    if (failedRef.current[tab]) return
    void ensureLoaded(tab)
  }, [tab, claimAvailable, invalidation, ensureLoaded])

  // Adaptive background prefetch: only after a fast first paint and only on networks that did
  // not ask to save data; sequential so one hidden panel never stampedes the server. The
  // effect freezes the starting tab/order and stops if the cache generation is invalidated.
  useEffect(() => {
    if (!loaderRef.current) return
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
        const key = keys[cursor++]!
        if (
          Object.prototype.hasOwnProperty.call(panelsRef.current, key) ||
          inflightRef.current.has(key)
        ) {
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
  }, [ensureLoaded, claimAvailable])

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
    const ro = new ResizeObserver(() => {
      if (performance.now() - start < 3500) align()
    })
    ro.observe(document.body)
    return () => ro.disconnect()
  }, [initialTab])

  const intentPrefetch = (key: VerseTabKey) => ({
    onPointerEnter: () => {
      if (key !== tabRef.current) void ensureLoaded(key)
    },
    onFocus: () => {
      if (key !== tabRef.current) void ensureLoaded(key)
    },
    onTouchStart: () => {
      if (key !== tabRef.current) void ensureLoaded(key)
    },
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
    if (failedRef.current[next]) {
      const nextFailed = { ...failedRef.current }
      delete nextFailed[next]
      failedRef.current = nextFailed
      setFailed(nextFailed)
    }
    setTab(next)
    tabRef.current = next
    if (
      !Object.prototype.hasOwnProperty.call(panelsRef.current, next) &&
      !inflightRef.current.has(next)
    ) {
      void ensureLoaded(next)
    }
  }

  const loaded = Object.prototype.hasOwnProperty.call(panels, tab)
  const loadFailed = failed[tab] === true
  const busy = loaderRef.current != null && !loaded && !loadFailed
  let panelContent: ReactNode = null
  if (loaded) panelContent = panels[tab] ?? null
  else if (loadFailed) panelContent = <p role="alert">{copy.verse.unavailable}</p>
  else if (loaderRef.current != null) {
    panelContent = (
      <p role="status" aria-live="polite">
        {copy.common.loading}
      </p>
    )
  } else panelContent = children?.[tab] ?? null

  return (
    <section ref={sectionRef} className="verse-tabs ax-glow-card" aria-label={deskCopy.tabsGroup}>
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
      <div className="verse-tabs__panel" data-tab={tab} aria-busy={busy || undefined}>
        {panelContent}
      </div>
    </section>
  )
}
