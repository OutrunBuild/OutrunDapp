import type { VerseStage } from '@/lib/data/site-data'

import { legalSortForStage } from './sort-options'

/** Page size: 4 infinite-scroll batches (GRID_BATCH_SIZE=6) per server page */
export const DISCOVERY_PAGE_SIZE = 24

/** Keyword search walks the Graph list (≤1000 rows) with `?page=`; hard stop at 20 pages */
export const SEARCH_MAX_PAGES = 20

/** Discovery URL state: filter axes plus the mutually exclusive list position.
 *  `cursor` is the ranked-list continuation token (spec §7); `page` survives only for the
 *  keyword-search axis (`query` non-empty). Exactly one of them is ever serialized. */
export type DiscoveryQueryState = {
  stage: VerseStage
  sort: string
  order: 'asc' | 'desc'
  chain: string
  mode: string
  query: string
  page: number
  cursor: string | null
}

/** Filter axes: changing any of them starts a new result set (position resets). */
const FILTER_KEYS = ['stage', 'sort', 'order', 'chain', 'mode', 'query'] as const

/** Single construction point for param merging + serialization: unspecified axes inherit the
 *  current values; chain/stage/sort are mandatory context (no 'all' stage, each chain settles
 *  its own genesis so a cross-chain view has no defined progress, and the sort default stays
 *  explicit so a shared URL restores the exact view) and always written.
 *
 *  Position axis: ranked lists write `?cursor=` only, keyword search writes `?page=` only
 *  (spec §7: query present -> ignore cursor; query empty -> ignore page). Any filter-axis
 *  change drops the cursor and returns to page 1 — a cursor is only meaningful inside the
 *  fingerprint (chain/stage/mode/query/sort/order) that produced it. */
export function discoveryHref(
  pathname: string,
  current: DiscoveryQueryState,
  changes: Partial<DiscoveryQueryState>,
) {
  const next = { ...current, ...changes }
  const filterChanged = FILTER_KEYS.some((key) => next[key] !== current[key])
  const cursor = filterChanged ? null : next.cursor
  const page = filterChanged ? 1 : next.page
  const params = new URLSearchParams()
  params.set('stage', next.stage)
  params.set('sort', next.sort)
  params.set('chain', next.chain)
  if (next.order !== 'desc') params.set('order', next.order)
  if (next.stage === 'genesis' && next.mode !== 'all') params.set('mode', next.mode)
  if (next.query) {
    params.set('query', next.query)
    if (page > 1) params.set('page', String(page))
  } else if (cursor) {
    params.set('cursor', cursor)
  }
  return `${pathname}?${params.toString()}`
}

/** Switching stage tab: keeps the sort if legal for the target stage (locked↔unlocked
 *  share options); when illegal across genesis, falls back to createtime. The position
 *  resets (discoveryHref drops the cursor/page on the stage change). */
export function stageTabHref(pathname: string, current: DiscoveryQueryState, stage: VerseStage) {
  return discoveryHref(pathname, current, {
    stage,
    sort: legalSortForStage(stage, current.sort),
    page: 1,
    cursor: null,
  })
}

/** Clear filters: resets only the mode/query axes, preserving the user's stage/sort/order/chain
 * position; shared by the filter-bar Clear and the empty-state Clear, so the two cannot
 * semantically diverge by construction */
export function clearFiltersHref(pathname: string, current: DiscoveryQueryState) {
  return discoveryHref(pathname, current, {
    mode: 'all',
    query: '',
    page: 1,
    cursor: null,
  })
}

/** Next keyword-search page: the only list continuation that still uses the page axis. */
export function nextPageHref(pathname: string, current: DiscoveryQueryState) {
  return discoveryHref(pathname, current, { page: current.page + 1 })
}

/** Next ranked page: advances the cursor only; every filter axis is inherited verbatim. */
export function nextCursorHref(pathname: string, current: DiscoveryQueryState, cursor: string) {
  return discoveryHref(pathname, current, { cursor, page: 1 })
}

/** Remount key for the discovery browser: filter axes only, never the position. Keeping the
 *  cursor/page out preserves the client's accumulated rows and reveal progress across
 *  continuation navigations; any filter-axis change still remounts and resets the accumulation. */
export function discoveryBrowserKey(input: {
  stage: VerseStage;
  sort: string;
  order: 'asc' | 'desc';
  chain: string;
  mode: string;
  query: string;
}) {
  return `${input.stage}-${input.sort}-${input.order}-${input.chain}-${input.mode}-${input.query}`;
}
