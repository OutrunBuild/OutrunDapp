'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { ArrowDownWideNarrow, ArrowUp, ArrowUpNarrowWide, Search } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type {
  Locale,
  ChainInfo,
  RankedVerseSource,
  Verse,
  VerseStage,
} from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { ChainLogoMark } from '../global/chain-icons'
import { NavCta } from '../global/nav-cta'
import { localePath, verseHref } from '../global/routes'
import {
  clearFiltersHref,
  discoveryHref,
  nextCursorHref,
  nextPageHref,
  SEARCH_MAX_PAGES,
  stageTabHref,
} from './discovery-href'
import { EconomyCard } from './economy-card'
import { SORT_OPTIONS_BY_STAGE, SUBGRAPH_NATIVE_SORTS } from './sort-options'

type GenesisMode = 'all' | 'normal' | 'fast'

type DiscoveryBrowserProps = {
  locale: Locale
  verses: Verse[]
  chains: ChainInfo[]
  /** all configured chain ids (filter options; from the page result, never a second pull) */
  chainIds: number[]
  /** chains without a subgraph endpoint: listed but not selectable (brief state.data.index-unavailable) */
  unavailableChainIds: number[]
  /** keyword-search page axis: another Graph page exists under the 20-page cap */
  hasMore: boolean
  /** keyword search only: rows existed past this window and the 20-page cap dropped them —
   *  the cap notice reads this fact, never the page index alone */
  truncated: boolean
  /** rank table continuation token (null in search mode / on the last page) */
  nextCursor: string | null
  /** degradation ladder rung that served this window (db / graph / live / none) */
  source: RankedVerseSource
  /** keyword-search page index (1 in the cursor axis) */
  initialPage: number
  /** this window's cursor (null on a ranked first page / in search mode) */
  initialCursor: string | null
  initialStage: VerseStage
  initialSort: string
  initialOrder: 'asc' | 'desc'
  initialChain: string
  /** 'fast' = show only Fast Genesis cards; 'normal' = show only normal mode (no fastGenesis flag) */
  initialMode: GenesisMode
  initialQuery: string
  /** True when live fallback hit the 1000-row cap and derived sorts are disabled. */
  derivedSortsDisabled?: boolean
}

/** Infinite scroll: per-batch reveal size (= 3 columns × 2 rows) within the loaded server page */
const GRID_BATCH_SIZE = 6

export function DiscoveryBrowser({
  locale,
  verses,
  chains,
  chainIds,
  unavailableChainIds,
  hasMore,
  truncated,
  nextCursor,
  source,
  initialPage,
  initialCursor,
  initialStage,
  initialSort,
  initialOrder,
  initialChain,
  initialMode,
  initialQuery,
  derivedSortsDisabled = false,
}: DiscoveryBrowserProps) {
  const copy = getCopy(locale)
  const router = useRouter()
  const pathname = usePathname()
  const [queryInput, setQueryInput] = useState(initialQuery)
  const [pending, startTransition] = useTransition()
  // Accumulated rows across continuation navigations: the remount key stays stable while
  // only the position advances, so prior windows survive instead of being replaced.
  // Search advances by page; ranked lists advance by cursor.
  const [prevPage, setPrevPage] = useState(initialPage)
  const [prevCursor, setPrevCursor] = useState(initialCursor)
  const [prevNextCursor, setPrevNextCursor] = useState(nextCursor)
  const [prevVerses, setPrevVerses] = useState(verses)
  const [keptVerses, setKeptVerses] = useState<Verse[]>([])
  const [visibleCount, setVisibleCount] = useState(GRID_BATCH_SIZE)
  const [showBackToTop, setShowBackToTop] = useState(false)
  const scrollAnchorRef = useRef<HTMLDivElement | null>(null)

  // Fold the outgoing window into the kept rows when the next window arrives (render-phase
  // state update, so the commit never flashes the replacement). A cursor continues only when
  // it is exactly the previous window's nextCursor; any other position (e.g. a shared URL,
  // a back/forward jump) resets to the served window so the content still matches the URL.
  if (initialPage !== prevPage || initialCursor !== prevCursor) {
    const continued =
      initialPage !== prevPage
        ? initialPage === prevPage + 1
        : initialCursor != null && initialCursor === prevNextCursor
    setPrevPage(initialPage)
    setPrevCursor(initialCursor)
    setPrevNextCursor(nextCursor)
    setPrevVerses(verses)
    if (continued) {
      const incomingIds = new Set(verses.map((verse) => verse.id))
      setKeptVerses((kept) => {
        const seen = new Set<string>()
        const out: Verse[] = []
        for (const verse of kept) {
          if (!incomingIds.has(verse.id) && !seen.has(verse.id)) {
            seen.add(verse.id)
            out.push(verse)
          }
        }
        for (const verse of prevVerses) {
          if (!incomingIds.has(verse.id) && !seen.has(verse.id)) {
            seen.add(verse.id)
            out.push(verse)
          }
        }
        return out
      })
    } else {
      setKeptVerses([])
      setVisibleCount(GRID_BATCH_SIZE)
    }
  } else if (verses !== prevVerses) {
    setPrevVerses(verses)
    setPrevNextCursor(nextCursor)
    setKeptVerses([])
  }
  const accumulatedVerses = [...keptVerses, ...verses]

  const currentParams = {
    stage: initialStage,
    sort: initialSort,
    order: initialOrder,
    chain: initialChain,
    mode: initialMode,
    query: initialQuery,
    page: initialPage,
    cursor: initialCursor,
  }

  function makeHref(changes: Partial<typeof currentParams>) {
    return discoveryHref(pathname, currentParams, changes)
  }



  function replaceQuery(changes: Partial<typeof currentParams>) {
    startTransition(() => {
      router.replace(makeHref(changes), { scroll: false })
    })
  }

  // Server-side filtering AND ordering are already applied by the data layer; the rows arrive
  // in their final global order, so appending the next page keeps the list ordered.
  const visibleVerses = accumulatedVerses

  // Within-page reveal: show the first batches instantly, reveal more on scroll; crossing
  // the page boundary navigates to ?page=+1 (server renders the next window, scroll preserved)
  const shownVerses = visibleVerses.slice(0, visibleCount)
  const pageExhausted = shownVerses.length >= visibleVerses.length
  // Continuation axis: keyword search walks ?page=, ranked lists walk ?cursor=. Exactly one
  // is serialized, and only inside the filter fingerprint that produced it.
  const nextHref =
    hasMore && pageExhausted
      ? initialQuery
        ? nextPageHref(pathname, currentParams)
        : nextCursor != null
          ? nextCursorHref(pathname, currentParams, nextCursor)
          : null
      : null

  useEffect(() => {
    const node = scrollAnchorRef.current
    if (!node) return
    if (nextHref) {
      router.prefetch(nextHref)
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            startTransition(() => {
              router.replace(nextHref, { scroll: false })
            })
          }
        },
        { rootMargin: '320px 0px' },
      )
      observer.observe(node)
      return () => observer.disconnect()
    }
    if (!pageExhausted) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setVisibleCount((count) => Math.min(count + GRID_BATCH_SIZE, visibleVerses.length))
          }
        },
        { rootMargin: '320px 0px' },
      )
      observer.observe(node)
      return () => observer.disconnect()
    }
    return undefined
  }, [nextHref, pageExhausted, visibleVerses.length, router])

  useEffect(() => {
    const onScroll = () => setShowBackToTop(window.scrollY > 480)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  const stageTabs: VerseStage[] = ['genesis', 'locked', 'unlocked']
  // The sort option value set is derived from SORT_OPTIONS_BY_STAGE (single source for parser /
  // emitter / dropdown to prevent drift); labels are paired via copy
  const sortLabels: Record<string, string> = {
    createtime: copy.discovery.sortCreatetime,
    endtime: copy.discovery.sortEndtime,
    size: copy.discovery.sortSize,
    participants: copy.discovery.sortParticipants,
    progress: copy.discovery.sortProgress,
    unlocktime: copy.discovery.unlockTime,
    volume: copy.discovery.sortVolume,
    marketcap: copy.discovery.marketCap,
    stakingapr: copy.discovery.stakingApr,
    treasury: copy.discovery.treasuryFund,
  }
  const sortItems = SORT_OPTIONS_BY_STAGE[initialStage].map((value) => ({
    value,
    label: sortLabels[value],
    disabled: derivedSortsDisabled && !SUBGRAPH_NATIVE_SORTS.has(value),
  }))
  // Chain options come from the page result's chain id set (static TESTNETS) so spoke chains
  // stay listed; a chain without a subgraph endpoint is disabled instead of silently blank.
  const chainItems = chainIds
    .map((id) => ({
      value: String(id),
      label: chains.find((chain) => chain.chainId === id)?.name ?? String(id),
      disabled: unavailableChainIds.includes(id),
    }))
    .filter((item, index, items) => items.findIndex((candidate) => candidate.value === item.value) === index)
  // Adjustment path out of a failed read: the other selectable chains (the failure is often one
  // chain's subgraph), offered as plain links so the block keeps a single primary CTA
  const otherChainItems = chainItems.filter((item) => !item.disabled && item.value !== initialChain)
  const modeItems = [
    { value: 'all', label: copy.discovery.allModes },
    { value: 'normal', label: copy.discovery.normalMode },
    { value: 'fast', label: copy.discovery.fastGenesis },
  ]
  const hasActiveFilters = initialMode !== 'all' || Boolean(initialQuery)
  // Empty copy names its cause. One shared "No Matches" + Clear told users to clear filters that
  // were never set (with mode=all and no query, clearFiltersHref serializes the current URL back).
  const emptyCopy = hasActiveFilters
    ? {
        title: copy.discovery.emptyTitle,
        body: copy.discovery.emptyFilteredHint,
        action: copy.discovery.clear,
        href: clearFiltersHref(pathname, currentParams),
      }
    : initialStage === 'genesis'
      ? {
          title: copy.discovery.emptyGenesisTitle,
          body: copy.discovery.emptyGenesisBody,
          action: copy.discovery.emptyGenesisCta,
          href: localePath(locale, '/memeverse/launch'),
        }
      : {
          title: copy.discovery.emptyStageTitle,
          body: copy.discovery.emptyStageBody,
          action: copy.discovery.emptyStageCta,
          href: stageTabHref(pathname, currentParams, 'genesis'),
        }
  // 'none' = the ladder could not answer (an unavailable chain subgraph surfaces as a hard failure
  // on the ranked loader): the block renders the error state — a human reason plus recovery
  // actions (patterns.md §5, state-matrix state.data.error) — and never a result-shaped "no matches" claim.
  const showLoadFailed = source === 'none'
  const showEmptyState = visibleVerses.length === 0 && !showLoadFailed

  return (
    <div className="discovery-browser" aria-busy={pending}>
      <nav className="lifecycle-tabs" aria-label={copy.discovery.lifecycleLabel}>
        {stageTabs.map((stage) => (
          <Link
            href={stageTabHref(pathname, currentParams, stage)}
            key={stage}
            data-active={initialStage === stage}
            data-stage={stage}
            aria-current={initialStage === stage ? 'page' : undefined}
          >
            <span className="lifecycle-tabs__mark" aria-hidden="true" />
            <strong>{copy.common.stages[stage]}</strong>
          </Link>
        ))}
      </nav>

      <section className="discovery-tools" aria-label={copy.discovery.filterTitle}>
        <form
          className="discovery-search"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault()
            replaceQuery({ query: queryInput.trim(), page: 1 })
          }}
        >
          <Field>
            <FieldLabel className="sr-only" htmlFor="verse-search">
              {copy.discovery.search}
            </FieldLabel>
            <div className="discovery-search__control">
              <Input
                id="verse-search"
                name="verse-search"
                value={queryInput}
                onChange={(event) => setQueryInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault()
                }}
                placeholder={copy.discovery.searchPlaceholder}
                autoComplete="off"
              />
              <Button
                type="submit"
                variant="outline"
                aria-label={copy.discovery.applySearch}
                title={copy.discovery.applySearch}
              >
                <Search aria-hidden="true" />
              </Button>
            </div>
          </Field>
        </form>

        <div className="discovery-filters">
          {initialStage === 'genesis' ? (
            <Field>
              <FieldLabel className="sr-only" htmlFor="genesis-mode">
                {copy.discovery.mode}
              </FieldLabel>
              <Select
                name="genesis-mode"
                items={modeItems}
                value={initialMode}
                onValueChange={(value) => {
                  const mode = value === 'fast' || value === 'normal' ? value : 'all'
                  replaceQuery({ mode, page: 1 })
                }}
              >
                <SelectTrigger id="genesis-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false} align="start">
                  <SelectGroup>
                    {modeItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <Field>
            <FieldLabel className="sr-only" htmlFor="governance-chain">
              {copy.discovery.chain}
            </FieldLabel>
            <Select
              name="governance-chain"
              items={chainItems}
              value={initialChain}
              onValueChange={(value) => replaceQuery({ chain: value ?? String(chainIds[0] ?? ''), page: 1 })}
            >
              <SelectTrigger id="governance-chain">
                {/* Chain identity rides the trigger too: official logo + name */}
                <SelectValue>
                  {(value: string | null) => {
                    const item = chainItems.find((candidate) => candidate.value === value)
                    return (
                      <>
                        {item ? <ChainLogoMark chainId={Number(item.value)} size={16} /> : null}
                        {item?.label ?? ''}
                      </>
                    )
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                <SelectGroup>
                  {chainItems.map((item) => (
                    <SelectItem key={item.value} value={item.value} disabled={item.disabled}>
                      <ChainLogoMark chainId={Number(item.value)} size={16} />
                      {item.label}
                      {item.disabled ? (
                        <span className="text-muted-foreground ml-auto text-xs">
                          {copy.discovery.chainUnavailable}
                        </span>
                      ) : null}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <div className="discovery-filters__sort-group">
            <Field>
              <FieldLabel className="sr-only" htmlFor="discovery-sort">
                {copy.discovery.sort}
              </FieldLabel>
              <Select
                name="sort"
                items={sortItems}
                value={initialSort}
                onValueChange={(value) => replaceQuery({ sort: value ?? 'createtime' })}
              >
                <SelectTrigger id="discovery-sort">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false} align="start">
                  <SelectGroup>
                    {sortItems.map((item) => (
                      <SelectItem key={item.value} value={item.value} disabled={item.disabled}>
                        {item.label}
                        {item.disabled ? (
                          <span className="text-muted-foreground ml-auto text-xs">
                            {copy.discovery.sortUnavailable}
                          </span>
                        ) : null}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Button
              className="discovery-order-toggle"
              type="button"
              variant="outline"
              aria-label={initialOrder === 'desc' ? copy.discovery.orderDesc : copy.discovery.orderAsc}
              title={initialOrder === 'desc' ? copy.discovery.orderDesc : copy.discovery.orderAsc}
              onClick={() => replaceQuery({ order: initialOrder === 'desc' ? 'asc' : 'desc' })}
            >
              {initialOrder === 'desc' ? (
                <ArrowDownWideNarrow aria-hidden="true" />
              ) : (
                <ArrowUpNarrowWide aria-hidden="true" />
              )}
            </Button>
          </div>
          {hasActiveFilters ? (
            <Link
              className="discovery-filters__clear"
              href={clearFiltersHref(pathname, currentParams)}
            >
              {copy.discovery.clear}
            </Link>
          ) : null}
        </div>
      </section>

      {initialQuery && truncated && initialPage >= SEARCH_MAX_PAGES ? (
        <p className="economy-card__signal-note">{copy.discovery.searchExhausted}</p>
      ) : null}

      <section className="discovery-results">
        {showLoadFailed ? (
          <div className="empty-state" data-tone="danger">
            {/* The alert holds only the copy: the actions stay outside so the announcement is the
                cause, not a focusable control read into the message. */}
            <div role="alert" className="flex flex-col items-center gap-3">
              <h3>{copy.discovery.loadFailedTitle}</h3>
              <p>{copy.discovery.loadFailedBody}</p>
            </div>
            <Button
              className="ax-ghost-cta"
              size="lg"
              type="button"
              onClick={() => startTransition(() => router.refresh())}
            >
              {copy.common.routeFallback.retry}
            </Button>
            {otherChainItems.length > 0 ? (
              <div className="flex flex-wrap items-center justify-center gap-3">
                {otherChainItems.map((item) => (
                  <Link key={item.value} href={makeHref({ chain: item.value, page: 1 })}>
                    {item.label}
                  </Link>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {visibleVerses.length > 0 ? (
          <ul className="economy-grid">
            {shownVerses.map((verse) => (
              <li key={verse.id}>
                <EconomyCard
                  locale={locale}
                  verse={verse}
                  chains={chains}
                  viewChain={initialChain}
                  onOpen={() =>
                    router.push(verseHref(locale, verse.id, undefined, undefined, initialChain))
                  }
                />
              </li>
            ))}
          </ul>
        ) : showEmptyState ? (
          <div className="empty-state">
            {/* Live region holds only the copy: the CTA stays outside so a filter change
                announces the cause without reading a focusable action into the message. */}
            <div role="status" className="flex flex-col items-center gap-3">
              <h3>{emptyCopy.title}</h3>
              <p>{emptyCopy.body}</p>
            </div>
            <NavCta
              locale={locale}
              className="ax-ghost-cta"
              size="lg"
              href={emptyCopy.href}
              label={emptyCopy.action}
            />
          </div>
        ) : null}
        {shownVerses.length > 0 ? (
          <div ref={scrollAnchorRef} className="economy-grid-scroll-anchor" aria-hidden="true" />
        ) : null}
        {showBackToTop ? (
          <Button
            className="back-to-top"
            type="button"
            variant="outline"
            data-stage={initialStage}
            aria-label={copy.discovery.backToTop}
            title={copy.discovery.backToTop}
            onClick={() =>
              window.scrollTo({
                top: 0,
                behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
              })
            }
          >
            <ArrowUp aria-hidden="true" />
          </Button>
        ) : null}
      </section>
    </div>
  )
}
