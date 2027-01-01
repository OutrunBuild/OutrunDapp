// Server-side Graph repository (§9 graph path): global lists / aggregates / history from the
// per-chain Studio subgraphs, with short-TTL cache + in-flight dedup.
//
// RPC-AUTHORITATIVE FIELD RULE (§9/§16): balances, allowances, account code and transaction
// final outcomes NEVER come from this module — the ViewModels below structurally exclude them
// and unit tests assert indexed data can never override those fields (receipts are RPC-only via
// RpcOnchainRepository.getTransactionReceipt; stale indexes never judge transaction success).
//
// Index lag degrades SILENTLY (§9 + §24 erratum): every document carries its own `_meta` block
// and the payload drops it — a lagging index returns its (slightly stale) aggregates unchanged,
// with no degraded/stale marker anywhere in the payload. The indexed-vs-target comparison that
// can delay a read lives only in the post-write freshness gate (write-refresh-core), never on
// the aggregate read path: an unreadable index head does not take aggregates down with it.
import { getChainConfig } from '../../web3/chains.server';
import type { ResolvedChain } from '../../web3/chains';
import type { DataResult } from '../repository';
import { createHttpGraphPort, type GraphPort } from './graph-port';
import { readSeed, writeSeed, deleteSeedsMatching } from '../persisted-swr';
import { LruMap } from '../lru-map';
import { cachedSwr, type SwrEntryBase } from '../swr-cache';

const unavailable = <T>(
  reason: 'rpc-error' | 'not-configured' | 'undeployed',
  detail: string,
): DataResult<T> => ({ status: 'unavailable', reason, detail });
const ok = <T>(data: T): DataResult<T> => ({ status: 'ok', data });
type UnavailableData = Extract<DataResult<unknown>, { status: 'unavailable' }>;

/** Deterministic numeric-string id ordering (same set → same query cache key across sort orders). */
const numericIdCompare = (a: string, b: string): number =>
  a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/** Dedupe + numeric sort of verse ids for `verseId_in` query variables; `digitsOnly` rejects
 *  non-decimal ids before the query. */
function normalizeVerseIds(ids: readonly (string | bigint)[], digitsOnly = false): string[] {
  const normalized = ids.map(String);
  const candidates = digitsOnly ? normalized.filter((id) => /^\d+$/.test(id)) : normalized;
  return [...new Set(candidates)].sort(numericIdCompare);
}

// ---------------------------------------------------------------------------
// Graph ViewModels — aggregate/history domain ONLY (see the RPC-authoritative note above)
// ---------------------------------------------------------------------------

export type VerseSummaryView = {
  chainId: number;
  verseId: bigint;
  name: string;
  symbol: string;
  /** One-line description (registration-phase metadata); absent on old endpoint rows -> null */
  description: string | null;
  stage: 'genesis' | 'refund' | 'locked' | 'unlocked';
  flashGenesis: boolean;
  uAsset: string;
  memecoin: string | null;
  pol: string | null;
  yieldVault: string | null;
  governor: string | null;
  incentivizer: string | null;
  endTime: bigint;
  unlockTime: bigint;
  omnichainIds: bigint[];
  communities: string[];
  registeredAt: bigint;
  /** Aggregate sums over the indexed participation events (display magnitudes, not balances).
   *  `leveraged` is the interest the user paid; `leveragedDebt` is the principal borrowed
   *  behind it (schema `totalLeveragedDebt` = POLend `getTotalLeveragedDebt`) — only the genesis
   *  market cap reads the principal, raised size and progress stay on the interest.
   *  null = the endpoint did not serve the field (pre-fix deployment / legs fallback). */
  raised: { genesis: bigint; leveraged: bigint; leveragedDebt: bigint | null; preorder: bigint };
  /** Distinct participating addresses on this verse (indexed-event approximation) */
  participantCount: number;
};

/** Lean chain-wide identity used by the portfolio ledger scans; no totals, metadata, or
 *  per-chain coin addresses beyond the raise asset. */
export type VerseHeadView = {
  chainId: number;
  verseId: bigint;
  name: string;
  symbol: string;
  stage: VerseSummaryView['stage'];
  uAsset: string;
  endTime: bigint;
  unlockTime: bigint;
};

/** Display fields one discovery card needs from Graph. Batched by `verseId_in` so a DB-ranked
 *  page hydrates with one request per chain instead of one point read per id. */
export type VerseCardView = {
  chainId: number;
  verseId: bigint;
  name: string;
  symbol: string;
  description: string | null;
  stage: VerseSummaryView['stage'];
  flashGenesis: boolean;
  uAsset: string;
  memecoin: string | null;
  omnichainIds: bigint[];
  communities: string[];
  registeredAt: bigint;
  endTime: bigint;
  unlockTime: bigint;
};

/** Per-chain participation sums for an explicit verse set, plus the verse ids that actually have
 * a Verse row on that chain. Registered-but-not-landed chains have no row, so `present` is the
 * only truthful source for "which chains hold this verse". */
export type VerseRaisedSums = {
  sums: Map<string, VerseSummaryView['raised']>;
  /** verseId → that chain's own distinct participant count; missing = the row carries no
   *  count (unknown, never zero) */
  participants: Map<string, number>;
  /** verseId → that chain's own lifecycle stage (the card cap is stage-per-chain) */
  stages: Map<string, VerseSummaryView['stage']>;
  /** verseId → that chain's memecoin (null when the row carries none) */
  present: Map<string, string | null>;
  /** verseId → that chain's governor (null = zero at registration or no row). Only the
   *  governance chain's row carries a deployed governor. */
  governors?: Map<string, string | null>;
  /** verseId → that chain's uAsset token address; the governance-chain row supplies the
   *  governance-scoped treasury read. */
  uAssets?: Map<string, string>;
};

/** One mapping-maintained `Vault` row: raw window samples for the realized staking APR. Rates
 *  are raw 1e18-base BigInt strings — the annualization formula lives in the front end. */
export type VaultAprStateView = {
  deployedAtSec: number;
  lastRate: string;
  lastRateAtSec: number;
  startRate7d: string;
  startRate14d: string;
  startRate30d: string;
};

export type HomeMetricsView = {
  verseCount: number;
  deployedVerseCount: number;
  /** Distinct addresses across all indexed participations on the chain */
  participantCount: number;
  /** Sum of indexed participation amounts (genesis + leveraged + preorder); pool TVL not included */
  participationTotal: bigint;
};

const META_FRAGMENT = '_meta { block { number } hasIndexingErrors }';

type VerseRow = {
  verseId: string;
  name: string;
  symbol: string;
  description: string | null;
  stage: string;
  flashGenesis: boolean;
  uAsset: string;
  memecoin: string | null;
  pol: string | null;
  yieldVault: string | null;
  governor: string | null;
  incentivizer: string | null;
  endTime: string;
  unlockTime: string;
  omnichainIds: string[];
  communities: string[];
  registeredAtTimestamp: string;
};

/** Card-only projection of a Verse row (no participation totals). */
type VerseCardRow = Pick<
  VerseRow,
  | 'verseId'
  | 'name'
  | 'symbol'
  | 'description'
  | 'stage'
  | 'flashGenesis'
  | 'uAsset'
  | 'memecoin'
  | 'omnichainIds'
  | 'communities'
  | 'registeredAtTimestamp'
  | 'endTime'
  | 'unlockTime'
>;
type GenesisRow = { verseId: string; payer: string; depositer: string; amount: string };
type PreorderRow = { verseId: string; caller: string; user: string; amountInUAsset: string };
type LeveragedRow = { verseId: string; payer: string; user: string; amount: string };

/** Chain-wide aggregate: raised/participant figures come from the mapping-accumulated totals
 * riding the verses rows — O(verse) and immune to participation volume. Row-summing the full
 * participation tables here would silently truncate at the first:1000 window once a chain
 * passes it, with no signal; null-totals rows fall back to verse-scoped legs instead
 * (PARTICIPATION_LEGS_QUERY). */
const VERSE_AGGREGATE_QUERY = `query VerseAggregates {
  verses(first: 1000, orderBy: verseId) {
    verseId name symbol description stage flashGenesis uAsset memecoin pol yieldVault governor incentivizer
    endTime unlockTime omnichainIds communities registeredAtTimestamp
    totalGenesisFunds totalLeveragedInterest totalLeveragedDebt totalPreorderFunds participantCount
  }
  ${META_FRAGMENT}
}`;

const VERSE_SCAN_HEADS_QUERY = `query VerseScanHeads {
  verses(first: 1000, orderBy: verseId) {
    verseId name symbol stage uAsset endTime unlockTime
  }
}`;

/** Null-totals rows only (hasStoredTotals: null is "unknown", never "zero raised") — a state
 * only a schema-validating endpoint can produce (mid-redeploy window); an old deployment
 * fails validation on the totals fields outright and the chain degrades to unavailable, same
 * as detail/page/sums. Legs are scoped verseId_in, so the row window is bounded by the verse
 * set, not the chain. */
const PARTICIPATION_LEGS_QUERY = `query VerseParticipationLegs($ids: [BigInt!]) {
  genesisParticipations(first: 1000, where: { verseId_in: $ids }) { verseId payer depositer amount }
  preorderParticipations(first: 1000, where: { verseId_in: $ids }) { verseId caller user amountInUAsset }
  leveragedGenesisParticipations(first: 1000, where: { verseId_in: $ids }) { verseId payer user amount }
  ${META_FRAGMENT}
}`;

type VersePageRow = VerseRow & {
  totalGenesisFunds?: string | null;
  totalLeveragedInterest?: string | null;
  totalLeveragedDebt?: string | null;
  totalPreorderFunds?: string | null;
  participantCount?: number | null;
};

type VerseHeadRow = {
  verseId: string;
  name: string;
  symbol: string;
  stage: string;
  uAsset: string;
  endTime: string;
  unlockTime: string;
};

type VersePageData = {
  verses: VersePageRow[];
  genesisParticipations: GenesisRow[];
  preorderParticipations: PreorderRow[];
  leveragedGenesisParticipations: LeveragedRow[];
};

/** Paged verse listing: only the requested window of verse rows is read (VersePageRows);
 * raised/participant totals come from the mapping-accumulated fields, so at any verse volume a
 * page costs ONE round trip. When the endpoint still serves a pre-totals version (null fields),
 * the page falls back to the verseId_in-scoped participation legs — never a full pull either
 * way. Sort key = verseId ascending (registration order); stage/mode/query ride the subgraph
 * where clause (query fans out to name/symbol substring matches). */

const VERSE_PAGE_SIZE_MAX = 100;

function versePageWhere(filter: VerseListFilter): Record<string, unknown> {
  const and: Record<string, unknown>[] = [];
  if (filter.stage) and.push({ stage: filter.stage });
  if (filter.flashGenesis !== undefined) and.push({ flashGenesis: filter.flashGenesis });
  const q = filter.query?.trim();
  if (q) {
    const or: Record<string, unknown>[] = [
      { name_contains_nocase: q },
      { symbol_contains_nocase: q },
    ];
    // Full CA pasted from a wallet/explorer: the subgraph stores the memecoin address as Bytes,
    // so exact equality is the only filter shape that can answer it (a partial address has no
    // string field to substring-match). Compare lowercased — Bytes values are hex.
    if (/^0x[0-9a-f]{40}$/i.test(q)) or.push({ memecoin: q.toLowerCase() });
    and.push({ or });
  }
  if (and.length === 0) return {};
  if (and.length === 1) return and[0] as Record<string, unknown>;
  return { and };
}

function toSummaryView(
  chainId: number,
  verse: VersePageRow,
  sums?: { raised: VerseSummaryView['raised']; participantCount: number },
): VerseSummaryView {
  return {
    chainId,
    verseId: BigInt(verse.verseId),
    name: verse.name,
    symbol: verse.symbol,
    description: verse.description ?? null,
    stage: verse.stage as VerseSummaryView['stage'],
    flashGenesis: verse.flashGenesis,
    uAsset: verse.uAsset,
    memecoin: verse.memecoin,
    pol: verse.pol,
    yieldVault: verse.yieldVault,
    governor: verse.governor,
    incentivizer: verse.incentivizer,
    endTime: BigInt(verse.endTime),
    unlockTime: BigInt(verse.unlockTime),
    omnichainIds: verse.omnichainIds.map((v) => BigInt(v)),
    communities: verse.communities,
    registeredAt: BigInt(verse.registeredAtTimestamp),
    raised: sums?.raised ?? {
      genesis: verse.totalGenesisFunds != null ? BigInt(verse.totalGenesisFunds) : 0n,
      leveraged: verse.totalLeveragedInterest != null ? BigInt(verse.totalLeveragedInterest) : 0n,
      leveragedDebt: verse.totalLeveragedDebt != null ? BigInt(verse.totalLeveragedDebt) : null,
      preorder: verse.totalPreorderFunds != null ? BigInt(verse.totalPreorderFunds) : 0n,
    },
    participantCount: sums?.participantCount ?? verse.participantCount ?? 0,
  };
}

/** Stored-totals guard: a null means the endpoint serves a pre-totals version — the caller
 * must run the row-sum fallback (null is "unknown", never "zero raised"). */
function hasStoredTotals(verse: VersePageRow): boolean {
  return (
    verse.totalGenesisFunds != null &&
    verse.totalLeveragedInterest != null &&
    verse.totalPreorderFunds != null &&
    verse.participantCount != null
  );
}

function sumPageRows(
  verses: VersePageRow[],
  data: VersePageData,
): Map<string, { raised: VerseSummaryView['raised']; participantCount: number }> {
  const out = new Map<string, { raised: VerseSummaryView['raised']; participantCount: number }>();
  const sumBy = (rows: Array<Record<string, string>>, field: string) => {
    const map = new Map<string, bigint>();
    for (const row of rows) {
      const cur = map.get(row.verseId!) ?? 0n;
      map.set(row.verseId!, cur + BigInt(row[field]!));
    }
    return map;
  };
  const collectBy = (rows: Array<Record<string, string>>, field: string) => {
    const map = new Map<string, Set<string>>();
    for (const row of rows) {
      const cur = map.get(row.verseId!) ?? new Set<string>();
      cur.add(row[field]!);
      map.set(row.verseId!, cur);
    }
    return map;
  };
  const genesisSum = sumBy(
    data.genesisParticipations as unknown as Array<Record<string, string>>,
    'amount',
  );
  const preorderSum = sumBy(
    data.preorderParticipations as unknown as Array<Record<string, string>>,
    'amountInUAsset',
  );
  const leveragedSum = sumBy(
    data.leveragedGenesisParticipations as unknown as Array<Record<string, string>>,
    'amount',
  );
  const genesisAddr = collectBy(
    data.genesisParticipations as unknown as Array<Record<string, string>>,
    'depositer',
  );
  const preorderAddr = collectBy(
    data.preorderParticipations as unknown as Array<Record<string, string>>,
    'user',
  );
  const leveragedAddr = collectBy(
    data.leveragedGenesisParticipations as unknown as Array<Record<string, string>>,
    'user',
  );
  for (const verse of verses) {
    out.set(verse.verseId, {
      raised: {
        genesis: genesisSum.get(verse.verseId) ?? 0n,
        leveraged: leveragedSum.get(verse.verseId) ?? 0n,
        // The leg rows carry the interest only; the borrowed principal is not derivable here.
        leveragedDebt: null,
        preorder: preorderSum.get(verse.verseId) ?? 0n,
      },
      participantCount: new Set([
        ...(genesisAddr.get(verse.verseId) ?? []),
        ...(preorderAddr.get(verse.verseId) ?? []),
        ...(leveragedAddr.get(verse.verseId) ?? []),
      ]).size,
    });
  }
  return out;
}

type CacheEntry = SwrEntryBase & {
  /** last ok value — past TTL it serves immediately while a refresh runs */
  settled: DataResult<unknown> | null;
};

export type VerseListFilter = {
  stage?: 'genesis' | 'refund' | 'locked' | 'unlocked';
  flashGenesis?: boolean;
  /** substring match on name or symbol (case-insensitive) */
  query?: string;
};

/** One page of verses from a single chain's subgraph. raised/participantCount prefer the
 * mapping-accumulated stored totals; when the deployment predates the totals fields, the
 * repository falls back to summing the page's own participation rows. */
export type VersePageView = {
  chainId: number;
  verses: VerseSummaryView[];
  /** true when more rows exist past this page */
  hasMore: boolean;
};

export type SubgraphKeysetCursor = {
  /** Boundary value for `order.field` (BigInt decimal string, e.g. unix seconds). */
  value: string;
  /** Boundary verse_id (BigInt decimal string). */
  verseId: string;
  /** True on a DB-to-live failover boundary where DB broke ties numerically by verse_id. */
  numericTieBreak?: boolean;
};

/** Subgraph-orderable list keys (the page query pushes these down; derived keys sort in memory). */
export type VerseListOrder = {
  field: 'registeredAtTimestamp' | 'endTime' | 'unlockTime' | 'participantCount';
  direction: 'asc' | 'desc';
  cursor?: SubgraphKeysetCursor;
};

export interface GraphOnchainRepository {
  getVerseSummaries(chainId: number): Promise<DataResult<VerseSummaryView[]>>;
  getVerseHeads(chainId: number): Promise<DataResult<VerseHeadView[]>>;
  getVerseDetail(chainId: number, verseId: bigint): Promise<DataResult<VerseSummaryView | null>>;
  getVersePage(
    chainId: number,
    filter: VerseListFilter,
    first: number,
    skip: number,
    order?: VerseListOrder,
  ): Promise<DataResult<VersePageView>>;
  /** Whole filtered chain list (bounded 1000) for sorts the subgraph cannot express. */
  getVerseList(chainId: number, filter: VerseListFilter): Promise<DataResult<VerseSummaryView[]>>;
  /** Display fields for an explicit verse set (one `verseId_in` read) — the DB-ranked page's
   *  card hydration path. Ids are decimal strings; missing rows are simply absent. */
  getVerseCards(chainId: number, verseIds: readonly string[]): Promise<DataResult<VerseCardView[]>>;
  /** Raised sums + landed presence for an explicit verse set (powers the omni sidecar
   * without full pulls) */
  getRaisedSums(chainId: number, verseIds: readonly bigint[]): Promise<DataResult<VerseRaisedSums>>;
  /** Landed presence only (no sums): locked/unlocked cards never show the cross-chain total, so
   *  their sibling reads stop at "does this chain hold the verse" (value = that chain's
   *  memecoin, needed to sum the OFT supply for the deployed-stage market cap). */
  getVersePresence(
    chainId: number,
    verseIds: readonly bigint[],
  ): Promise<DataResult<Map<string, string | null>>>;
  /** Latest main-pool swap price per verse (sqrtPriceX96 + token ordering) — one query. */
  getVersePoolPrices(
    chainId: number,
    verseIds: readonly bigint[],
  ): Promise<DataResult<Map<string, { token0: string; token1: string; sqrtPriceX96: bigint }>>>;
  /** Hourly main-pool volume buckets since `sinceSec`, summed per verse — one query. */
  getVerseVolumes(
    chainId: number,
    verseIds: readonly bigint[],
    sinceSec: number,
  ): Promise<DataResult<Map<string, bigint>>>;
  /** LP fee accruals since `sinceSec` for every pool whose two currencies both sit in
   *  `currencies` (the verse's token set discovers its own four pools; `Pool.verseId` is
   *  main-pool-only so pairs are the verse-agnostic key). Key = sorted `currency0:currency1`
   *  lowercase pair, value = per-currency fee sums — the pool cards' 7d fee APR source. */
  getPoolLpFeesSince(
    chainId: number,
    currencies: readonly string[],
    sinceSec: number,
  ): Promise<DataResult<Map<string, Map<string, bigint>>>>;
  getHomeMetrics(chainId: number): Promise<DataResult<HomeMetricsView>>;
  /** Verse ids currently deployed (locked/unlocked) on one chain. The home metric dedupes
   *  these across chains; `complete` is false at the subgraph's 1000-row window so the caller
   *  can degrade instead of under-reporting. */
  getDeployedVerseIds(
    chainId: number,
  ): Promise<DataResult<{ verseIds: string[]; complete: boolean }>>;
  /** DAO tab sidecar: one cycle's finalized status (RPC has no view for it), the governor's
   *  proposal counts and (when a vault is passed) the vault's active-delegate count (delegatee
   *  addresses with nonzero delegated voting shares, self-delegation included). Cycle not yet
   *  indexed → finalized=false; absent/unindexed vault stats → activeDelegates=null, never 0. */
  getGovernanceStatus(
    chainId: number,
    governor: string,
    incentivizer: string,
    cycleId: bigint,
    vault?: string | null,
  ): Promise<
    DataResult<{
      finalized: boolean;
      proposalTotal: number;
      proposalActive: number;
      activeDelegates: number | null;
    }>
  >;
  /** Authoritative locked-at (settlement) timestamp for one verse, from the stage-change log.
   *  Null = not locked yet, chain not configured, or graph failure — the caller degrades,
   *  never fabricates. */
  getVerseLockedAt(chainId: number, verseId: bigint): Promise<number | null>;
  /** Same record for the Unlocked transition — the start of the liquidity protection window. */
  getVerseUnlockedAt(chainId: number, verseId: bigint): Promise<number | null>;
  /** Share price at a realized-return window's cutoff: the exchange rate of the last
   *  `AccumulateYields` at or before `cutoffSec` (null rate = no accrual before it → par). */
  getVaultAccrualBefore(
    chainId: number,
    vault: string,
    cutoffSec: number,
  ): Promise<DataResult<{ timestamp: number; rate: string } | null>>;
  /** Mapping-maintained `Vault` rows for a batch of vault addresses (one id_in lookup): the
   *  realized-return window samples resolved at each vault's latest accrual. Absent rows mean
   *  the vault (or this feature) is not indexed yet — the caller degrades, never fabricates. */
  getVaultAprStates(
    chainId: number,
    vaults: readonly string[],
  ): Promise<DataResult<Map<string, VaultAprStateView>>>;
  /** Live index head of one chain's subgraph (uncached `_meta` read) — the freshness gate
   * for post-write refreshes: the caller waits until this reaches the write's block. */
  getIndexedBlock(chainId: number): Promise<number | null>;
  /** Drop every verse-scoped cache entry (detail + detail-legs + raised-sums across all
   * chains) so the next read blocks on a fresh fetch. List/aggregate queries stay on their
   * TTL — a single verse's write must not flush whole-chain lists. */
  invalidateVerse(verseId: bigint): void;
  /** Drop one chain's list/aggregate entries (paged rows, aggregates, sibling sums/presence,
   *  home metrics). Used by the post-write refresh so the writer's own discovery list converges
   *  immediately instead of waiting out the list TTL. */
  invalidateLists(chainId: number): void;
}

type ConfigResolver = (chainId: number) => ResolvedChain;

/** Verse-scoped documents with the variables shape each is queried with at its only
 *  construction site — the single match table for post-write invalidation. List/aggregate
 *  documents stay out of the verse-scoped pass (one verse's write does not flush whole-chain
 *  lists); they are dropped by the explicit chain-scoped `invalidateLists` instead. */
export const VERSE_DOC_VARIABLE_SHAPES: ReadonlyArray<
  readonly [prefix: string, shape: 'id' | 'ids']
> = [
  ['query VerseDetail(', 'id'],
  ['query VerseParticipationLegs(', 'ids'],
  ['query VerseRaisedSums(', 'ids'],
  // The stage-change log moves on every changeStage — the one document a stage write DOES
  // move. Registered here (the gate-timeout path drops the verse scope) and below (the
  // deferred stage-only pass only runs the chain pass).
  ['query VerseStageChangeAt(', 'id'],
];

/** Document prefixes dropped by `invalidateLists` for one chain — everything cached on that
 *  chain's endpoint that a write can move, and that is not already covered per verse. Kept as
 *  a curated list (not "flush the endpoint") because the endpoint also holds one entry per
 *  verse per document: a chain-wide sweep would cold-start every OTHER verse's detail page
 *  after each write. Classification is mechanical — `tests/unit/data/graph-invalidation-
 *  coverage.test.ts` fails when a document is in neither table nor `NOT_INVALIDATED`. */
export const LIST_DOC_PREFIXES: readonly string[] = [
  // No argument list: a document that takes no variables has no `(` after its name, so the
  // prefix must stop at the name (an entry with `(` never matches the cache key).
  'query VerseAggregates',
  'query VerseScanHeads',
  'query VersePageRows(',
  'query VerseRaisedSums(',
  'query VerseParticipationLegs(',
  'query VersePresence(',
  'query VerseListAll(',
  'query VerseCards(',
  'query VersePoolPrices(',
  'query VerseVolumes(',
  'query HomeMetrics(',
  // Stage advance: the deployed-id set is filtered by stage, and the settlement log is what
  // the locked-at fallback reads.
  'query DeployedVerseIds',
  'query VerseStageChangeAt(',
  // Governance: propose/vote/claim writes move the cycle status and the proposal counts.
  'query GovernanceStatus(',
  // Pool fee APR (7d): swaps move the pools' fee windows, settlement adds the pools themselves.
  'query PoolIdsByCurrencies(',
  'query PoolLpFeeBuckets(',
  'query PoolLpFees(',
];

/** Documents that no post-write pass needs to drop, each with the reason it is out of scope.
 *  A document missing from all three lists fails the coverage contract test — that is the
 *  point of the list: a new document must be classified, never silently forgotten. */
export const NOT_INVALIDATED: ReadonlyMap<string, string> = new Map([
  [
    'VaultAccrualBefore',
    'moved by keeper accrual (AccumulateYields), which no site write performs',
  ],
  [
    'VaultAprStates',
    'vault mapping maintained by accrual; deposits/redeems mint at the current rate, so a site write moves no sample',
  ],
]);

/** Documents whose key space is bounded and chain-level — the only entries the Graph
 *  namespace may persist. This is deliberately NOT `LIST_DOC_PREFIXES` (the post-write
 *  invalidation drop table): that table also carries page/cursor/verse-id documents
 *  (`VersePageRows`, `VerseCards`, `VerseRaisedSums`, …) whose keys grow with browsing.
 *  Keep this list to documents with empty or fixed-per-chain variables. */
export const PERSISTED_DOC_PREFIXES: readonly string[] = [
  'query VerseAggregates',
  'query DeployedVerseIds',
  'query HomeMetrics(',
];

/** Safety cap for the Graph seed namespace; the allowlist keeps it far below this. */
const PERSIST_SEED_MAX_ENTRIES = 256;

function isPersistableDocument(document: string): boolean {
  return PERSISTED_DOC_PREFIXES.some((prefix) => document.startsWith(prefix));
}

/** `writeSeed` gets raw `endpoint|document|variables` keys, so the same allowlist must be
 *  expressible as a key predicate for the prune that removes out-of-scope entries. */
export function isPersistableSeedKey(key: string): boolean {
  const sep = key.indexOf('|');
  const sep2 = key.indexOf('|', sep + 1);
  if (sep < 0 || sep2 < 0) return false;
  return isPersistableDocument(key.slice(sep + 1, sep2));
}

/** Match a `endpoint|document|variables` cache/seed key against one verse id. Shared by the
 *  in-memory Map pass and the disk-seed pass so both layers drop exactly the same keys. */
function isVerseScopedKey(key: string, id: string): boolean {
  const sep = key.indexOf('|');
  const sep2 = key.indexOf('|', sep + 1);
  if (sep < 0 || sep2 < 0) return false;
  const shape = VERSE_DOC_VARIABLE_SHAPES.find(([prefix]) =>
    key.slice(sep + 1, sep2).startsWith(prefix),
  )?.[1];
  if (!shape) return false;
  try {
    const variables = JSON.parse(key.slice(sep2 + 1)) as { id?: string; ids?: string[] };
    return shape === 'id'
      ? variables.id === id
      : Array.isArray(variables.ids) && variables.ids.includes(id);
  } catch {
    return false;
  }
}

/** Studio gateway URLs embed the API key in their path; a log line carries only the host. */
function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return '<invalid-endpoint>';
  }
}

/** Failure class for the one-line monitoring record (architecture.md §13), derived from the
 *  port's error-message prefixes (graph-port throws HTTP-status, GraphQL-errors and no-data;
 *  fetch aborts surface as timeout/abort messages). */
function graphFailureClass(detail: string): string {
  const http = /^graph endpoint HTTP (\d+)$/.exec(detail);
  if (http) return `http-${http[1]}`;
  if (detail.startsWith('graph query errors:')) return 'graphql-errors';
  if (detail === 'graph response carried no data') return 'no-data';
  if (/abort|timed? ?out/i.test(detail)) return 'timeout';
  return 'unknown';
}

/** Query name off a document's first line — keeps the record one line despite multi-line
 *  GraphQL documents. */
function graphQueryName(document: string): string {
  return /^query ([A-Za-z0-9_]+)/.exec(document)?.[1] ?? 'unnamed';
}

/** Bounded wait before an over-age cache entry falls back to its last ok value: SSR latency
 *  stays bounded when the graph hangs (the port itself times out at 15 s), while a healthy
 *  refresh answers well under this. */
const STALE_WAIT_MAX_MS = 2_000;

/** Bound for the query-result cache: one entry per distinct endpoint/document/variables. A
 *  million-verse scan would otherwise retain every page it ever read for the process lifetime. */
const GRAPH_CACHE_LIMIT = 500;

class GraphRepository implements GraphOnchainRepository {
  private cache = new LruMap<string, CacheEntry>(GRAPH_CACHE_LIMIT);

  constructor(
    private readonly port: GraphPort,
    private readonly configFor: ConfigResolver = getChainConfig,
    // Graph list/aggregate TTL (verse summaries, home metrics): low churn, 60s.
    private readonly ttlMs = 60_000,
    private readonly now = () => Date.now(),
    /** disk-seed namespace; null (tests) keeps the cache memory-only */
    private readonly persistNs: string | null = null,
  ) {}

  /**
   * Short-TTL cache + in-flight dedup + stale-while-revalidate (§9): keyed by
   * endpoint+document+variables. Within TTL the settled value returns as-is; past TTL the last
   * ok value is served IMMEDIATELY while the refresh runs in background — a lagging or slow
   * graph never blocks page render. The stale window is bounded (two TTL windows): a value
   * older than that (idle process, hours-old disk seed) is not served blind, the request waits
   * for the refresh instead, so a page render never shows pre-idle figures. A failed refresh
   * expires the entry but keeps the settled value, so the next call retries and readers keep
   * seeing the last good data instead of a cached failure.
   */
  private cached<T>(
    endpoint: string,
    document: string,
    variables: Record<string, unknown>,
    run: () => Promise<DataResult<T>>,
  ): Promise<DataResult<T>> {
    const key = endpoint + '|' + document + '|' + JSON.stringify(variables);
    // Disk persistence is admission-controlled: only the bounded chain-level documents above
    // reach the seed file. Per-verse/page/cursor keys stay memory-only (the file rewrite is
    // O(whole namespace) per write and their key space grows with browsing).
    const persistNs = this.persistNs;
    const persist = persistNs != null && isPersistableDocument(document);
    return cachedSwr<CacheEntry, DataResult<unknown>>({
      cache: this.cache,
      key,
      ttlMs: this.ttlMs,
      staleWaitMaxMs: STALE_WAIT_MAX_MS,
      now: this.now,
      create: () => ({ at: 0, settled: null, inflight: null, lastFailedAt: null }),
      // cold process: seed from the disk seed store so the first hit serves the last ok
      // value instantly (stale) instead of paying the network round trip. The seed's settle
      // time rides into `at` — its age decides whether that shortcut is still allowed below.
      loadSeed: persist
        ? (entry) => {
            const seed = readSeed<DataResult<never>>(persistNs!, key, this.ttlMs * 2, this.now);
            if (seed?.value && seed.value.status === 'ok') {
              entry.settled = seed.value;
              entry.at = seed.at;
            }
          }
        : undefined,
      hasValue: (entry) => entry.settled !== null,
      valueOf: (entry) => entry.settled as DataResult<unknown>,
      run: () =>
        run().catch((e: unknown) => {
          // §13: the fold to unavailable below is the only surface a transport failure gets,
          // and a warm entry (settled non-null) never shows it to callers — this record is
          // the failure's only retrievable trace.
          const detail = e instanceof Error ? e.message : String(e);
          console.warn(
            `[graph] query failed class=${graphFailureClass(detail)} query=${graphQueryName(document)} endpoint=${endpointHost(endpoint)} detail=${detail}`,
          );
          return unavailable<T>('rpc-error', detail);
        }),
      onValue: (entry, value) => {
        entry.inflight = null;
        if (value.status === 'ok') {
          entry.at = this.now();
          entry.lastFailedAt = null;
          entry.settled = value;
          if (persist) {
            writeSeed(persistNs!, key, entry.at, value, {
              maxAgeMs: this.ttlMs * 2,
              maxEntries: PERSIST_SEED_MAX_ENTRIES,
              keep: isPersistableSeedKey,
            });
          }
        } else {
          entry.at = 0;
          entry.lastFailedAt = this.now();
        }
      },
      // A failed refresh must not blank a page that already has data; a hanging source must not
      // turn every render into a 15 s block: wait up to STALE_WAIT_MAX_MS for the refresh, then
      // fall back to the last ok value.
      preferRefreshed: (value, settled) => (value.status === 'ok' ? value : settled),
    }) as Promise<DataResult<T>>;
  }

  /** Pre-totals fallback shared by every verse reader: null stored totals mean the endpoint
   *  serves an older schema, so the missing rows' participation legs are summed. */
  private async loadLegSums(
    chainId: number,
    verses: VersePageRow[],
  ): Promise<
    DataResult<Map<string, { raised: VerseSummaryView['raised']; participantCount: number }>>
  > {
    const missing = verses.filter((verse) => !hasStoredTotals(verse));
    if (missing.length === 0) return ok(new Map());
    const legs = await this.querySilently<Omit<VersePageData, 'verses'>>(
      chainId,
      PARTICIPATION_LEGS_QUERY,
      { ids: missing.map((verse) => verse.verseId) },
    );
    if (legs.status !== 'ok') return legs;
    return ok(sumPageRows(missing, { verses: missing, ...legs.data }));
  }

  /**
   * Silent-degrade query runner (§9 + §24): a lagging index returns its (slightly stale)
   * aggregates unchanged — index lag has no user-visible state, no marker field anywhere.
   */
  private async querySilently<T>(
    chainId: number,
    document: string,
    variables: Record<string, unknown>,
  ): Promise<DataResult<T>> {
    const resolved = this.configFor(chainId);
    if (resolved.status !== 'ok' || !resolved.config.subgraphEndpoint)
      return unavailable<T>('not-configured', `chain ${chainId} has no subgraph endpoint`);
    const endpoint = resolved.config.subgraphEndpoint;
    return this.cached<T>(endpoint, document, variables, async () => {
      const response = await this.port.query<T>(endpoint, document, variables);
      return ok<T>(response.data);
    });
  }

  async getVerseSummaries(chainId: number): Promise<DataResult<VerseSummaryView[]>> {
    const r = await this.querySilently<{ verses: VersePageRow[] }>(
      chainId,
      VERSE_AGGREGATE_QUERY,
      {},
    );
    if (r.status !== 'ok') return r;
    const verses = r.data.verses;
    const sums = await this.loadLegSums(chainId, verses);
    if (sums.status !== 'ok') return sums;
    return ok(verses.map((verse) => toSummaryView(chainId, verse, sums.data.get(verse.verseId))));
  }

  async getVerseHeads(chainId: number): Promise<DataResult<VerseHeadView[]>> {
    const r = await this.querySilently<{ verses: VerseHeadRow[] }>(
      chainId,
      VERSE_SCAN_HEADS_QUERY,
      {},
    );
    if (r.status !== 'ok') return r;
    return ok(
      r.data.verses.map((verse) => ({
        chainId,
        verseId: BigInt(verse.verseId),
        name: verse.name,
        symbol: verse.symbol,
        stage: verse.stage as VerseHeadView['stage'],
        uAsset: verse.uAsset,
        endTime: BigInt(verse.endTime),
        unlockTime: BigInt(verse.unlockTime),
      })),
    );
  }

  async getVerseDetail(
    chainId: number,
    verseId: bigint,
  ): Promise<DataResult<VerseSummaryView | null>> {
    // Point read: one verse row by id (stored totals included) — never the full list. A
    // pre-totals endpoint falls back to the verseId_in-scoped legs for this one id.
    const r = await this.querySilently<{ verses: VersePageRow[] }>(
      chainId,
      `query VerseDetail($id: BigInt!) {
        verses(first: 1, where: { verseId: $id }) {
          verseId name symbol description stage flashGenesis uAsset memecoin pol yieldVault governor incentivizer
          endTime unlockTime omnichainIds communities registeredAtTimestamp
          totalGenesisFunds totalLeveragedInterest totalLeveragedDebt totalPreorderFunds participantCount
        }
        ${META_FRAGMENT}
      }`,
      { id: String(verseId) },
    );
    if (r.status !== 'ok') return r;
    const verse = r.data.verses[0];
    if (!verse) return ok(null);
    if (hasStoredTotals(verse)) return ok(toSummaryView(chainId, verse));
    const sums = await this.loadLegSums(chainId, [verse]);
    if (sums.status !== 'ok') return sums;
    return ok(toSummaryView(chainId, verse, sums.data.get(verse.verseId)));
  }

  async getVersePage(
    chainId: number,
    filter: VerseListFilter,
    first: number,
    skip: number,
    order?: VerseListOrder,
  ): Promise<DataResult<VersePageView>> {
    const allowedFields = new Set([
      'registeredAtTimestamp',
      'endTime',
      'unlockTime',
      'participantCount',
    ]);
    const orderField = order ? order.field : 'verseId';
    const orderDirection = order ? order.direction : 'asc';
    if (order && !allowedFields.has(orderField)) {
      return unavailable('rpc-error', `invalid verse order field: ${String(orderField)}`);
    }
    if (orderDirection !== 'asc' && orderDirection !== 'desc') {
      return unavailable('rpc-error', `invalid verse order direction: ${String(orderDirection)}`);
    }
    const size = Math.max(
      1,
      Math.min(Math.floor(first) || VERSE_PAGE_SIZE_MAX, VERSE_PAGE_SIZE_MAX),
    );
    const keyset = order?.cursor;
    const offset = keyset ? 0 : Math.max(0, Math.floor(skip) || 0);
    const baseWhere = versePageWhere(filter);
    const pageQuery = `query VersePageRows($where: Verse_filter, $first: Int!, $skip: Int!) {
        verses(first: $first, skip: $skip, orderBy: ${orderField}, orderDirection: ${orderDirection}, where: $where) {
          verseId name symbol description stage flashGenesis uAsset memecoin pol yieldVault governor incentivizer
          endTime unlockTime omnichainIds communities registeredAtTimestamp
          totalGenesisFunds totalLeveragedInterest totalLeveragedDebt totalPreorderFunds participantCount
        }
        ${META_FRAGMENT}
      }`;
    let window: VersePageRow[];
    if (keyset && order) {
      if (!/^\d+$/.test(keyset.value) || !/^\d+$/.test(keyset.verseId)) {
        return unavailable('rpc-error', 'invalid keyset cursor boundary');
      }
      const op = orderDirection === 'asc' ? 'gt' : 'lt';
      if (keyset.numericTieBreak) {
        const tieClause: Record<string, unknown> = { [orderField]: keyset.value };
        const pastClause: Record<string, unknown> = { [`${orderField}_${op}`]: keyset.value };
        const tieWhere =
          Object.keys(baseWhere).length === 0 ? tieClause : { and: [baseWhere, tieClause] };
        const pastWhere =
          Object.keys(baseWhere).length === 0 ? pastClause : { and: [baseWhere, pastClause] };
        const [tieRes, pastRes] = await Promise.all([
          this.querySilently<{ verses: VersePageRow[] }>(chainId, pageQuery, {
            where: tieWhere,
            first: 1000,
            skip: 0,
          }),
          this.querySilently<{ verses: VersePageRow[] }>(chainId, pageQuery, {
            where: pastWhere,
            first: size + 1,
            skip: 0,
          }),
        ]);
        if (tieRes.status !== 'ok') return tieRes;
        if (pastRes.status !== 'ok') return pastRes;
        const boundaryId = BigInt(keyset.verseId);
        const dir = orderDirection === 'asc' ? 1 : -1;
        const tieRows = tieRes.data.verses
          .filter((row) => {
            const id = BigInt(row.verseId);
            return dir === 1 ? id > boundaryId : id < boundaryId;
          })
          .sort((left, right) => {
            const a = BigInt(left.verseId);
            const b = BigInt(right.verseId);
            if (a === b) return 0;
            return (a < b ? -1 : 1) * dir;
          });
        window = [...tieRows, ...pastRes.data.verses];
      } else {
        const boundaryWhere: Record<string, unknown> = {
          or: [
            { [`${orderField}_${op}`]: keyset.value },
            {
              and: [
                { [orderField]: keyset.value },
                { [`id_${op}`]: `${chainId}-${keyset.verseId}` },
              ],
            },
          ],
        };
        const where =
          Object.keys(baseWhere).length === 0 ? boundaryWhere : { and: [baseWhere, boundaryWhere] };
        const rows = await this.querySilently<{ verses: VersePageRow[] }>(chainId, pageQuery, {
          where,
          first: size + 1,
          skip: offset,
        });
        if (rows.status !== 'ok') return rows;
        window = rows.data.verses;
      }
    } else {
      const rows = await this.querySilently<{ verses: VersePageRow[] }>(chainId, pageQuery, {
        where: baseWhere,
        first: size + 1,
        skip: offset,
      });
      if (rows.status !== 'ok') return rows;
      window = rows.data.verses;
    }
    const hasMore = window.length > size;
    const page = hasMore ? window.slice(0, size) : window;
    if (page.length === 0) return ok({ chainId, verses: [], hasMore: false });
    const sums = await this.loadLegSums(chainId, page);
    if (sums.status !== 'ok') return sums;
    const verses = page.map((verse) => toSummaryView(chainId, verse, sums.data.get(verse.verseId)));
    return ok({ chainId, verses, hasMore });
  }

  async getVerseList(
    chainId: number,
    filter: VerseListFilter,
  ): Promise<DataResult<VerseSummaryView[]>> {
    // Full filtered list for derived sorts (progress/size/marketcap/...). Bounded at 1000 rows —
    // the subgraph's per-request cap; past that a derived sort needs an indexed rollup.
    const where = versePageWhere(filter);
    const rows = await this.querySilently<{ verses: VersePageRow[] }>(
      chainId,
      `query VerseListAll($where: Verse_filter) {
        verses(first: 1000, orderBy: verseId, orderDirection: asc, where: $where) {
          verseId name symbol description stage flashGenesis uAsset memecoin pol yieldVault governor incentivizer
          endTime unlockTime omnichainIds communities registeredAtTimestamp
          totalGenesisFunds totalLeveragedInterest totalLeveragedDebt totalPreorderFunds participantCount
        }
        ${META_FRAGMENT}
      }`,
      { where },
    );
    if (rows.status !== 'ok') return rows;
    const list = rows.data.verses;
    const sums = await this.loadLegSums(chainId, list);
    if (sums.status !== 'ok') return sums;
    return ok(list.map((verse) => toSummaryView(chainId, verse, sums.data.get(verse.verseId))));
  }

  async getVerseCards(
    chainId: number,
    verseIds: readonly string[],
  ): Promise<DataResult<VerseCardView[]>> {
    const ids = normalizeVerseIds(verseIds, true);
    if (ids.length === 0) return ok([]);
    // One verseId_in read: a DB-ranked page hydrates its whole card set without point reads.
    const r = await this.querySilently<{ verses: VerseCardRow[] }>(
      chainId,
      `query VerseCards($ids: [BigInt!]) {
        verses(first: 1000, where: { verseId_in: $ids }) {
          verseId name symbol description stage flashGenesis uAsset memecoin
          omnichainIds communities registeredAtTimestamp endTime unlockTime
        }
        ${META_FRAGMENT}
      }`,
      { ids },
    );
    if (r.status !== 'ok') return r;
    return ok(
      r.data.verses.map((verse) => ({
        chainId,
        verseId: BigInt(verse.verseId),
        name: verse.name,
        symbol: verse.symbol,
        description: verse.description ?? null,
        stage: verse.stage as VerseCardView['stage'],
        flashGenesis: verse.flashGenesis,
        uAsset: verse.uAsset,
        memecoin: verse.memecoin,
        omnichainIds: verse.omnichainIds.map((value) => BigInt(value)),
        communities: verse.communities,
        registeredAt: BigInt(verse.registeredAtTimestamp),
        endTime: BigInt(verse.endTime),
        unlockTime: BigInt(verse.unlockTime),
      })),
    );
  }

  async getRaisedSums(
    chainId: number,
    verseIds: readonly bigint[],
  ): Promise<DataResult<VerseRaisedSums>> {
    if (verseIds.length === 0) {
      return ok({
        sums: new Map(),
        participants: new Map(),
        stages: new Map(),
        present: new Map(),
        governors: new Map(),
        uAssets: new Map(),
      });
    }
    const ids = normalizeVerseIds(verseIds);
    // Stored totals + presence in one round trip. The participation legs are a separate,
    // conditional read: only rows whose totals are null (a pre-totals endpoint) need them, and
    // pulling up to 3×1000 participation rows for every sibling on every page is pure payload
    // waste once the totals exist (same discipline as the detail read).
    const r = await this.querySilently<{
      verses: Array<
        Pick<
          VersePageRow,
          | 'verseId'
          | 'memecoin'
          | 'stage'
          | 'governor'
          | 'uAsset'
          | 'participantCount'
          | 'totalGenesisFunds'
          | 'totalLeveragedInterest'
          | 'totalLeveragedDebt'
          | 'totalPreorderFunds'
        >
      >;
    }>(
      chainId,
      `query VerseRaisedSums($ids: [BigInt!]) {
        verses(first: 1000, where: { verseId_in: $ids }) {
          verseId memecoin stage governor uAsset participantCount totalGenesisFunds totalLeveragedInterest totalLeveragedDebt totalPreorderFunds
        }
        ${META_FRAGMENT}
      }`,
      { ids },
    );
    if (r.status !== 'ok') return r;
    const sums = new Map(
      r.data.verses
        .filter(
          (verse) =>
            verse.totalGenesisFunds != null &&
            verse.totalLeveragedInterest != null &&
            verse.totalPreorderFunds != null,
        )
        .map((verse) => [
          verse.verseId,
          {
            genesis: BigInt(verse.totalGenesisFunds as string),
            leveraged: BigInt(verse.totalLeveragedInterest as string),
            leveragedDebt:
              verse.totalLeveragedDebt != null ? BigInt(verse.totalLeveragedDebt) : null,
            preorder: BigInt(verse.totalPreorderFunds as string),
          } satisfies VerseSummaryView['raised'],
        ]),
    );
    const participants = new Map(
      r.data.verses
        .filter((verse) => typeof verse.participantCount === 'number')
        .map((verse) => [verse.verseId, verse.participantCount as number]),
    );
    const missing = r.data.verses.filter((verse) => !sums.has(verse.verseId));
    if (missing.length > 0) {
      const missingIds = missing.map((verse) => verse.verseId);
      const legs = await this.querySilently<Omit<VersePageData, 'verses'>>(
        chainId,
        PARTICIPATION_LEGS_QUERY,
        { ids: missingIds },
      );
      if (legs.status !== 'ok') return legs;
      const sumsByLegs = sumPageRows(
        missing.map((verse) => ({ verseId: verse.verseId }) as VersePageRow),
        { verses: [], ...legs.data },
      );
      for (const [id, entry] of sumsByLegs) {
        sums.set(id, entry.raised);
        participants.set(id, entry.participantCount);
      }
    }
    return ok({
      sums,
      participants,
      stages: new Map(
        r.data.verses.map((verse) => [verse.verseId, verse.stage as VerseSummaryView['stage']]),
      ),
      present: new Map(r.data.verses.map((verse) => [verse.verseId, verse.memecoin])),
      governors: new Map(r.data.verses.map((verse) => [verse.verseId, verse.governor ?? null])),
      uAssets: new Map(r.data.verses.map((verse) => [verse.verseId, verse.uAsset])),
    });
  }

  /** Presence-only sibling read: which of these verse ids this chain's subgraph holds. Used by
   *  pages whose cards never display the cross-chain total (locked/unlocked), where fetching
   *  the raised sums too would be wasted work. */
  async getVersePresence(
    chainId: number,
    verseIds: readonly bigint[],
  ): Promise<DataResult<Map<string, string | null>>> {
    if (verseIds.length === 0) return ok(new Map());
    const ids = normalizeVerseIds(verseIds);
    const r = await this.querySilently<{
      verses: Array<{ verseId: string; memecoin: string | null }>;
    }>(
      chainId,
      `query VersePresence($ids: [BigInt!]) {
        verses(first: 1000, where: { verseId_in: $ids }) { verseId memecoin }
        ${META_FRAGMENT}
      }`,
      { ids },
    );
    if (r.status !== 'ok') return r;
    return ok(new Map(r.data.verses.map((verse) => [verse.verseId, verse.memecoin])));
  }

  async getVersePoolPrices(
    chainId: number,
    verseIds: readonly bigint[],
  ): Promise<DataResult<Map<string, { token0: string; token1: string; sqrtPriceX96: bigint }>>> {
    if (verseIds.length === 0) return ok(new Map());
    const ids = normalizeVerseIds(verseIds);
    // `Pool.verseId` is set only on the main (memecoin/uAsset) pool, so this stays one row per
    // verse; `lastSqrtPriceX96` rides the same row (no swap-history aggregation).
    const r = await this.querySilently<{
      pools: Array<{
        verseId: string;
        currency0: string;
        currency1: string;
        lastSqrtPriceX96: string | null;
      }>;
    }>(
      chainId,
      `query VersePoolPrices($ids: [BigInt!]) {
        pools(first: 1000, where: { verseId_in: $ids }) {
          verseId currency0 currency1 lastSqrtPriceX96
        }
        ${META_FRAGMENT}
      }`,
      { ids },
    );
    if (r.status !== 'ok') return r;
    const out = new Map<string, { token0: string; token1: string; sqrtPriceX96: bigint }>();
    for (const pool of r.data.pools ?? []) {
      if (pool.lastSqrtPriceX96 == null) continue;
      out.set(pool.verseId, {
        token0: pool.currency0,
        token1: pool.currency1,
        sqrtPriceX96: BigInt(pool.lastSqrtPriceX96),
      });
    }
    return ok(out);
  }

  async getVerseVolumes(
    chainId: number,
    verseIds: readonly bigint[],
    sinceSec: number,
  ): Promise<DataResult<Map<string, bigint>>> {
    if (verseIds.length === 0) return ok(new Map());
    const ids = normalizeVerseIds(verseIds);
    const BATCH_SIZE = 200;
    const CONCURRENCY = 4;
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      batches.push(ids.slice(i, i + BATCH_SIZE));
    }
    const batchResults = new Array<DataResult<Map<string, bigint>>>(batches.length);
    let nextBatch = 0;
    const workers = Math.min(CONCURRENCY, batches.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        while (nextBatch < batches.length) {
          const current = nextBatch;
          nextBatch += 1;
          const batchIds = batches[current]!;
          const local = new Map<string, bigint>();
          let lastId: string | null = null;
          let failed: DataResult<Map<string, bigint>> | null = null;
          for (let page = 0; page < 50; page++) {
            const where: Record<string, unknown> = {
              verseId_in: batchIds,
              hourStart_gte: String(sinceSec),
              ...(lastId != null ? { id_gt: lastId } : {}),
            };
            const r = await this.querySilently<{
              verseHourDatas: Array<{ id?: string; verseId: string; volumeUAsset: string }>;
            }>(
              chainId,
              `query VerseVolumes($where: VerseHourData_filter) {
                verseHourDatas(first: 1000, orderBy: id, orderDirection: asc, where: $where) {
                  id verseId volumeUAsset
                }
                ${META_FRAGMENT}
              }`,
              { where },
            );
            if (r.status !== 'ok') {
              failed = r;
              break;
            }
            const rows = r.data.verseHourDatas ?? [];
            for (const row of rows) {
              local.set(row.verseId, (local.get(row.verseId) ?? 0n) + BigInt(row.volumeUAsset));
            }
            if (rows.length < 1000) break;
            const nextId = rows.at(-1)?.id ?? null;
            if (!nextId || nextId === lastId) break;
            lastId = nextId;
          }
          batchResults[current] = failed ?? ok(local);
        }
      }),
    );
    const out = new Map<string, bigint>();
    for (const res of batchResults) {
      if (res.status !== 'ok') return res;
      for (const [verseId, volume] of res.data) {
        out.set(verseId, (out.get(verseId) ?? 0n) + volume);
      }
    }
    return ok(out);
  }

  async getPoolLpFeesSince(
    chainId: number,
    currencies: readonly string[],
    sinceSec: number,
  ): Promise<DataResult<Map<string, Map<string, bigint>>>> {
    if (currencies.length === 0) return ok(new Map());
    const cur = [...new Set(currencies.map((c) => c.toLowerCase()))];
    // Step 1 — discover the pools by currency pair (both sides within the verse's token
    // set); the poolId (PoolManager key) is not derivable client-side
    const poolsR = await this.querySilently<{
      pools: Array<{ poolId: string; currency0: string; currency1: string }>;
    }>(
      chainId,
      `query PoolIdsByCurrencies($c0: [Bytes!], $c1: [Bytes!]) {
        pools(first: 1000, where: { currency0_in: $c0, currency1_in: $c1 }) {
          poolId currency0 currency1
        }
        ${META_FRAGMENT}
      }`,
      { c0: cur, c1: cur },
    );
    if (poolsR.status !== 'ok') return poolsR;
    const pools = poolsR.data.pools ?? [];
    const out = new Map<string, Map<string, bigint>>();
    if (pools.length === 0) return ok(out);
    // Pair keys are order-insensitive (sorted lowercase join) so the caller matches a pool
    // from its own token pair without knowing the subgraph's token ordering
    const pairKey = (a: string, b: string) =>
      [a, b]
        .map((x) => x.toLowerCase())
        .sort()
        .join(':');
    const pairByPoolId = new Map<string, string>();
    for (const pool of pools) {
      const key = pairKey(pool.currency0, pool.currency1);
      pairByPoolId.set(pool.poolId, key);
      if (!out.has(key)) out.set(key, new Map());
    }
    // Step 2 — hourly lp-fee rollup buckets (index-time aggregation over the PoolFee(lp)
    // stream): rows scale with the window (pools × currencies × 168h ≤ ~1.3k), never with
    // swap volume; the raw-event pagination below is O(events) with a page cap a busy pool
    // would hit, silently understating APR. The since-cutoff floors to the whole hour
    // containing it (hourStart_gte) — at most one extra partial bucket at the window's old
    // edge, same aligned-hour semantics as the volume rollup
    const sinceHour = Math.floor(sinceSec / 3600) * 3600;
    const poolIds = [...pairByPoolId.keys()];
    const buckets = await this.queryLpFeeBuckets(chainId, poolIds, sinceHour, pairByPoolId);
    if (buckets.status === 'ok') return ok(buckets.data);
    if (buckets.failedPage > 0) {
      // Page 0 answered, so the bucket entity exists and the window was only partially read
      // — return unavailable rather than a partial sum or a mixed bucket+raw total.
      return buckets.failure;
    }
    // Pre-rollup deployments reject the bucket entity (unknown field) — fall back to the
    // raw windowed event pagination so the APR keeps working until the subgraph upgrade
    // lands; the fallback self-retires the moment the rollup answers
    return this.queryLpFeeEvents(chainId, poolIds, sinceSec, pairByPoolId, out);
  }

  /** Rollup-bucket leg of getPoolLpFeesSince; accumulates into a local map and returns it
   *  only after the full pagination completes (never mutates a caller-owned map). */
  private async queryLpFeeBuckets(
    chainId: number,
    poolIds: string[],
    sinceHour: number,
    pairByPoolId: Map<string, string>,
  ): Promise<
    | { status: 'ok'; data: Map<string, Map<string, bigint>> }
    | { status: 'unavailable'; failure: UnavailableData; failedPage: number }
  > {
    const sums = new Map<string, Map<string, bigint>>();
    for (const pair of pairByPoolId.values()) {
      if (!sums.has(pair)) sums.set(pair, new Map());
    }
    for (let page = 0; page < 25; page++) {
      const r = await this.querySilently<{
        poolFeeHourDatas: Array<{ poolId: string; currency: string; amountLp: string }>;
      }>(
        chainId,
        `query PoolLpFeeBuckets($ids: [Bytes!], $since: BigInt!, $skip: Int!) {
          poolFeeHourDatas(
            first: 1000
            skip: $skip
            where: { poolId_in: $ids, hourStart_gte: $since }
          ) {
            poolId currency amountLp
          }
          ${META_FRAGMENT}
        }`,
        { ids: poolIds, since: String(sinceHour), skip: page * 1000 },
      );
      if (r.status !== 'ok') return { status: 'unavailable', failure: r, failedPage: page };
      for (const bucket of r.data.poolFeeHourDatas ?? []) {
        const pair = pairByPoolId.get(bucket.poolId);
        if (pair == null) continue;
        const fees = sums.get(pair)!;
        const currency = bucket.currency.toLowerCase();
        fees.set(currency, (fees.get(currency) ?? 0n) + BigInt(bucket.amountLp));
      }
      if ((r.data.poolFeeHourDatas ?? []).length < 1000) break;
    }
    return { status: 'ok', data: sums };
  }

  /** Raw-event fallback leg of getPoolLpFeesSince (pre-rollup deployments); folds rows
   * into `out` in place — same output shape, O(events) cost, kept only until the
   * PoolFeeHourData rollup deploys */
  private async queryLpFeeEvents(
    chainId: number,
    poolIds: string[],
    sinceSec: number,
    pairByPoolId: Map<string, string>,
    out: Map<string, Map<string, bigint>>,
  ): Promise<DataResult<Map<string, Map<string, bigint>>>> {
    for (let page = 0; page < 25; page++) {
      const r = await this.querySilently<{
        poolFees: Array<{ poolId: string; currency: string; amount: string }>;
      }>(
        chainId,
        `query PoolLpFees($ids: [Bytes!], $since: BigInt!, $skip: Int!) {
          poolFees(
            first: 1000
            skip: $skip
            where: { poolId_in: $ids, kind: "lp", blockTimestamp_gte: $since }
          ) {
            poolId currency amount
          }
          ${META_FRAGMENT}
        }`,
        { ids: poolIds, since: String(sinceSec), skip: page * 1000 },
      );
      if (r.status !== 'ok') return r;
      for (const fee of r.data.poolFees ?? []) {
        const pair = pairByPoolId.get(fee.poolId);
        if (pair == null) continue;
        const bucket = out.get(pair)!;
        const currency = fee.currency.toLowerCase();
        bucket.set(currency, (bucket.get(currency) ?? 0n) + BigInt(fee.amount));
      }
      if ((r.data.poolFees ?? []).length < 1000) break;
    }
    return ok(out);
  }

  async getHomeMetrics(chainId: number): Promise<DataResult<HomeMetricsView>> {
    // Chain-wide totals come from the single ProtocolStats row the mappings maintain — O(1),
    // independent of verse/participation volume. An endpoint without the row (pre-stats
    // version) degrades to the bounded aggregate read below.
    const statsResult = await this.querySilently<{
      protocolStats: {
        verseCount: number;
        deployedVerseCount: number;
        participantCount: number;
        participationTotal: string;
      } | null;
    }>(
      chainId,
      `query HomeMetrics($id: ID!) {
        protocolStats(id: $id) {
          verseCount deployedVerseCount participantCount participationTotal
        }
        ${META_FRAGMENT}
      }`,
      { id: `${chainId}-protocol` },
    );
    const stats =
      statsResult.status === 'ok' ? (statsResult.data.protocolStats ?? undefined) : undefined;
    if (stats) {
      return ok({
        verseCount: stats.verseCount,
        deployedVerseCount: stats.deployedVerseCount,
        participantCount: stats.participantCount,
        participationTotal: BigInt(stats.participationTotal),
      });
    }
    const r = await this.querySilently<{ verses: VersePageRow[] }>(
      chainId,
      VERSE_AGGREGATE_QUERY,
      {},
    );
    if (r.status !== 'ok') return r;
    const verses = r.data.verses;
    const sums = await this.loadLegSums(chainId, verses);
    if (sums.status !== 'ok') return sums;
    const views = verses.map((verse) =>
      toSummaryView(chainId, verse, sums.data.get(verse.verseId)),
    );
    return ok({
      verseCount: views.length,
      deployedVerseCount: views.filter((v) => v.stage === 'locked' || v.stage === 'unlocked')
        .length,
      // Σ per-verse figures: participation totals stay exact (event-accumulated); per-verse
      // participantCounts can double-count one address across verses — chain-level
      // distinctness only exists in ProtocolStats, and this branch runs while it is missing.
      participantCount: views.reduce((sum, view) => sum + view.participantCount, 0),
      participationTotal: views.reduce(
        (sum, view) => sum + view.raised.genesis + view.raised.leveraged + view.raised.preorder,
        0n,
      ),
    });
  }

  async getDeployedVerseIds(
    chainId: number,
  ): Promise<DataResult<{ verseIds: string[]; complete: boolean }>> {
    // Minimal projection: the home page only needs the ids to dedupe economies across chains.
    // At the 1000-row window an exactly-full page cannot be distinguished from truncation, so
    // it reports incomplete and the caller degrades to null instead of under-reporting.
    const r = await this.querySilently<{ verses: Array<{ verseId: string }> }>(
      chainId,
      `query DeployedVerseIds {
        verses(first: 1000, orderBy: verseId, orderDirection: asc, where: { stage_in: ["locked", "unlocked"] }) {
          verseId
        }
        ${META_FRAGMENT}
      }`,
      {},
    );
    if (r.status !== 'ok') return r;
    return ok({
      verseIds: r.data.verses.map((verse) => verse.verseId),
      complete: r.data.verses.length < 1000,
    });
  }

  async getGovernanceStatus(
    chainId: number,
    governor: string,
    incentivizer: string,
    cycleId: bigint,
    vault?: string | null,
  ): Promise<
    DataResult<{
      finalized: boolean;
      proposalTotal: number;
      proposalActive: number;
      activeDelegates: number | null;
    }>
  > {
    const vaultStatsId = vault != null ? `${chainId}-${vault.toLowerCase()}-vote-stats` : null;
    const baseVars = { incentivizer, cycleId: String(cycleId), governor };
    if (vaultStatsId != null) {
      const r = await this.querySilently<{
        governanceCycles: Array<{ status: string }>;
        governanceProposals: Array<{ status: string }>;
        vaultVoteStats: { activeDelegateCount: number } | null;
      }>(
        chainId,
        `query GovernanceStatus($incentivizer: Bytes!, $cycleId: BigInt!, $governor: Bytes!, $vaultStatsId: ID!) {
          governanceCycles(first: 1, where: { incentivizer: $incentivizer, cycleId: $cycleId }) { status }
          governanceProposals(first: 1000, where: { governor: $governor }) { status }
          vaultVoteStats(id: $vaultStatsId) { activeDelegateCount }
          ${META_FRAGMENT}
        }`,
        { ...baseVars, vaultStatsId },
      );
      if (r.status !== 'ok') return r;
      return ok({
        finalized: r.data.governanceCycles[0]?.status === 'finalized',
        proposalTotal: r.data.governanceProposals.length,
        proposalActive: r.data.governanceProposals.filter((row) => row.status === 'active').length,
        activeDelegates: r.data.vaultVoteStats?.activeDelegateCount ?? null,
      });
    }
    const r = await this.querySilently<{
      governanceCycles: Array<{ status: string }>;
      governanceProposals: Array<{ status: string }>;
    }>(
      chainId,
      `query GovernanceStatus($incentivizer: Bytes!, $cycleId: BigInt!, $governor: Bytes!) {
        governanceCycles(first: 1, where: { incentivizer: $incentivizer, cycleId: $cycleId }) { status }
        governanceProposals(first: 1000, where: { governor: $governor }) { status }
        ${META_FRAGMENT}
      }`,
      baseVars,
    );
    if (r.status !== 'ok') return r;
    return ok({
      finalized: r.data.governanceCycles[0]?.status === 'finalized',
      proposalTotal: r.data.governanceProposals.length,
      proposalActive: r.data.governanceProposals.filter((row) => row.status === 'active').length,
      activeDelegates: null,
    });
  }

  async getVerseLockedAt(chainId: number, verseId: bigint): Promise<number | null> {
    return this.getVerseStageChangeAt(chainId, verseId, 'locked');
  }

  async getVerseUnlockedAt(chainId: number, verseId: bigint): Promise<number | null> {
    return this.getVerseStageChangeAt(chainId, verseId, 'unlocked');
  }

  /** Newest `VerseStageChange` block time for the verse's transition into `stage` (the
   *  mapping records the event's own block timestamp — the transaction that moved the verse). */
  private async getVerseStageChangeAt(
    chainId: number,
    verseId: bigint,
    stage: 'locked' | 'unlocked',
  ): Promise<number | null> {
    try {
      const r = await this.querySilently<{ verseStageChanges: Array<{ blockTimestamp: string }> }>(
        chainId,
        `query VerseStageChangeAt($id: BigInt!) { verseStageChanges(where: { verseId: $id, stage: "${stage}" }, orderBy: blockTimestamp, orderDirection: desc, first: 1) { blockTimestamp } }`,
        { id: verseId.toString() },
      );
      if (r.status !== 'ok') return null;
      const ts = Number(r.data.verseStageChanges[0]?.blockTimestamp);
      return Number.isFinite(ts) && ts > 0 ? ts : null;
    } catch (e) {
      // §13: a failure folded to null here must still leave a retrievable record
      const detail = e instanceof Error ? e.message : String(e);
      console.warn(
        `[graph] stage-change-at read failed class=${graphFailureClass(detail)} chain=${chainId} stage=${stage} detail=${detail}`,
      );
      return null;
    }
  }

  /**
   * Share price at a realized-return window's cutoff: the `exchangeRate` of the last
   * `AccumulateYields` at or before `cutoffSec`. The rate is emitted by the vault itself, so the
   * baseline needs no interpolation — share price is piecewise constant between accruals, and
   * deposits/redeems mint and burn at the current rate (no price move). A `null` rate means no
   * accrual before the cutoff, i.e. the vault was still at par.
   */
  async getVaultAccrualBefore(
    chainId: number,
    vault: string,
    cutoffSec: number,
  ): Promise<DataResult<{ timestamp: number; rate: string } | null>> {
    const r = await this.querySilently<{
      vaultActivities: Array<{ blockTimestamp: string; exchangeRate: string | null }>;
    }>(
      chainId,
      `query VaultAccrualBefore($vault: Bytes!, $cutoff: BigInt!) {
        vaultActivities(first: 1, orderBy: blockTimestamp, orderDirection: desc,
          where: { vault: $vault, kind: "yields-accumulated", blockTimestamp_lte: $cutoff }) {
          blockTimestamp exchangeRate
        }
        ${META_FRAGMENT}
      }`,
      { vault: vault.toLowerCase(), cutoff: String(Math.floor(cutoffSec)) },
    );
    if (r.status !== 'ok') return r;
    const row = r.data.vaultActivities[0];
    const timestamp = Number(row?.blockTimestamp);
    const rate = row?.exchangeRate;
    if (!rate || !Number.isFinite(timestamp) || timestamp <= 0) return ok(null);
    return ok({ timestamp, rate });
  }

  /**
   * Batched read of the mapping-maintained `Vault` rows, keyed by `${chainId}-{vault}` ids.
   * Every row carries the window start prices resolved at that vault's latest accrual, so the
   * list path never touches the unbounded activity log.
   */
  async getVaultAprStates(
    chainId: number,
    vaults: readonly string[],
  ): Promise<DataResult<Map<string, VaultAprStateView>>> {
    if (vaults.length === 0) return ok(new Map());
    const ids = [...new Set(vaults.map((vault) => `${chainId}-${vault.toLowerCase()}`))].sort();
    const BATCH_SIZE = 1000;
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      batches.push(ids.slice(i, i + BATCH_SIZE));
    }
    const results = await Promise.all(
      batches.map((batchIds) =>
        this.querySilently<{
          vaults: Array<{
            id: string;
            deployedAt: string;
            lastRate: string;
            lastRateAt: string;
            startRate7d: string;
            startRate14d: string;
            startRate30d: string;
          }>;
        }>(
          chainId,
          `query VaultAprStates($ids: [ID!]) {
            vaults(first: 1000, where: { id_in: $ids }) {
              id deployedAt lastRate lastRateAt startRate7d startRate14d startRate30d
            }
            ${META_FRAGMENT}
          }`,
          { ids: batchIds },
        ),
      ),
    );
    const out = new Map<string, VaultAprStateView>();
    for (const r of results) {
      if (r.status !== 'ok') return r;
      for (const row of r.data.vaults) {
        const deployedAtSec = Number(row.deployedAt);
        const lastRateAtSec = Number(row.lastRateAt);
        if (!Number.isFinite(deployedAtSec) || deployedAtSec <= 0) continue;
        if (!Number.isFinite(lastRateAtSec) || lastRateAtSec < deployedAtSec) continue;
        out.set(row.id, {
          deployedAtSec,
          lastRate: row.lastRate,
          lastRateAtSec,
          startRate7d: row.startRate7d,
          startRate14d: row.startRate14d,
          startRate30d: row.startRate30d,
        });
      }
    }
    return ok(out);
  }

  async getIndexedBlock(chainId: number): Promise<number | null> {
    const resolved = this.configFor(chainId);
    if (resolved.status !== 'ok' || !resolved.config.subgraphEndpoint) return null;
    try {
      // The port hoists the query's `_meta` block into the top-level response meta. The
      // document MUST be wrapped in `query`: a bare selection set is not a valid document —
      // the gateway rejects it at column 1 (quoting garbage for the token), so the freshness
      // gate never sees an index head and every post-write refresh burns its full deadline.
      const response = await this.port.query<unknown>(
        resolved.config.subgraphEndpoint,
        'query { _meta { block { number } } }',
      );
      const block = Number(response.meta?.block?.number);
      return Number.isFinite(block) ? block : null;
    } catch (e) {
      // §13: the freshness gate treats null as unknown — the failure itself must not vanish
      const detail = e instanceof Error ? e.message : String(e);
      console.warn(
        `[graph] meta read failed class=${graphFailureClass(detail)} chain=${chainId} detail=${detail}`,
      );
      return null;
    }
  }

  invalidateVerse(verseId: bigint): void {
    const id = String(verseId);
    const matches = (key: string) => isVerseScopedKey(key, id);
    for (const key of this.cache.keys()) {
      // Key layout is endpoint|document|variables; only verse-scoped documents carry the id
      // in their variables — list/aggregate queries keep their TTL.
      if (!matches(key)) continue;
      // Deleting the Map key detaches any in-flight refresh: its settle writes the detached
      // entry and cannot resurrect the key, so the next read is a cold blocking fetch.
      this.cache.delete(key);
    }
    // Seeds survive restarts, so the seed file holds verse-scoped keys this process's Map
    // never materialized (nothing read here since the last boot). Enumerate the disk
    // keyspace with the same predicate — one sweep covers both the in-memory hits above and
    // the restart leftovers (per-key `deleteSeed` would rewrite the whole file N times).
    if (this.persistNs) deleteSeedsMatching(this.persistNs, matches);
  }

  invalidateLists(chainId: number): void {
    const resolved = this.configFor(chainId);
    if (resolved.status !== 'ok' || !resolved.config.subgraphEndpoint) return;
    const prefix = `${resolved.config.subgraphEndpoint}|`;
    const matches = (key: string) =>
      key.startsWith(prefix) && LIST_DOC_PREFIXES.some((doc) => key.startsWith(prefix + doc));
    for (const key of this.cache.keys()) {
      if (matches(key)) this.cache.delete(key);
    }
    // Seeds survive restarts; the disk keyspace pass covers every matching key in one rewrite.
    if (this.persistNs) deleteSeedsMatching(this.persistNs, matches);
  }
}

let cachedRepo: GraphOnchainRepository | null = null;

export function getGraphRepository(): GraphOnchainRepository {
  // 'graph' namespace: settled values seed across restarts and coexisting same-machine processes
  return (cachedRepo ??= new GraphRepository(
    createHttpGraphPort(),
    undefined,
    undefined,
    undefined,
    'graph',
  ));
}

/** Test seam: build with injected port/config resolvers (no env dependence) */
export function buildGraphRepository(
  port: GraphPort,
  configFor?: ConfigResolver,
  ttlMs?: number,
  now?: () => number,
  persistNs?: string | null,
): GraphOnchainRepository {
  return new GraphRepository(port, configFor, ttlMs, now, persistNs ?? null);
}
