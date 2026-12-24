import {
  chainPageSource,
  getChainVersePage,
  getChains,
  getDiscoveryChainOptions,
  getDisplayAccount,
  getRankedVerseRows,
  type Locale,
  type RankedVerseSource,
  type VerseStage,
} from '@/lib/data/site-data'


import { redirect } from 'next/navigation'

import { OutrunShell } from '../global/app-shell'
import { getCopy } from '../global/copy'
import { localePath } from '../global/routes'
import { DiscoveryBrowser } from './discovery-browser'
import {
  DISCOVERY_PAGE_SIZE,
  SEARCH_MAX_PAGES,
  discoveryBrowserKey,
  discoveryHref,
} from './discovery-href'
import { legalSortForStage } from './sort-options'
import { SourceRef } from '../global/signal-ui'

type QueryValue = string | string[] | undefined

type DiscoveryPageProps = {
  locale: Locale
  searchParams: Record<string, QueryValue>
}

type DiscoveryPageData = {
  verses: Awaited<ReturnType<typeof getRankedVerseRows>>['rows']
  nextCursor: string | null
  source: RankedVerseSource
  hasMore: boolean
  effectiveSort: string
  derivedSortsDisabled: boolean
  /** Keyword search only: more rows exist past this window and the 20-page cap dropped them.
   *  Kept beside `hasMore` because that flag also folds in the cap, so at page 20 it can no
   *  longer say whether anything was truncated. */
  truncated: boolean
}

function first(value: QueryValue) {
  return Array.isArray(value) ? value[0] : value
}

export async function DiscoveryPage({ locale, searchParams }: DiscoveryPageProps) {
  const displayAccount = await getDisplayAccount()
  // Full chain table: cards resolve their registered (testnet) omnichain ids against it
  const chains = await getChains()
  const copy = getCopy(locale)
  const stageValue = first(searchParams.stage)
  const stage = ['genesis', 'locked', 'unlocked'].includes(stageValue ?? '')
      ? (stageValue as VerseStage)
      : 'genesis'
  const sort = legalSortForStage(stage, first(searchParams.sort) ?? '')
  const orderValue = first(searchParams.order)
  const order = orderValue === 'asc' ? 'asc' : 'desc'
  const modeValue = first(searchParams.mode)
  // Mode filter applies only to the genesis stage: other stages ignore
  // mode, preventing hidden filtering
  const mode = stage === 'genesis' && (modeValue === 'fast' || modeValue === 'normal') ? modeValue : 'all'
  const query = first(searchParams.query)?.slice(0, 80) ?? ''
  // Position axis (spec §7): keyword search keeps ?page=; ranked lists use ?cursor= only.
  // The axes are mutually exclusive — a query ignores any cursor, and the ranked path ignores
  // an old ?page= link (it is page one by definition).
  const searchPage = Math.min(
    SEARCH_MAX_PAGES,
    Math.max(1, Math.floor(Number(first(searchParams.page))) || 1),
  )
  const cursor = query ? null : (first(searchParams.cursor) ?? null)
  const pageFilter = {
    ...(query ? {} : { stage }),
    ...(mode === 'all' ? {} : { fastGenesis: mode === 'fast' }),
    ...(query ? { query } : {}),
  }
  // Chain filter options: static config plus the subgraph-availability flag (brief state.data.index-unavailable — an
  // unindexed chain stays listed but disabled, never silently blank).
  const chainOptions = getDiscoveryChainOptions()
  const chainIds = chainOptions.map((option) => option.chainId)
  const unavailableChainIds = chainOptions
    .filter((option) => !option.available)
    .map((option) => option.chainId)
  const chainValue = first(searchParams.chain)
  const chainId =
    chainValue && chainIds.includes(Number(chainValue))
      ? Number(chainValue)
      : (chainOptions.find((option) => option.available)?.chainId ?? chainIds[0] ?? 0)
  const page: DiscoveryPageData =
    chainId === 0
      ? {
          verses: [],
          nextCursor: null,
          source: 'none',
          hasMore: false,
          effectiveSort: sort,
          derivedSortsDisabled: false,
          truncated: false,
        }
      : query
        ? await getChainVersePage(
            chainId,
            pageFilter,
            DISCOVERY_PAGE_SIZE,
            (searchPage - 1) * DISCOVERY_PAGE_SIZE,
            sort,
            order,
          ).then((result) => ({
            verses: result.rows,
            nextCursor: null,
            source: chainPageSource(result),
            hasMore: result.hasMore && searchPage < SEARCH_MAX_PAGES,
            effectiveSort: sort,
            derivedSortsDisabled: false,
            // The cap notice reads the raw fact; hasMore stays capped so the scroll stops here
            truncated: result.hasMore,
          }))
        : await getRankedVerseRows({
            chainId,
            stage,
            mode,
            query: '',
            sort,
            order,
            cursor,
            limit: DISCOVERY_PAGE_SIZE,
          }).then((result) => ({
            verses: result.rows,
            nextCursor: result.nextCursor,
            source: result.source,
            hasMore: result.nextCursor != null,
            effectiveSort: result.effectiveSort ?? sort,
            derivedSortsDisabled: Boolean(result.derivedSortsDisabled),
            truncated: false,
          }))

  if (!query && page.effectiveSort !== sort) {
    redirect(
      discoveryHref(
        localePath(locale, '/memeverse/explore'),
        {
          stage,
          sort,
          order,
          chain: String(chainId),
          mode,
          query: '',
          page: 1,
          cursor,
        },
        { sort: page.effectiveSort, cursor: null, page: 1 },
      ),
    )
  }

  return (
    <OutrunShell
      locale={locale}
      current="discover"
      accountAddress={displayAccount.address}
    >
      <header className="discovery-intro">
        <div>
          <h1 className="ax-fault-title">
            {copy.discovery.title}
            <span
              className="ax-fault-title__chroma"
              data-dup={copy.discovery.title}
              aria-hidden="true"
            />
            <span
              className="ax-fault-title__rip"
              data-dup={copy.discovery.title}
              aria-hidden="true"
            />
          </h1>
          <p>{copy.discovery.sub}</p>
        </div>
        <SourceRef value="docs/page-briefs/memeverse-discovery.md#2" />
      </header>
      <DiscoveryBrowser
        key={discoveryBrowserKey({
          stage,
          sort: page.effectiveSort,
          order,
          chain: String(chainId),
          mode,
          query,
        })}
        locale={locale}
        verses={page.verses}
        chains={chains}
        chainIds={chainIds}
        unavailableChainIds={unavailableChainIds}
        hasMore={page.hasMore}
        truncated={page.truncated}
        nextCursor={page.nextCursor}
        source={page.source}
        initialPage={query ? searchPage : 1}
        initialCursor={cursor}
        initialStage={stage}
        initialSort={page.effectiveSort}
        initialOrder={order}
        initialChain={String(chainId)}
        initialMode={mode}
        initialQuery={query}
        derivedSortsDisabled={page.derivedSortsDisabled}
      />
    </OutrunShell>
  )
}
