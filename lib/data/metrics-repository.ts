// Site read path for the million-verse ranking tables (spec §7). Verse-level scalars live in
// `verse_totals` (one row per verse, including the cross-chain sums); `verse_metrics` keeps only
// per-chain values, so every ranking statement joins the two and drives from the index of the
// sort column. Cross-asset sorts run three legs (one per raise asset) merged at query time by the
// *current* uAsset USD price; Graph only fills the card's display fields.
//
// Cursor discipline: every boundary value stays a string. verse ids are uint256 and numeric
// columns arrive from `pg` as strings — neither is ever parsed as a JS number on this path.
// A cursor whose fingerprint (chain/stage/mode/query/sort/order) does not match the request is
// treated as the first page instead of being rejected.
//
// Degradation ladder (spec §10): api/db → graph (search) → live (paginated: keyset for subgraph
// timestamp sorts; <1000 bounded derived sorts with fallback to createtime at the 1000-row cap)
// → none. The API client sends validated cursor boundaries to OutrunBackend (which owns the
// gate, SQL, probes and USD price conversion); Dapp owns cursor signing, cards and hydration.
// The breaker opens on the first database/API failure that is neither bad input (SQLSTATE 22xxx /
// INVALID_REQUEST) nor a statement timeout, waits 30 s, then lets exactly one probe through.
// API NOT_READY/unpriced-asset count as answered; TIMEOUT/BUSY streak three in a row to open the
// breaker. The direct-Postgres auto gate read (sync_state + heartbeat) is the exception: every
// page needs it before it can read anything.
// A cursor boundary carries this deployment's HMAC: a boundary nobody here issued is page one,
// so a forged far boundary never becomes a scan start point. The key is CURSOR_SECRET when set,
// else DATABASE_URL (see cursorSigningKey); every instance sharing the database shares the key.
// A cancelled statement still never trips the breaker by itself.
// A 10 s page cache (LRU 200, one load per key in flight, keyed by the decoded cursor
// position) and two outage stores (128 first pages, 32 cursor pages) sit in front of the
// ladder.
import 'server-only';

import type { Verse } from './domain';
import type { VerseCardView } from './graph/graph-repository';
import {
  createMetricsApiClient,
  hasMetricsApiIntent,
  loadMetricsApiConfig,
  MetricsApiClientError,
  METRICS_API_PRICE_DECIMALS,
  type MetricsApiClient,
  type MetricsApiClientConfig,
  type MetricsApiPriceTable,
} from './metrics-api-client';
import type { VerseStage } from './types';
import { SUBGRAPH_NATIVE_SORTS } from './verse-sort';
import {
  CURSOR_VERSION,
  cursorSigningKey,
  decodeCursor,
  encodeCursor,
  fallbackCursorSigningKey,
  verseListFingerprint,
  type FingerprintFields,
  type LiveCursorMeta,
  type VerseCursor,
  type VerseCursorSegment,
} from './cursor';

export type MetricsPool = {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: readonly Record<string, unknown>[] }>;
};

export type RankedVerseParams = {
  chainId: number;
  stage: string;
  /** Discovery mode filter (genesis stage only): all | fast | normal */
  mode?: string;
  query?: string;
  sort?: string;
  order?: 'asc' | 'desc';
  cursor?: string | null;
  limit?: number;
};

export type NormalizedRankedParams = {
  chainId: number;
  stage: string;
  mode: 'all' | 'fast' | 'normal';
  query: string;
  sort: SortKey;
  order: 'asc' | 'desc';
  cursor: string | null;
  limit: number;
};

export type RankedVerseSource = 'api' | 'db' | 'graph' | 'live' | 'none';

export type RankedVerseResult = {
  rows: Verse[];
  nextCursor: string | null;
  source: RankedVerseSource;
  /** Present when a live derived sort hit the 1000-row subgraph cap and fell back to `createtime`. */
  effectiveSort?: SortKey;
  /** True when live fallback hit the 1000-row cap so UI disables derived sort options. */
  derivedSortsDisabled?: boolean;
};

export type LivePageCursor =
  | { kind: 'keyset'; value: string; verseId: string; numericTieBreak?: boolean }
  | { kind: 'offset'; offset: number; anchorIds: readonly string[] };

export type LivePageResult = {
  rows: Verse[];
  hasMore: boolean;
  nextOffset?: number;
  derivedFallbackToDefault?: boolean;
  derivedSortsDisabled?: boolean;
};

/** Home-page totals from the derived index (spec §3.4). Only the economy count is exposed:
 *  participants are never derived here. `local_holders` is a per-verse distinct-marker count on
 *  one chain, so summing it across verses counts one address once per verse — that is an upper
 *  bound on unique users, NOT chain-wide address dedupe. The home participants KPI comes from
 *  the Graph `ProtocolStats` row instead (see graph-repository.getHomeMetrics). */
export type MetricTotals = {
  /** COUNT(DISTINCT verse_id) over rows whose stage is locked/unlocked (spec §3.4). */
  deployedVerseCount: number;
};

export type MetricsRepositoryDeps = {
  pool?: MetricsPool | null;
  /** Resolved mode ('auto' inside only selects API when apiClient is supplied). */
  sourceMode?: 'auto' | 'api' | 'db' | 'live';
  apiClient?: MetricsApiClient | null;
  /** Chains whose backfill must be complete before auto mode reads the rank table */
  expectedChainIds?: readonly number[];
  priceOf?: (symbol: string) => Promise<number | null>;
  loadCards?: (chainId: number, verseIds: readonly string[]) => Promise<Map<string, Verse>>;
  livePage?: (
    params: NormalizedRankedParams,
    cursor: LivePageCursor | null,
  ) => Promise<Verse[] | LivePageResult>;
  searchPage?: (params: NormalizedRankedParams) => Promise<Verse[]>;
  now?: () => number;
  /** HMAC key that makes a cursor unforgeable. Omitted → resolved from the environment
   *  (`CURSOR_SECRET` then `DATABASE_URL`); explicit null keeps unsigned cursors (tests). */
  cursorKey?: string | null;
  pageCacheTtlMs?: number;
  breakerCooldownMs?: number;
  gateTtlMs?: number;
  /** In-process cache for the home economy aggregate (default 60 s) */
  metricTotalsTtlMs?: number;
  /** Existence-probe cache for stage rows and sort keys (default 60 s) */
  probeTtlMs?: number;
  /** Worker-heartbeat hard-stale window (default 1 h; `METRICS_STALE_MS`) */
  staleMs?: number;
};

export type MetricsRepository = {
  getRankedVerseRows(params: RankedVerseParams): Promise<RankedVerseResult>;
  /** Aggregates that cannot be derived from a page: null means "use the Graph fallback"
   *  (live mode, no pool, breaker open, or a chain whose backfill is not done yet). */
  getMetricTotals(): Promise<MetricTotals | null>;
  /** Post-write: drop cached ranked pages so a recomputed row is visible immediately. The
   *  last-good pages survive — they are the outage fallback, not a freshness cache. */
  invalidatePages(): void;
};

// --- sort vocabulary ------------------------------------------------------------------------

type SortKind = 'numeric' | 'timestamp';

/** Which table owns the sort column. Verse-level scalars (all-chain sums) are on `verse_totals`;
 *  timestamps and per-chain progress stay on `verse_metrics`. */
type SortTable = 'metrics' | 'totals';

type SortDefinition = {
  column: string;
  kind: SortKind;
  /** uAsset-denominated: needs the three-leg merge multiplied by the current asset USD price */
  crossAsset: boolean;
  table: SortTable;
  /** Only progress_sort legally stores negative numerics. */
  allowNegative: boolean;
  /** Maximum fractional digits the column stores. */
  maxScale: number;
};

const SORT_DEFINITIONS = {
  createtime: {
    column: 'created_at',
    kind: 'timestamp',
    crossAsset: false,
    table: 'metrics',
    allowNegative: false,
    maxScale: 0,
  },
  endtime: {
    column: 'ends_at',
    kind: 'timestamp',
    crossAsset: false,
    table: 'metrics',
    allowNegative: false,
    maxScale: 0,
  },
  unlocktime: {
    column: 'unlocks_at',
    kind: 'timestamp',
    crossAsset: false,
    table: 'metrics',
    allowNegative: false,
    maxScale: 0,
  },
  participants: {
    column: 'omni_holders',
    kind: 'numeric',
    crossAsset: false,
    table: 'totals',
    allowNegative: false,
    maxScale: 0,
  },
  progress: {
    column: 'progress_sort',
    kind: 'numeric',
    crossAsset: false,
    table: 'metrics',
    allowNegative: true,
    maxScale: 6,
  },
  stakingapr: {
    column: 'staking_apr',
    kind: 'numeric',
    crossAsset: false,
    table: 'totals',
    allowNegative: false,
    maxScale: 6,
  },
  treasury: {
    column: 'treasury_usd',
    kind: 'numeric',
    crossAsset: false,
    table: 'totals',
    allowNegative: false,
    maxScale: 6,
  },
  size: {
    column: 'size_uasset',
    kind: 'numeric',
    crossAsset: true,
    table: 'totals',
    allowNegative: false,
    maxScale: 0,
  },
  marketcap: {
    column: 'market_cap_uasset',
    kind: 'numeric',
    crossAsset: true,
    table: 'totals',
    allowNegative: false,
    maxScale: 0,
  },
  volume: {
    column: 'volume_uasset_24h',
    kind: 'numeric',
    crossAsset: true,
    table: 'totals',
    allowNegative: false,
    maxScale: 0,
  },
} satisfies Record<string, SortDefinition>;

type SortKey = keyof typeof SORT_DEFINITIONS;

/** Unknown keys share the spec's default order (registration time; spec §6 created_at). */
const DEFAULT_SORT: SortKey = 'createtime';

const CROSS_ASSETS = ['UUSD', 'UETH', 'UBNB'] as const;
const SINGLE_SEGMENT = '*';
const LIVE_DERIVED_CAP = 1000;

const E18_DECIMALS = 18;
const USD_DECIMALS = 6;
const APR_RATIO_TO_PERCENT = 100;
/** Extra ids read past the page so missing Graph cards can be backfilled (spec §7) */
const CARD_OVERFETCH = 8;
const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 100;
const DEFAULT_PAGE_CACHE_TTL_MS = 10_000;
const DEFAULT_BREAKER_COOLDOWN_MS = 30_000;
const DEFAULT_GATE_TTL_MS = 30_000;
const DEFAULT_METRIC_TOTALS_TTL_MS = 60_000;
const DEFAULT_PROBE_TTL_MS = 60_000;
/** Statement timeouts in a row, with no statement completing in between, that mean overload. */
const TIMEOUT_STREAK_LIMIT = 3;
/** SQLSTATE of a statement the server cancelled (`statement_timeout`, or a cancel request). */
const QUERY_CANCELED_SQLSTATE = '57014';
const PAGE_CACHE_LIMIT = 200;
const LAST_GOOD_LIMIT = 128;
/** Cursor pages get their own outage store: a page-two URL is one more key per position, and
 *  sharing the store would let a flood of them evict the first page — the only page every
 *  entry into the list needs. */
const LAST_GOOD_CURSOR_LIMIT = 32;

type SortDirection = 'asc' | 'desc';

function parseOrder(value: string | undefined): SortDirection {
  return value === 'asc' ? 'asc' : 'desc';
}

function parseMode(value: string | undefined): 'all' | 'fast' | 'normal' {
  return value === 'fast' || value === 'normal' ? value : 'all';
}

function parseLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(value)));
}

function normalizeParams(params: RankedVerseParams): NormalizedRankedParams {
  return {
    chainId: params.chainId,
    stage: params.stage,
    mode: parseMode(params.mode),
    query: (params.query ?? '').slice(0, 80),
    sort:
      params.sort != null && Object.hasOwn(SORT_DEFINITIONS, params.sort)
        ? (params.sort as SortKey)
        : DEFAULT_SORT,
    order: parseOrder(params.order),
    cursor: params.cursor ?? null,
    limit: parseLimit(params.limit),
  };
}

function fingerprintFields(params: NormalizedRankedParams): FingerprintFields {
  return {
    chainId: params.chainId,
    stage: params.stage,
    mode: params.mode,
    query: params.query,
    sort: params.sort,
    order: params.order,
  };
}

function expectedSegmentKeys(definition: SortDefinition): string[] {
  return definition.crossAsset ? [...CROSS_ASSETS] : [SINGLE_SEGMENT];
}

const NUMERIC_BOUNDARY = /^(-?)(\d{1,78})(?:\.(\d{1,18}))?$/;
const TIMESTAMP_BOUNDARY = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$/;
const UINT256_LIMIT = 1n << 256n;
const MAX_NUMERIC_LENGTH = 80;

function daysInMonthForBoundary(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function validTimestampBoundary(value: string): boolean {
  const match = TIMESTAMP_BOUNDARY.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (year < 1 || year > 9999) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonthForBoundary(year, month)) return false;
  return hour <= 23 && minute <= 59 && second <= 59;
}

function isValidVerseIdBoundary(value: string): boolean {
  return /^\d{1,78}$/.test(value) && BigInt(value) < UINT256_LIMIT;
}

/** A boundary value must be exactly the shape the column can store; a crafted cursor must not
 *  reach SQL and turn a data exception into a circuit-breaker trip. */
function validBoundaryValue(value: string, definition: SortDefinition): boolean {
  if (definition.kind === 'timestamp') return validTimestampBoundary(value);
  if (value.length === 0 || value.length > MAX_NUMERIC_LENGTH) return false;
  const match = NUMERIC_BOUNDARY.exec(value);
  if (match === null) return false;
  if (match[1] === '-' && !definition.allowNegative) return false;
  return (match[3] ?? '').length <= definition.maxScale;
}

/** A cursor is usable only when its fingerprint, segment shape and boundary value shapes match
 *  this request, and — when the deployment holds a key — when it carries this deployment's
 *  signature. Anything else is treated as the first page (spec §7). */
function isDbCursor(cursor: VerseCursor, definition: SortDefinition): boolean {
  const keys = expectedSegmentKeys(definition);
  if (!keys.every((key) => Object.hasOwn(cursor.seg, key))) return false;
  if (
    !keys.every((key) => {
      const segment = cursor.seg[key];
      return (
        segment == null ||
        (validBoundaryValue(segment.v, definition) && isValidVerseIdBoundary(segment.id))
      );
    })
  ) {
    return false;
  }
  return !keys.every((key) => cursor.seg[key] == null);
}

function isLiveOffsetCursor(cursor: VerseCursor): boolean {
  return cursor.live != null && 'o' in cursor.live;
}

function isLiveCursor(cursor: VerseCursor): boolean {
  return cursor.live != null;
}

function isLiveNativeCap(cursor: VerseCursor | null): boolean {
  return cursor?.live != null && 'engine' in cursor.live && cursor.live.cap === true;
}

function usableCursor(
  params: NormalizedRankedParams,
  definition: SortDefinition,
  cursorKey: string | null,
): VerseCursor | null {
  const decoded = decodeCursor(params.cursor, cursorKey);
  if (!decoded) return null;
  if (decoded.fp !== verseListFingerprint(fingerprintFields(params))) return null;
  if (isLiveOffsetCursor(decoded)) {
    return !SUBGRAPH_NATIVE_SORTS.has(params.sort) ? decoded : null;
  }
  if (isDbCursor(decoded, definition)) {
    if (decoded.live && 'engine' in decoded.live && !SUBGRAPH_NATIVE_SORTS.has(params.sort)) {
      return null;
    }
    return decoded;
  }
  return null;
}

// --- value parsing (display boundary only) --------------------------------------------------

function asText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function asInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function asIntegerArray(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const parsed = value.map(asInteger);
  return parsed.every((entry): entry is number => entry != null) ? parsed : null;
}

function asIso(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  return null;
}

/**
 * Display-only conversion of a database base-unit integer to a human number by moving the
 * decimal point in string space. The backend stores E18-denominated money columns as
 * `numeric(78,0)` base units, so `decimals` is the token's scale — not a fraction to append.
 * Ordering, keyset boundaries and the cursor never come through here.
 */
function displayDecimal(value: string | null, decimals: number): number | null {
  if (value == null) return null;
  let text = value.trim();
  const negative = text.startsWith('-');
  if (negative || text.startsWith('+')) text = text.slice(1);
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const [whole] = text.split('.');
  const sign = negative ? '-' : '';
  if (decimals === 0) {
    const parsed = Number(`${sign}${whole}`);
    return Number.isFinite(parsed) ? parsed : null;
  }
  // Left-pad so the point always lands inside the padded digits ("1" with 18 decimals is
  // 1e-18, not 1e18); a fractional part is truncated at the column's own scale.
  const padded = whole.padStart(decimals + 1, '0');
  const cut = padded.length - decimals;
  const human = `${sign}${padded.slice(0, cut)}.${padded.slice(cut)}`;
  const parsed = Number(human);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Display-only conversion for a column that already carries a fractional part at
 *  `decimals` scale (`numeric(18,6)` percentages, `numeric(20,6)` ratios, `numeric(38,6)`
 *  USD). Appends zeros to reach the declared scale; no decimal-point shift. */
function displayScaledDecimal(value: string | null, decimals: number): number | null {
  if (value == null) return null;
  let text = value.trim();
  const negative = text.startsWith('-');
  if (negative || text.startsWith('+')) text = text.slice(1);
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const scaledFraction = (fraction + '0'.repeat(decimals)).slice(0, decimals);
  const human = `${negative ? '-' : ''}${whole}${decimals > 0 ? `.${scaledFraction}` : ''}`;
  const parsed = Number(human);
  return Number.isFinite(parsed) ? parsed : null;
}

function rowId(row: Record<string, unknown>): string {
  return asText(row.verse_id) ?? '';
}

// --- card hydration -------------------------------------------------------------------------

function blankVerse(id: string, chainId: number, stage: VerseStage): Verse {
  return {
    id,
    sourceRef: `postgres:${chainId}`,
    name: '',
    symbol: '',
    stage,
    governanceChain: chainId,
    governanceChainName: '',
    chainId,
    chainName: '',
    omniRaised: null,
    omniParticipantCount: null,
    omnichainIds: null,
    deployedChainIds: null,
    createdAt: null,
    participantCount: 0,
    description: null,
    socials: [],
    marketCapUsd: null,
    // The rank table does not store the threshold; a blank row has no derivable one yet.
    minSuccessThreshold: null,
    normalRaised: 0,
    leverageInterest: 0,
    preorderRaised: 0,
    participationSize: null,
    participationSizeUsd: null,
    raiseAsset: null,
    normalProgress: null,
    leverageProgress: null,
    preorderProgress: null,
    endsAt: null,
    preorderCapacityRatio: null,
    leverageInterestRate: null,
    leverageDebtCap: null,
    leverageInterestRateWad: null,
    preorderCapRatioBps: null,
    preorderRemainingBase: null,
    fastGenesis: false,
    unlockTimeAt: null,
    volume24h: null,
    stakingApr: null,
    treasuryFundUsd: null,
    unlockedAt: null,
    currentPrice: null,
    change24h: null,
    memecoinAddress: null,
    markets: [],
  };
}

const STAGES: readonly VerseStage[] = ['genesis', 'locked', 'unlocked', 'refund'];

function stageOf(row: Record<string, unknown>, fallback: VerseStage): VerseStage {
  const value = asText(row.stage);
  return value != null && (STAGES as readonly string[]).includes(value)
    ? (value as VerseStage)
    : fallback;
}

/**
 * Overlay the rank table's metric slots on the Graph-provided card. The Graph card supplies
 * identity/display fields; every column the backend maintains wins when it has a value, and a
 * database null stays null (an uncomputable slot must not fall back to a stale Graph number).
 */
function hydrateRow(
  row: Record<string, unknown>,
  card: Verse | undefined,
  usdPrice: number | null,
): Verse {
  const id = rowId(row);
  const chainId = asInteger(row.chain_id) ?? card?.chainId ?? 0;
  const stage = stageOf(row, card?.stage ?? 'genesis');
  const base = card ?? blankVerse(id, chainId, stage);
  const marketCapBase = displayDecimal(asText(row.market_cap_uasset), E18_DECIMALS);
  const volumeBase = displayDecimal(asText(row.volume_uasset_24h), E18_DECIMALS);
  const aprRatio = displayScaledDecimal(asText(row.staking_apr), USD_DECIMALS);
  const sizeBase = displayDecimal(asText(row.size_uasset), E18_DECIMALS);
  const normal = displayDecimal(asText(row.genesis_raised), E18_DECIMALS) ?? 0;
  const leverage = displayDecimal(asText(row.leverage_interest), E18_DECIMALS) ?? 0;
  const preorder = displayDecimal(asText(row.preorder_raised), E18_DECIMALS) ?? 0;
  // progress_sort is max(normal, leverage) / threshold × 100 (six decimals). The threshold is a
  // card slot the rank table does not store, so recover it for display only; ordering and the
  // cursor never use this value.
  const progressPercent = displayScaledDecimal(asText(row.progress_sort), USD_DECIMALS);
  const peak = Math.max(normal, leverage);
  const threshold =
    progressPercent != null && progressPercent > 0 && peak > 0
      ? peak / (progressPercent / 100)
      : null;
  return {
    ...base,
    id,
    sourceRef: `postgres:${chainId}`,
    stage,
    chainId,
    raiseAsset: asText(row.raise_asset) ?? base.raiseAsset,
    fastGenesis: asBoolean(row.flash_genesis) ?? base.fastGenesis,
    deployedChainIds: asIntegerArray(row.landed_chain_ids) ?? base.deployedChainIds,
    createdAt: asIso(row.created_at),
    endsAt: asIso(row.ends_at),
    unlockTimeAt: asIso(row.unlocks_at),
    // omni slots are readable-chain partial sums: the structure lane writes them every round,
    // summing the chains that answered — a landed chain never blanks the slot. A null only
    // survives on a row that backfill/price/reconcile created before the lane reached it, so
    // the unconditional verse-level fallback (size_uasset / stored local_holders rows) still
    // has to carry those rows.
    omniRaised: displayDecimal(asText(row.omni_raised), E18_DECIMALS) ?? sizeBase,
    omniParticipantCount: asInteger(row.omni_holders) ?? asInteger(row.partial_holders),
    participantCount: asInteger(row.local_holders) ?? base.participantCount,
    normalRaised: normal,
    leverageInterest: leverage,
    preorderRaised: preorder,
    participationSize: sizeBase,
    participationSizeUsd: sizeBase != null && usdPrice != null ? sizeBase * usdPrice : null,
    minSuccessThreshold: threshold,
    // No derivable threshold -> the ratio is unknown, not 0% (the slot renders unavailable).
    normalProgress: threshold != null ? (normal / threshold) * 100 : null,
    leverageProgress: threshold != null ? (leverage / threshold) * 100 : null,
    // Same threshold formula as the live list path (withListProgress): preorder over the
    // verse's minimum success threshold. Without a derivable threshold the slot stays null —
    // a seeded 0 would be a fabricated "0% preorder capacity".
    preorderProgress: threshold != null ? (preorder / threshold) * 100 : null,
    marketCapUsd: marketCapBase != null && usdPrice != null ? marketCapBase * usdPrice : null,
    volume24h: volumeBase != null && usdPrice != null ? volumeBase * usdPrice : null,
    stakingApr: aprRatio != null ? aprRatio * APR_RATIO_TO_PERCENT : null,
    treasuryFundUsd: displayScaledDecimal(asText(row.treasury_usd), USD_DECIMALS),
  };
}

// --- SQL ------------------------------------------------------------------------------------

type BuiltQuery = { text: string; values: readonly unknown[] };

type QueryBuilder = {
  /** appends a positional parameter and returns its `$n::cast` placeholder */
  param: (value: unknown, cast: string) => string;
  values: unknown[];
};

function createBuilder(): QueryBuilder {
  const values: unknown[] = [];
  return {
    values,
    param(value, cast) {
      values.push(value);
      return `$${values.length}::${cast}`;
    },
  };
}

/** `verse_totals` columns the card needs (verse-level slots; all-chain sums). */
const TOTALS_CARD_COLUMNS = [
  'verse_id',
  'raise_asset',
  'flash_genesis',
  'landed_chain_ids',
  'market_cap_uasset',
  'size_uasset',
  'omni_raised',
  'omni_holders',
  'volume_uasset_24h',
  'staking_apr',
  'treasury_usd',
] as const;

/** Same list without the id, for statements already taking `verse_id` from `verse_metrics`. */
const TOTALS_JOIN_COLUMNS = TOTALS_CARD_COLUMNS.filter((column) => column !== 'verse_id');

/** Per-chain columns the card needs (the metrics row of the viewed chain). */
const METRICS_CARD_COLUMNS = [
  'chain_id',
  'stage',
  'created_at',
  'ends_at',
  'unlocks_at',
  'genesis_raised',
  'leverage_interest',
  'preorder_raised',
  'local_holders',
  'progress_sort',
] as const;

function selectColumns(alias: string, columns: readonly string[]): string {
  return columns.map((column) => `${alias}.${column}`).join(', ');
}

/** Participant fallback: the verse-level sum of stored local_holders, for rows the structure
 *  lane has not written yet (omni_holders is a readable-chain sum written every round — a
 *  landed chain never blanks it). The CASE makes the subquery lazy: the normal path
 *  (omni_holders present) never runs it, whatever plan shape the sorter takes. */
const PARTIAL_HOLDERS_COLUMN =
  '(CASE WHEN t.omni_holders IS NOT NULL THEN NULL ELSE' +
  ' (SELECT sum(mm.local_holders) FROM verse_metrics mm WHERE mm.verse_id = m.verse_id) END)' +
  ' AS partial_holders';

/**
 * Card columns ordered by the table that drives the scan: the driving table's columns first
 * (including `verse_id`), the joined table's columns after it. No column name repeats, so the
 * merged row keeps one value per slot and a totals value can never be overwritten by a stale
 * per-chain copy.
 */
function cardColumns(driver: SortTable): string {
  const holders = `, ${PARTIAL_HOLDERS_COLUMN}`;
  return driver === 'totals'
    ? `${selectColumns('t', TOTALS_CARD_COLUMNS)}, ${selectColumns('m', METRICS_CARD_COLUMNS)}${holders}`
    : `m.verse_id, ${selectColumns('m', METRICS_CARD_COLUMNS)}, ${selectColumns('t', TOTALS_JOIN_COLUMNS)}${holders}`;
}

/** The join, written so the sort owner is the leading (driving) relation. */
function rankingFrom(driver: SortTable): string {
  return driver === 'totals'
    ? 'verse_totals t JOIN verse_metrics m ON m.verse_id = t.verse_id'
    : 'verse_metrics m JOIN verse_totals t ON t.verse_id = m.verse_id';
}

function sortAlias(table: SortTable): 'm' | 't' {
  return table === 'totals' ? 't' : 'm';
}

function sortTextExpression(alias: string, column: string, kind: SortKind): string {
  return kind === 'timestamp'
    ? `to_char(${alias}.${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
    : `${alias}.${column}::text`;
}

function modeClause(params: NormalizedRankedParams, builder: QueryBuilder): string {
  if (params.stage !== 'genesis' || params.mode === 'all') return '';
  const value = builder.param(params.mode === 'fast', 'boolean');
  // Genesis mode is a verse-level flag (identical on every chain), so it lives on totals.
  return ` AND t.flash_genesis = ${value}`;
}

function boundaryClause(
  definition: SortDefinition,
  segment: VerseCursorSegment | null,
  direction: SortDirection,
  builder: QueryBuilder,
): string {
  if (!segment) return '';
  const cast = definition.kind === 'timestamp' ? 'timestamptz' : 'numeric';
  const value = builder.param(segment.v, cast);
  const operator = direction === 'asc' ? '>' : '<';
  const alias = sortAlias(definition.table);
  const id = builder.param(segment.id, 'numeric');
  return ` AND (${alias}.${definition.column}, ${alias}.verse_id) ${operator} (${value}, ${id})`;
}

function buildCrossAssetQuery(
  params: NormalizedRankedParams,
  definition: SortDefinition,
  cursor: VerseCursor | null,
  prices: ReadonlyMap<string, number | null>,
  rankedAssets: ReadonlySet<string>,
): BuiltQuery {
  const builder = createBuilder();
  const chainId = builder.param(params.chainId, 'int');
  const stage = builder.param(params.stage, 'text');
  const mode = modeClause(params, builder);
  const directionSql = params.order === 'asc' ? 'ASC' : 'DESC';
  const outputLimit = params.limit + CARD_OVERFETCH;
  const fetchLimit = outputLimit + 1;
  const legLimit = outputLimit * 2;
  const alias = sortAlias(definition.table);
  const legs: string[] = [];
  for (const asset of CROSS_ASSETS) {
    // An unpriced asset participates only when its existence probe found no rows at all;
    // otherwise load() has already degraded (there would be something to compare but no unit).
    if (!rankedAssets.has(asset)) continue;
    const usd = prices.get(asset);
    if (usd == null) throw new Error(`cross-asset sort requires a price for ${asset}`);
    const assetParam = builder.param(asset, 'text');
    const usdParam = builder.param(String(usd), 'numeric');
    const boundary = boundaryClause(definition, cursor?.seg[asset] ?? null, params.order, builder);
    legs.push(
      `(SELECT ${cardColumns(definition.table)},` +
        ` ${sortTextExpression(alias, definition.column, definition.kind)} AS sort_text,` +
        ` ${usdParam} AS usd FROM ${rankingFrom(definition.table)}` +
        ` WHERE m.chain_id = ${chainId} AND m.stage = ${stage} AND t.raise_asset = ${assetParam}` +
        ` AND ${alias}.${definition.column} IS NOT NULL${mode}${boundary}` +
        ` ORDER BY ${alias}.${definition.column} ${directionSql}, ${alias}.verse_id ${directionSql}` +
        ` LIMIT ${legLimit})`,
    );
  }
  const text =
    `SELECT u.*, (u.${definition.column} * u.usd) AS sort_value FROM (${legs.join(' UNION ALL ')}) u` +
    ` ORDER BY sort_value ${directionSql}, u.verse_id ${directionSql} LIMIT ${fetchLimit}`;
  return { text, values: builder.values };
}

function buildSingleKeyQuery(
  params: NormalizedRankedParams,
  definition: SortDefinition,
  cursor: VerseCursor | null,
): BuiltQuery {
  const builder = createBuilder();
  const fetchLimit = params.limit + CARD_OVERFETCH + 1;
  const chainId = builder.param(params.chainId, 'int');
  const stage = builder.param(params.stage, 'text');
  const mode = modeClause(params, builder);
  const boundary = boundaryClause(
    definition,
    cursor?.seg[SINGLE_SEGMENT] ?? null,
    params.order,
    builder,
  );
  const directionSql = params.order === 'asc' ? 'ASC' : 'DESC';
  const alias = sortAlias(definition.table);
  const text =
    `SELECT ${cardColumns(definition.table)},` +
    ` ${sortTextExpression(alias, definition.column, definition.kind)} AS sort_text` +
    ` FROM ${rankingFrom(definition.table)}` +
    ` WHERE m.chain_id = ${chainId} AND m.stage = ${stage}` +
    ` AND ${alias}.${definition.column} IS NOT NULL${mode}${boundary}` +
    ` ORDER BY ${alias}.${definition.column} ${directionSql}, ${alias}.verse_id ${directionSql}` +
    ` LIMIT ${fetchLimit}`;
  return { text, values: builder.values };
}

// --- LRU + breaker ---------------------------------------------------------------------------

class LruCache<T> {
  private readonly entries = new Map<string, { at: number; value: T }>();

  constructor(
    private readonly limit: number,
    private readonly ttlMs: number,
  ) {}

  get(key: string, now: number): T | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (now - entry.at >= this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    // refresh recency
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  /** Last-good lookup ignores the TTL: the point is to serve a stale page during an outage */
  getStale(key: string): T | null {
    return this.entries.get(key)?.value ?? null;
  }

  set(key: string, value: T, now: number): void {
    this.entries.delete(key);
    this.entries.set(key, { at: now, value });
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

type BreakerState = 'closed' | 'open' | 'half-open';

type Breaker = {
  state: BreakerState;
  openedAt: number;
  probing: boolean;
  changedAt: number;
  version: number;
};

const DEFAULT_STALE_MS = 60 * 60_000;

/** Transition logging (spec §10.2): one classified line per state change, never the raw
 *  database error text. `ageMs` is the time spent in the state being left. */
function logBreakerTransition(
  source: string,
  from: BreakerState,
  to: BreakerState,
  reason: string,
  ageMs: number,
): void {
  if (from === to) return;
  console.warn(
    `[metrics] breaker ${from}->${to} source=${source} reason=${reason} ageMs=${Math.max(0, Math.round(ageMs))}`,
  );
}

function readMetricsStaleMs(): number {
  const raw = process.env.METRICS_STALE_MS;
  const parsed = raw == null ? Number.NaN : Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_STALE_MS;
}

/** One boundary position has several accepted spellings (`5`, `05`, `5.0`). Reduced in string
 *  space on purpose: verse ids are uint256 and timestamps keep their microseconds — neither
 *  may become a Number. */
function boundaryIdentity(value: string, kind: SortKind): string {
  if (kind === 'timestamp') {
    return value.replace(/\.0+Z$/, 'Z').replace(/(\.\d*?)0+Z$/, '$1Z');
  }
  let sign = '';
  let body = value;
  if (body.startsWith('-')) {
    sign = '-';
    body = body.slice(1);
  } else if (body.startsWith('+')) {
    body = body.slice(1);
  }
  const [wholeRaw, fraction = ''] = body.split('.');
  const trimmedFraction = fraction.replace(/0+$/, '');
  const trimmedWhole = wholeRaw.replace(/^0+(?=\d)/, '');
  const magnitude = trimmedFraction ? `${trimmedWhole}.${trimmedFraction}` : trimmedWhole;
  if (magnitude === '0' || /^0(?:\.0*)?$/.test(magnitude)) return '0';
  return `${sign}${magnitude}`;
}

/** Cache identity of a usable cursor: its decoded position in a fixed segment order. The raw
 *  string is not an identity — base64url and JSON tolerate ignored characters, whitespace and
 *  key reordering, and one number has several spellings — so every request for the same
 *  position shares one cache entry. */
function cursorIdentity(cursor: VerseCursor, definition: SortDefinition): string {
  const livePart = cursor.live
    ? 'o' in cursor.live
      ? ['o', cursor.live.o, cursor.live.id.replace(/^0+(?=\d)/, '')]
      : cursor.live.cap
        ? ['live', true]
        : ['live']
    : null;
  return JSON.stringify([
    cursor.fp,
    ...expectedSegmentKeys(definition).map((key) => {
      const segment = cursor.seg[key];
      return segment
        ? [key, boundaryIdentity(segment.v, definition.kind), segment.id.replace(/^0+(?=\d)/, '')]
        : null;
    }),
    livePart,
  ]);
}

/** `cursorKey` is the `cursorIdentity` of the position the page is served for, or null when
 *  the request resolves to a first page (no cursor, unusable cursor, keyword search). */
function pageKey(
  sourceMode: string,
  params: NormalizedRankedParams,
  cursorKey: string | null,
): string {
  return JSON.stringify([
    sourceMode,
    params.chainId,
    params.stage,
    params.mode,
    params.query,
    params.sort,
    params.order,
    cursorKey ?? '',
    params.limit,
  ]);
}

const EMPTY_RESULT: RankedVerseResult = { rows: [], nextCursor: null, source: 'none' };

/** SQLSTATE class 22 = data exception (bad cast, out-of-range text). These are input errors,
 *  not connection failures, so they must not trip the circuit breaker. */
function isDataException(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('22');
}

/** A statement the server cancelled for its own cost. The database answered, so this is
 *  neither a connection failure nor bad input: it must not count against the breaker as either. */
function isStatementTimeout(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (error as { code?: unknown }).code === QUERY_CANCELED_SQLSTATE;
}

// --- repository ------------------------------------------------------------------------------

export function createMetricsRepository(deps: MetricsRepositoryDeps): MetricsRepository {
  const now = deps.now ?? Date.now;
  const sourceMode = deps.sourceMode ?? 'auto';
  const pageCache = new LruCache<RankedVerseResult>(
    PAGE_CACHE_LIMIT,
    deps.pageCacheTtlMs ?? DEFAULT_PAGE_CACHE_TTL_MS,
  );
  const lastGood = new LruCache<RankedVerseResult>(LAST_GOOD_LIMIT, Number.POSITIVE_INFINITY);
  const lastGoodCursor = new LruCache<RankedVerseResult>(
    LAST_GOOD_CURSOR_LIMIT,
    Number.POSITIVE_INFINITY,
  );
  const breakerCooldownMs = deps.breakerCooldownMs ?? DEFAULT_BREAKER_COOLDOWN_MS;
  const gateTtlMs = deps.gateTtlMs ?? DEFAULT_GATE_TTL_MS;
  const metricTotalsTtlMs = deps.metricTotalsTtlMs ?? DEFAULT_METRIC_TOTALS_TTL_MS;
  const probeTtlMs = deps.probeTtlMs ?? DEFAULT_PROBE_TTL_MS;
  const staleMs = deps.staleMs ?? readMetricsStaleMs();
  /** A boundary this deployment did not issue is page one, so a forged far boundary never
   *  becomes a scan start point. */
  const cursorKey =
    deps.cursorKey === undefined
      ? (cursorSigningKey() ?? fallbackCursorSigningKey())
      : deps.cursorKey;
  /** One load per page key: concurrent requests for a page share the load already in flight. */
  const inflight = new Map<string, Promise<RankedVerseResult>>();
  /** Bumped by every write invalidation. A load that started under an earlier value carries
   *  pre-write rows: its callers still get them, but it must not refill the caches. */
  let invalidations = 0;
  /** Statement timeouts in a row; any statement the database completes ends the run. */
  let timeoutStreak = 0;
  // Two breakers: one slow COUNT for the home KPI band must never degrade the ranked list,
  // and a failing ranked page must not block the home aggregate (item: shared-breaker defect).
  const rankedBreaker: Breaker = {
    state: 'closed',
    openedAt: 0,
    probing: false,
    changedAt: 0,
    version: 0,
  };
  const totalsBreaker: Breaker = {
    state: 'closed',
    openedAt: 0,
    probing: false,
    changedAt: 0,
    version: 0,
  };
  let gate: { at: number; value: boolean } | null = null;
  let gateInflight: Promise<boolean> | null = null;
  /** Last successful home aggregate. A gate transition (observed by backfillComplete) clears
   *  it, so a stale "ready" total can never survive a backfill reset. Expired entries are
   *  retried, never served. */
  let metricTotalsCache: { at: number; value: MetricTotals } | null = null;
  let totalsInflight: Promise<MetricTotals | null> | null = null;
  const probeCache = new Map<string, { at: number; present: boolean }>();
  const probeInflight = new Map<string, Promise<{ present: boolean; queried: boolean }>>();
  const stageProbeInflight = new Map<string, Promise<boolean>>();

  function canAttemptDb(breaker: Breaker, source: string): boolean {
    if (breaker.state === 'closed') return true;
    if (
      breaker.state === 'open' &&
      now() - breaker.openedAt >= breakerCooldownMs &&
      !breaker.probing
    ) {
      const ageMs = now() - breaker.changedAt;
      breaker.state = 'half-open';
      breaker.probing = true;
      breaker.changedAt = now();
      breaker.version += 1;
      logBreakerTransition(source, 'open', 'half-open', 'cooldown-elapsed', ageMs);
      return true;
    }
    return false;
  }

  function noteDbSuccess(breaker: Breaker, source: string, expectedVersion?: number): boolean {
    if (expectedVersion !== undefined && breaker.version !== expectedVersion) return false;
    const from = breaker.state;
    breaker.state = 'closed';
    breaker.probing = false;
    if (from !== 'closed') {
      const ageMs = now() - breaker.changedAt;
      breaker.changedAt = now();
      breaker.version += 1;
      logBreakerTransition(source, from, 'closed', 'probe-ok', ageMs);
    }
    return true;
  }

  /** `reason` is a classified label ('gate-read-failed' | 'probe-failed' | 'query-failed'
   *  'query-timeout' | 'aggregate-failed'), never the error text. */
  function noteDbFailure(
    breaker: Breaker,
    source: string,
    reason: string,
    expectedVersion?: number,
  ): boolean {
    if (expectedVersion !== undefined && breaker.version !== expectedVersion) return false;
    const from = breaker.state;
    breaker.state = 'open';
    breaker.openedAt = now();
    breaker.probing = false;
    breaker.version += 1;
    if (from !== 'open') {
      const ageMs = now() - breaker.changedAt;
      breaker.changedAt = now();
      logBreakerTransition(source, from, 'open', reason, ageMs);
    }
    return true;
  }

  /** A statement cancelled for its own cost. It is weak evidence: it releases a half-open probe
   *  (the database answered, and the probe must not stay stuck) but never closes a breaker that
   *  is open — by then the pool is typically saturated, and another request just found it so.
   *  The breaker opens once nothing completes between timeouts: overload, not one slow page. */
  function noteStatementTimeout(breaker: Breaker, source: string, expectedVersion?: number): void {
    timeoutStreak += 1;
    if (timeoutStreak >= TIMEOUT_STREAK_LIMIT) {
      noteDbFailure(breaker, source, 'query-timeout', expectedVersion);
      return;
    }
    if (
      breaker.state === 'half-open' &&
      (expectedVersion === undefined || breaker.version === expectedVersion)
    ) {
      noteDbSuccess(breaker, source, expectedVersion);
    }
  }

  /** Release a half-open probe without closing the breaker (e.g. BUSY responses). Reopens the
   *  breaker so a later request after the cooldown can probe again. */
  function releaseHalfOpenProbe(breaker: Breaker, source: string, expectedVersion?: number): void {
    if (
      breaker.state !== 'half-open' ||
      !breaker.probing ||
      (expectedVersion !== undefined && breaker.version !== expectedVersion)
    ) {
      return;
    }
    const ageMs = now() - breaker.changedAt;
    breaker.state = 'open';
    breaker.probing = false;
    breaker.openedAt = now();
    breaker.changedAt = now();
    breaker.version += 1;
    logBreakerTransition(source, 'half-open', 'open', 'probe-busy', ageMs);
  }

  /** Classify one ranked-page statement failure onto the ranked breaker (timeout / data
   *  exception / other); `reason` stays the caller's classified label. */
  function notePageError(
    error: unknown,
    reason: 'query-failed' | 'probe-failed',
    expectedVersion?: number,
  ): void {
    if (isStatementTimeout(error)) {
      noteStatementTimeout(rankedBreaker, 'ranked-page', expectedVersion);
    } else if (isDataException(error)) {
      noteDbSuccess(rankedBreaker, 'ranked-page', expectedVersion);
    } else {
      noteDbFailure(rankedBreaker, 'ranked-page', reason, expectedVersion);
    }
  }

  /** One statement on the read pool. Whatever the database completes proves it is serving, so
   *  it ends a run of statement timeouts. */
  async function run(
    pool: MetricsPool,
    text: string,
    values: readonly unknown[] = [],
  ): Promise<{ rows: readonly Record<string, unknown>[] }> {
    const result = await pool.query(text, values);
    timeoutStreak = 0;
    return result;
  }

  async function expectedChains(): Promise<readonly number[]> {
    if (deps.expectedChainIds) return deps.expectedChainIds;
    const { activeChainIds } = await import('@/lib/web3/environment');
    return activeChainIds();
  }

  /** Worker liveness: a stopped heartbeat past the hard-stale window means the derived index is
   *  frozen, so the site degrades to live rather than serving hours-old DB values forever. */
  async function heartbeatFresh(pool: MetricsPool, current: number): Promise<boolean> {
    const result = await run(
      pool,
      "SELECT beat_at, note FROM service_heartbeat WHERE id = 'worker' ORDER BY beat_at DESC LIMIT 1",
    );
    const row = result.rows[0];
    const beatAt = asIso(row?.beat_at);
    if (beatAt == null) return false;
    // The worker note carries the lane-health verdict; a fresh beat alone only
    // proves the process is alive. A null note is an older worker (compatible:
    // the beat remains the only signal); a malformed note is not evidence.
    const note = row?.note;
    if (typeof note === 'string') {
      try {
        const parsed = JSON.parse(note) as { ok?: unknown };
        if (parsed.ok === false) return false;
      } catch {
        return false;
      }
    }
    const ageMs = current - Date.parse(beatAt);
    return Number.isFinite(ageMs) && ageMs <= staleMs;
  }

  /** auto-mode gate: every configured chain must have finished its backfill and the worker
   *  heartbeat must be inside the stale window. Breaker must be the caller's own. */
  async function backfillComplete(
    pool: MetricsPool,
    breaker: Breaker,
    source: string,
  ): Promise<boolean> {
    const current = now();
    // A cached gate answer is not database evidence, so it must not consume a half-open probe.
    if (breaker.state === 'closed' && gate && current - gate.at < gateTtlMs) return gate.value;
    if (breaker.state === 'closed' && gateInflight) return gateInflight;
    const dbVersion = breaker.version;
    const loading = (async (): Promise<boolean> => {
      try {
        const result = await run(pool, 'SELECT chain_id, backfill_done FROM sync_state');
        const done = new Map<number, boolean>();
        for (const row of result.rows) {
          const chainId = asInteger(row.chain_id);
          if (chainId != null) done.set(chainId, asBoolean(row.backfill_done) === true);
        }
        const chains = await expectedChains();
        const backfilled = chains.every((chainId) => done.get(chainId) === true);
        const value = backfilled ? await heartbeatFresh(pool, current) : false;
        // A gate transition invalidates the aggregate read under the previous state immediately.
        if (gate != null && gate.value !== value) metricTotalsCache = null;
        gate = { at: current, value };
        noteDbSuccess(breaker, source, dbVersion);
        return value;
      } catch {
        // No 57014 exemption here: a read that gates every page cannot answer, so each retry would
        // only add another statement timeout to the user's wait. Opening degrades at once.
        noteDbFailure(breaker, source, 'gate-read-failed', dbVersion);
        return false;
      }
    })();
    if (breaker.state === 'closed') {
      gateInflight = loading;
      try {
        return await loading;
      } finally {
        if (gateInflight === loading) gateInflight = null;
      }
    }
    return loading;
  }

  /** Pins a probe answer for `probeTtlMs` — unless a write invalidated the pages while the probe
   *  was running: that answer describes the pre-write table and must not be pinned. */
  function rememberProbe(key: string, present: boolean, epoch: number): void {
    if (epoch !== invalidations) return;
    probeCache.delete(key);
    probeCache.set(key, { at: now(), present });
    while (probeCache.size > 512) {
      const oldest = probeCache.keys().next().value;
      if (oldest === undefined) break;
      probeCache.delete(oldest);
    }
  }

  /** Does this (chain, stage, mode) hold a verse row whose `column` is non-null — for `asset`
   *  when one is given, for any asset otherwise — that can take part in this sort? `LIMIT 1`.
   *  The mode filter matches the ranking legs: rows that only exist in another genesis mode do
   *  not compete in this page. Cached per mode + asset + sort column so paging does not
   *  re-probe a structural gap (e.g. no BNB feed).
   *
   *  Two statement shapes, by stage. Genesis holds most of the rows, so the probe stays on the
   *  `(raise_asset, <col>)` prefix of the totals sort index and lets the join answer the
   *  per-chain filter: cheap while the asset has a row anywhere. Every other stage drives from
   *  the metrics side instead — when no row of the partition carries the key, the ranking
   *  statement has no bound, and a totals-driven probe would inherit exactly that scan.
   *  `CROSS JOIN LATERAL` pins the metrics side: a plain `EXISTS` leaves the join order to the
   *  planner, which walks the whole totals index when nothing matches. */
  async function sortKeyHasRows(
    pool: MetricsPool,
    params: NormalizedRankedParams,
    column: string,
    asset: string | null = null,
  ): Promise<{ present: boolean; queried: boolean }> {
    const key = `${params.chainId}|${params.stage}|${params.mode}|${asset ?? SINGLE_SEGMENT}|${column}`;
    const cached = probeCache.get(key);
    // A cached answer is not database evidence, so it must never consume a half-open probe:
    // only a closed breaker may use the cache.
    if (rankedBreaker.state === 'closed' && cached && now() - cached.at < probeTtlMs) {
      probeCache.delete(key);
      probeCache.set(key, cached);
      return { present: cached.present, queried: false };
    }
    const inflight = rankedBreaker.state === 'closed' ? probeInflight.get(key) : undefined;
    if (inflight) return inflight;
    const runProbe = (async (): Promise<{ present: boolean; queried: boolean }> => {
      const builder = createBuilder();
      const chainId = builder.param(params.chainId, 'int');
      const stage = builder.param(params.stage, 'text');
      const assetParam = asset == null ? null : builder.param(asset, 'text');
      const mode = modeClause(params, builder);
      const scope = assetParam == null ? '' : ` AND t.raise_asset = ${assetParam}`;
      // `AS ranked` keeps this statement distinct from the stage-rows probe below, which opens
      // with `SELECT 1 FROM verse_metrics m`.
      const text =
        assetParam != null && params.stage === 'genesis'
          ? `SELECT 1 FROM verse_totals t
             JOIN verse_metrics m ON m.verse_id = t.verse_id
             WHERE m.chain_id = ${chainId} AND m.stage = ${stage} AND t.raise_asset = ${assetParam}
               AND t.${column} IS NOT NULL${mode}
             LIMIT 1`
          : `SELECT 1 AS ranked FROM verse_metrics m
             CROSS JOIN LATERAL (
               SELECT 1 FROM verse_totals t
               WHERE t.verse_id = m.verse_id${scope}
                 AND t.${column} IS NOT NULL${mode}
               LIMIT 1
             ) keyed
             WHERE m.chain_id = ${chainId} AND m.stage = ${stage}
             LIMIT 1`;
      const epoch = invalidations;
      const result = await run(pool, text, builder.values);
      const present = result.rows.length > 0;
      rememberProbe(key, present, epoch);
      return { present, queried: true };
    })();
    if (rankedBreaker.state === 'closed') {
      probeInflight.set(key, runProbe);
      try {
        return await runProbe;
      } finally {
        if (probeInflight.get(key) === runProbe) probeInflight.delete(key);
      }
    }
    return runProbe;
  }

  /** Does this (chain, stage, mode) hold any verse row at all, ignoring sort-key nulls (spec
   *  §15②)? Only then is an empty ranked page a derived-key data gap instead of a real empty
   *  list. Shares the asset probes' cache + TTL so paging does not re-probe a structural gap. */
  async function stageHasRows(pool: MetricsPool, params: NormalizedRankedParams): Promise<boolean> {
    const key = `${params.chainId}|${params.stage}|${params.mode}|rows`;
    const cached = probeCache.get(key);
    if (rankedBreaker.state === 'closed' && cached && now() - cached.at < probeTtlMs) {
      return cached.present;
    }
    const inflight = rankedBreaker.state === 'closed' ? stageProbeInflight.get(key) : undefined;
    if (inflight) return inflight;
    const builder = createBuilder();
    const chainId = builder.param(params.chainId, 'int');
    const stage = builder.param(params.stage, 'text');
    const mode = modeClause(params, builder);
    const epoch = invalidations;
    const probe = (async (): Promise<boolean> => {
      const result = await run(
        pool,
        `SELECT 1 FROM verse_metrics m
         JOIN verse_totals t ON t.verse_id = m.verse_id
         WHERE m.chain_id = ${chainId} AND m.stage = ${stage}${mode}
         LIMIT 1`,
        builder.values,
      );
      const present = result.rows.length > 0;
      rememberProbe(key, present, epoch);
      return present;
    })();
    if (rankedBreaker.state === 'closed') {
      stageProbeInflight.set(key, probe);
      try {
        return await probe;
      } finally {
        if (stageProbeInflight.get(key) === probe) stageProbeInflight.delete(key);
      }
    }
    return probe;
  }

  /** Spec §15②: a ranked sort that returns an empty page while the stage still has verses is a
   *  derived-key data gap, not "no matches" — silently serve the default (created_at) order for
   *  this page and log one classified line, so the gap never renders as an empty list. First
   *  page only, no cursor: a created_at cursor must never enter this sort's pagination chain.
   *  Best-effort by design: any probe or re-query failure keeps the original empty page — but a
   *  cancelled statement still counts toward the breaker's run of timeouts. */
  async function emptyPageFallback(
    pool: MetricsPool,
    params: NormalizedRankedParams,
  ): Promise<RankedVerseResult | null> {
    if (params.sort === DEFAULT_SORT) return null;
    const fallbackVersion = rankedBreaker.version;
    try {
      if (!(await stageHasRows(pool, params))) {
        noteDbSuccess(rankedBreaker, 'ranked-page', fallbackVersion);
        return null;
      }
      const fallback = await queryDb(
        pool,
        params,
        SORT_DEFINITIONS[DEFAULT_SORT]!,
        null,
        null,
        null,
      );
      noteDbSuccess(rankedBreaker, 'ranked-page', fallbackVersion);
      if (fallback.rows.length === 0) return null;
      console.warn('[metrics] ranked sort empty on a non-empty stage: serving default order', {
        chainId: params.chainId,
        stage: params.stage,
        sort: params.sort,
        order: params.order,
      });
      return { rows: fallback.rows, nextCursor: null, source: 'db' };
    } catch (error) {
      // The page itself still renders, but the failure is classified like any page statement:
      // a connection failure here is the same evidence it would be one line up the stack.
      notePageError(error, 'query-failed', fallbackVersion);
      return null;
    }
  }

  async function priceLookup(): Promise<Map<string, number | null>> {
    const lookup = deps.priceOf ?? defaultPriceOf;
    const prices = new Map<string, number | null>();
    await Promise.all(
      CROSS_ASSETS.map(async (asset) => {
        try {
          prices.set(asset, await lookup(asset));
        } catch {
          prices.set(asset, null);
        }
      }),
    );
    return prices;
  }

  async function loadCardsSafe(
    chainId: number,
    rows: readonly Record<string, unknown>[],
  ): Promise<Map<string, Verse>> {
    const loader = deps.loadCards ?? defaultLoadCards;
    try {
      return await loader(
        chainId,
        rows.map(rowId).filter((id) => id !== ''),
      );
    } catch {
      return new Map();
    }
  }

  /** First `limit` rows that have a card; when the Graph is entirely unavailable keep the DB
   *  rows (the list still renders its numbers and the identity slots stay empty). */
  function selectRows(
    rows: readonly Record<string, unknown>[],
    cards: ReadonlyMap<string, Verse>,
    limit: number,
  ): Record<string, unknown>[] {
    if (rows.length === 0) return [];
    if (cards.size === 0) return rows.slice(0, limit);
    return rows.filter((row) => cards.has(rowId(row))).slice(0, limit);
  }

  function boundaryOf(row: Record<string, unknown>): VerseCursorSegment | null {
    const id = rowId(row);
    const value = asText(row.sort_text);
    return id !== '' && value != null ? { v: value, id } : null;
  }

  /** Advance each asset's segment only up to the last row this page actually consumed. Rows
   *  beyond the output cut are re-read next page; skipped (card-less) rows are consumed. */
  function crossAssetCursor(
    params: NormalizedRankedParams,
    rows: readonly Record<string, unknown>[],
    selected: readonly Record<string, unknown>[],
    previous: VerseCursor | null,
    rankedAssets: ReadonlySet<string>,
  ): string | null {
    const outputLimit = params.limit + CARD_OVERFETCH;
    const fetchLimit = outputLimit + 1;
    const windowEnd = Math.min(rows.length, outputLimit);
    const lastSelected = selected.at(-1);
    const cutIndex = lastSelected ? rows.indexOf(lastSelected) : windowEnd - 1;
    // Truly exhausted only when every row in the selection window was consumed and the query
    // returned no lookahead row beyond the window (so the leg had nothing left).
    if (rows.length < fetchLimit && cutIndex >= windowEnd - 1) return null;
    if (cutIndex < 0) return null;
    const seg: Record<string, VerseCursorSegment | null> = {};
    for (const asset of CROSS_ASSETS) {
      // A null segment means this asset emitted no row this round: excluded (unpriced, provably
      // empty) assets keep one and their leg is not queried; an included asset with no boundary
      // yet is read from the top next page. Exhaustion is `nextCursor === null`, never a null
      // segment. A price blip must never rewrite an existing boundary.
      seg[asset] = rankedAssets.has(asset) ? (previous?.seg[asset] ?? null) : null;
    }
    for (let index = 0; index <= cutIndex; index += 1) {
      const row = rows[index]!;
      const asset = asText(row.raise_asset);
      if (asset == null || !(CROSS_ASSETS as readonly string[]).includes(asset)) continue;
      const boundary = boundaryOf(row);
      if (boundary) seg[asset] = boundary;
    }
    return encodeCursor(
      {
        v: CURSOR_VERSION,
        fp: verseListFingerprint(fingerprintFields(params)),
        seg,
      },
      cursorKey,
    );
  }

  function singleKeyCursor(
    params: NormalizedRankedParams,
    rows: readonly Record<string, unknown>[],
    selected: readonly Record<string, unknown>[],
    previous: VerseCursor | null,
  ): string | null {
    const fetchLimit = params.limit + CARD_OVERFETCH + 1;
    // All fetched rows consumed + the query stopped before its limit = nothing left.
    if (rows.length < fetchLimit && selected.length >= rows.length) return null;
    const boundaryRow = selected.at(-1) ?? rows.at(-1);
    if (!boundaryRow) return previous ? encodeCursor(previous, cursorKey) : null;
    const boundary = boundaryOf(boundaryRow);
    if (!boundary) return previous ? encodeCursor(previous, cursorKey) : null;
    return encodeCursor(
      {
        v: CURSOR_VERSION,
        fp: verseListFingerprint(fingerprintFields(params)),
        seg: { [SINGLE_SEGMENT]: boundary },
      },
      cursorKey,
    );
  }

  async function queryDb(
    pool: MetricsPool,
    params: NormalizedRankedParams,
    definition: SortDefinition,
    cursor: VerseCursor | null,
    crossAssetPrices: ReadonlyMap<string, number | null> | null,
    rankedAssets: ReadonlySet<string> | null,
  ): Promise<RankedVerseResult> {
    const pricesPromise =
      crossAssetPrices != null ? Promise.resolve(crossAssetPrices) : priceLookup();
    const legs = rankedAssets ?? new Set<string>(CROSS_ASSETS);
    let result: { rows: readonly Record<string, unknown>[] };
    let prices: ReadonlyMap<string, number | null>;
    if (definition.crossAsset) {
      // A cross-asset SQL statement embeds each USD price; it can only start once prices exist.
      prices = await pricesPromise;
      const query = buildCrossAssetQuery(params, definition, cursor, prices, legs);
      result = await run(pool, query.text, query.values);
    } else {
      // A single-key statement does not depend on prices: read it while the prices resolve.
      const query = buildSingleKeyQuery(params, definition, cursor);
      [result, prices] = await Promise.all([run(pool, query.text, query.values), pricesPromise]);
    }
    const rows = result.rows;
    // Cross-asset fetched an extra lookahead row; only the selection window belongs to this page.
    const windowRows = definition.crossAsset ? rows.slice(0, params.limit + CARD_OVERFETCH) : rows;
    const cards = await loadCardsSafe(params.chainId, windowRows);
    const selected = selectRows(windowRows, cards, params.limit);
    const verses = selected.map((row) =>
      hydrateRow(row, cards.get(rowId(row)), prices.get(asText(row.raise_asset) ?? '') ?? null),
    );
    const nextCursor = definition.crossAsset
      ? crossAssetCursor(params, rows, selected, cursor, legs)
      : singleKeyCursor(params, rows, selected, cursor);
    return { rows: verses, nextCursor, source: 'db' };
  }

  function toLivePageCursor(
    params: NormalizedRankedParams,
    cursor: VerseCursor | null,
  ): LivePageCursor | null {
    if (!cursor) return null;
    if (SUBGRAPH_NATIVE_SORTS.has(params.sort)) {
      const segment = cursor.seg[SINGLE_SEGMENT];
      if (!segment) return null;
      const ms = Date.parse(segment.v);
      if (!Number.isFinite(ms)) return null;
      const value = String(Math.floor(ms / 1000));
      return isLiveCursor(cursor)
        ? { kind: 'keyset', value, verseId: segment.id }
        : { kind: 'keyset', value, verseId: segment.id, numericTieBreak: true };
    }
    if (cursor.live && 'o' in cursor.live) {
      return { kind: 'offset', offset: cursor.live.o, anchorIds: [cursor.live.id] };
    }
    const anchorIds = [
      ...new Set(
        Object.values(cursor.seg)
          .map((segment) => segment?.id)
          .filter((id): id is string => id != null && /^\d+$/.test(id)),
      ),
    ];
    if (anchorIds.length > 0) {
      return { kind: 'offset', offset: 0, anchorIds };
    }
    return null;
  }

  function timestampFieldOf(row: Verse, sort: string): string | null {
    if (sort === 'endtime') return row.endsAt;
    if (sort === 'unlocktime') return row.unlockTimeAt;
    return row.createdAt;
  }

  function buildLiveNextCursor(
    params: NormalizedRankedParams,
    page: LivePageResult,
    priorCursor: LivePageCursor | null,
    priorCap: boolean,
  ): string | null {
    if (!page.hasMore || page.rows.length === 0) return null;
    const effectiveSort = page.derivedFallbackToDefault ? DEFAULT_SORT : params.sort;
    const lastRow = page.rows.at(-1);
    if (!lastRow || !/^\d+$/.test(lastRow.id)) return null;
    const fp = verseListFingerprint(fingerprintFields({ ...params, sort: effectiveSort }));
    if (SUBGRAPH_NATIVE_SORTS.has(effectiveSort)) {
      const boundaryIso = timestampFieldOf(lastRow, effectiveSort);
      if (!boundaryIso) return null;
      const boundaryMs = Date.parse(boundaryIso);
      if (!Number.isFinite(boundaryMs)) return null;
      const cap = Boolean(page.derivedSortsDisabled || page.derivedFallbackToDefault || priorCap);
      const liveMeta: LiveCursorMeta = cap ? { engine: 'live', cap: true } : { engine: 'live' };
      return encodeCursor(
        {
          v: CURSOR_VERSION,
          fp,
          seg: { [SINGLE_SEGMENT]: { v: new Date(boundaryMs).toISOString(), id: lastRow.id } },
          live: liveMeta,
        },
        cursorKey,
      );
    }
    const nextOffset =
      page.nextOffset ??
      (priorCursor?.kind === 'offset' ? priorCursor.offset : 0) + page.rows.length;
    if (nextOffset >= LIVE_DERIVED_CAP) return null;
    return encodeCursor(
      {
        v: CURSOR_VERSION,
        fp,
        seg: {},
        live: { o: nextOffset, id: lastRow.id },
      },
      cursorKey,
    );
  }

  async function live(
    params: NormalizedRankedParams,
    key: string,
    cursor: VerseCursor | null,
    epoch: number,
  ): Promise<RankedVerseResult> {
    const firstPage = cursor == null;
    const outageStore = firstPage ? lastGood : lastGoodCursor;
    const loader = deps.livePage ?? defaultLivePage;
    const liveCursor = toLivePageCursor(params, cursor);
    const priorCap = isLiveNativeCap(cursor);
    try {
      const raw = await loader(params, liveCursor);
      const page: LivePageResult = Array.isArray(raw)
        ? {
            rows: raw.slice(0, params.limit),
            hasMore: raw.length > params.limit,
            nextOffset:
              (liveCursor?.kind === 'offset' ? liveCursor.offset : 0) +
              Math.min(raw.length, params.limit),
          }
        : raw;
      const nextCursor = buildLiveNextCursor(params, page, liveCursor, priorCap);
      const derivedSortsDisabled = Boolean(
        page.derivedFallbackToDefault || page.derivedSortsDisabled || priorCap,
      );
      const result: RankedVerseResult = page.derivedFallbackToDefault
        ? {
            rows: page.rows,
            nextCursor,
            source: 'live',
            effectiveSort: DEFAULT_SORT,
            derivedSortsDisabled: true,
          }
        : derivedSortsDisabled
          ? { rows: page.rows, nextCursor, source: 'live', derivedSortsDisabled: true }
          : { rows: page.rows, nextCursor, source: 'live' };
      // An empty page is not "last good data": replaying it after a later outage would let the
      // discovery empty state claim there is no Verse while the chain is merely unreadable.
      if (page.rows.length > 0 && epoch === invalidations) {
        outageStore.set(key, result, now());
      }
      return result;
    } catch {
      return outageStore.getStale(key) ?? EMPTY_RESULT;
    }
  }

  async function search(
    params: NormalizedRankedParams,
    key: string,
    epoch: number,
  ): Promise<RankedVerseResult> {
    const loader = deps.searchPage ?? defaultSearchPage;
    try {
      const rows = await loader(params);
      const result: RankedVerseResult = { rows, nextCursor: null, source: 'graph' };
      if (rows.length > 0 && epoch === invalidations) lastGood.set(key, result, now());
      return result;
    } catch {
      return live(params, key, null, epoch);
    }
  }

  /** A failed existence probe. The page cannot be ranked without the answer, so it degrades to
   *  live — classified like a failed page statement, by the breaker rule at the top of this
   *  file. */
  async function probeFailed(
    error: unknown,
    params: NormalizedRankedParams,
    key: string,
    cursor: VerseCursor | null,
    epoch: number,
    expectedVersion?: number,
  ): Promise<RankedVerseResult> {
    notePageError(error, 'probe-failed', expectedVersion);
    return live(params, key, cursor, epoch);
  }

  // --- Metrics API source --------------------------------------------------------------------

  let apiGateNotReadyAt: number | null = null;

  function apiGateBlocked(breaker: Breaker): boolean {
    if (breaker.state === 'half-open') return false;
    const at = apiGateNotReadyAt;
    return at !== null && now() >= at && now() - at < gateTtlMs;
  }

  function noteApiAnswered(breaker: Breaker, source: string, expectedVersion: number): void {
    timeoutStreak = 0;
    apiGateNotReadyAt = null;
    noteDbSuccess(breaker, source, expectedVersion);
  }

  function apiPriceMap(prices: MetricsApiPriceTable): Map<string, number | null> {
    const out = new Map<string, number | null>();
    for (const asset of CROSS_ASSETS) {
      const raw = prices[asset];
      out.set(asset, raw == null ? null : displayScaledDecimal(raw, METRICS_API_PRICE_DECIMALS));
    }
    return out;
  }

  function apiPosition(
    cursor: VerseCursor,
    definition: SortDefinition,
  ): { seg: Record<string, VerseCursorSegment | null> } {
    const seg: Record<string, VerseCursorSegment | null> = {};
    for (const key of expectedSegmentKeys(definition)) {
      const segment = cursor.seg[key];
      seg[key] = segment == null ? null : { v: segment.v, id: segment.id };
    }
    return { seg };
  }

  async function loadApi(
    params: NormalizedRankedParams,
    key: string,
    cursor: VerseCursor | null,
    definition: SortDefinition,
    dbCursor: VerseCursor | null,
    epoch: number,
  ): Promise<RankedVerseResult> {
    const firstPageKey = pageKey(sourceMode, params, null);
    const remember = (result: RankedVerseResult): void => {
      if (epoch !== invalidations) return;
      if (dbCursor == null) lastGood.set(firstPageKey, result, now());
      else lastGoodCursor.set(key, result, now());
    };
    if (cursor != null && isLiveCursor(cursor)) return live(params, key, cursor, epoch);
    const client = deps.apiClient;
    if (client == null) return live(params, key, cursor, epoch);
    if (!canAttemptDb(rankedBreaker, 'ranked-page')) return live(params, key, cursor, epoch);
    if (apiGateBlocked(rankedBreaker)) return live(params, key, cursor, epoch);
    let dbVersion = rankedBreaker.version;
    let requestCursor = dbCursor;
    try {
      for (;;) {
        try {
          const response = await client.ranked({
            chainId: params.chainId,
            stage: params.stage,
            mode: params.mode,
            sort: params.sort,
            order: params.order,
            limit: params.limit,
            overfetch: CARD_OVERFETCH,
            position: requestCursor === null ? null : apiPosition(requestCursor, definition),
          });
          if (response.kind === 'fallback') {
            noteApiAnswered(rankedBreaker, 'ranked-page', dbVersion);
            dbVersion = rankedBreaker.version;
            return live(params, key, cursor, epoch);
          }
          const rows = response.rows;
          const windowRows = definition.crossAsset
            ? rows.slice(0, params.limit + CARD_OVERFETCH)
            : rows;
          const cards = await loadCardsSafe(params.chainId, windowRows);
          const selected = selectRows(windowRows, cards, params.limit);
          const prices = apiPriceMap(response.prices);
          const verses = selected.map((row) =>
            hydrateRow(
              row,
              cards.get(rowId(row)),
              prices.get(asText(row.raise_asset) ?? '') ?? null,
            ),
          );
          const nextCursor = response.fallbackToDefault
            ? null
            : definition.crossAsset
              ? crossAssetCursor(
                  params,
                  rows,
                  selected,
                  requestCursor,
                  new Set(response.rankedAssets ?? []),
                )
              : singleKeyCursor(params, rows, selected, requestCursor);
          const result: RankedVerseResult = { rows: verses, nextCursor, source: 'api' };
          noteApiAnswered(rankedBreaker, 'ranked-page', dbVersion);
          remember(result);
          return result;
        } catch (error) {
          if (
            error instanceof MetricsApiClientError &&
            error.kind === 'invalid_request' &&
            requestCursor !== null
          ) {
            // Bad cursor boundary: retry once from the first page (matching the 22xxx path).
            requestCursor = null;
            continue;
          }
          throw error;
        }
      }
    } catch (error) {
      if (error instanceof MetricsApiClientError) {
        switch (error.kind) {
          case 'not_ready':
            timeoutStreak = 0;
            noteDbSuccess(rankedBreaker, 'ranked-page', dbVersion);
            apiGateNotReadyAt = now();
            metricTotalsCache = null;
            return live(params, key, cursor, epoch);
          case 'invalid_request':
            noteApiAnswered(rankedBreaker, 'ranked-page', dbVersion);
            return live(params, key, cursor, epoch);
          case 'timeout':
            noteStatementTimeout(rankedBreaker, 'ranked-page', dbVersion);
            console.warn('[metrics] api ranked statement timed out: degrading this page', {
              chainId: params.chainId,
              stage: params.stage,
              sort: params.sort,
              order: params.order,
            });
            return live(params, key, cursor, epoch);
          case 'busy':
            timeoutStreak += 1;
            if (timeoutStreak >= TIMEOUT_STREAK_LIMIT) {
              noteDbFailure(rankedBreaker, 'ranked-page', 'query-busy', dbVersion);
            } else {
              releaseHalfOpenProbe(rankedBreaker, 'ranked-page', dbVersion);
            }
            return live(params, key, cursor, epoch);
          case 'unauthorized':
          case 'unavailable':
          case 'protocol':
            noteDbFailure(rankedBreaker, 'ranked-page', `api-${error.kind}`, dbVersion);
            return live(params, key, cursor, epoch);
        }
      }
      noteDbFailure(rankedBreaker, 'ranked-page', 'query-failed', dbVersion);
      return live(params, key, cursor, epoch);
    }
  }

  async function load(
    params: NormalizedRankedParams,
    key: string,
    cursor: VerseCursor | null,
    epoch: number,
  ): Promise<RankedVerseResult> {
    if (params.query !== '') return search(params, key, epoch);
    const definition = SORT_DEFINITIONS[params.sort];
    const dbCursor = cursor && isDbCursor(cursor, definition) ? cursor : null;
    const firstPage = dbCursor == null;
    const firstPageKey = pageKey(sourceMode, params, null);
    // A load that straddled a write invalidation carries pre-write rows: callers already
    // waiting get them, but they must not become the outage fallback.
    const remember = (result: RankedVerseResult): void => {
      if (epoch !== invalidations) return;
      if (dbCursor == null) {
        lastGood.set(firstPageKey, result, now());
      } else {
        lastGoodCursor.set(key, result, now());
      }
    };

    if (sourceMode === 'live') return live(params, key, cursor, epoch);
    if (cursor != null && isLiveCursor(cursor)) return live(params, key, cursor, epoch);
    if (sourceMode === 'api') return loadApi(params, key, cursor, definition, dbCursor, epoch);
    const pool = deps.pool;
    if (!pool) return live(params, key, cursor, epoch);
    if (!canAttemptDb(rankedBreaker, 'ranked-page')) return live(params, key, cursor, epoch);
    if (sourceMode === 'auto') {
      const ready = await backfillComplete(pool, rankedBreaker, 'ranked-page');
      if (!ready) return live(params, key, cursor, epoch);
      // the gate read itself may have tripped the breaker
      if (!canAttemptDb(rankedBreaker, 'ranked-page')) return live(params, key, cursor, epoch);
    }
    let dbVersion = rankedBreaker.version;

    // Cross-asset ranks exist only in the common USD unit. An unpriced asset matters only when
    // it actually has rows competing in this sort: probe existence (cached 60 s). No rows →
    // the asset simply does not join the merge and the priced legs still serve from db; rows
    // present → there is something to compare but no unit, so degrade down the ladder.
    // Outside genesis every asset is probed: a leg with no row in this partition would walk
    // its whole slice of the sort index before coming back empty.
    let prices: Map<string, number | null> | null = null;
    let rankedAssets: ReadonlySet<string> | null = null;
    if (definition.crossAsset) {
      let priced: Map<string, number | null>;
      let probedAssets: readonly string[];
      let probeResults: Array<{ present: boolean; queried: boolean }>;
      if (params.stage === 'genesis') {
        priced = await priceLookup();
        probedAssets = CROSS_ASSETS.filter((asset) => priced.get(asset) == null);
        try {
          probeResults = await Promise.all(
            probedAssets.map((asset) => sortKeyHasRows(pool, params, definition.column, asset)),
          );
        } catch (error) {
          return probeFailed(error, params, key, cursor, epoch, dbVersion);
        }
      } else {
        probedAssets = CROSS_ASSETS;
        try {
          const [priceResult, results] = await Promise.all([
            priceLookup(),
            Promise.all(
              probedAssets.map((asset) => sortKeyHasRows(pool, params, definition.column, asset)),
            ),
          ]);
          priced = priceResult;
          probeResults = results;
        } catch (error) {
          return probeFailed(error, params, key, cursor, epoch, dbVersion);
        }
      }
      prices = priced;
      const ranked = new Set<string>();
      try {
        let presentAsset: string | null = null;
        let probed = false;
        for (let i = 0; i < probedAssets.length; i++) {
          const asset = probedAssets[i]!;
          const probe = probeResults[i]!;
          probed = probed || probe.queried;
          if (!probe.present) continue;
          if (priced.get(asset) != null) {
            ranked.add(asset);
            continue;
          }
          presentAsset = asset;
          break;
        }
        // Only an executed probe is database evidence. A cached answer must not consume a
        // half-open probe, and a probe that forces a degradation still proves the connection.
        if (probed && noteDbSuccess(rankedBreaker, 'ranked-page', dbVersion)) {
          // Closing a half-open probe advances the version; this request's later statements
          // are fresh evidence against the breaker it just closed.
          dbVersion = rankedBreaker.version;
        }
        if (presentAsset != null) {
          console.warn('[metrics] cross-asset ranking degraded: unpriced asset has rows', {
            sort: params.sort,
            asset: presentAsset,
          });
          return live(params, key, cursor, epoch);
        }
      } catch (error) {
        return probeFailed(error, params, key, cursor, epoch, dbVersion);
      }
      rankedAssets =
        params.stage === 'genesis'
          ? new Set(CROSS_ASSETS.filter((asset) => priced.get(asset) != null))
          : ranked;
      if (rankedAssets.size === 0) {
        // Nothing left to rank: unpriced, or provably without a row. A first page still gets
        // the default order when the stage itself has rows (spec §15②); a cursor page has no
        // cheaper form than "nothing left".
        const fallback = firstPage ? await emptyPageFallback(pool, params) : null;
        if (fallback) {
          remember(fallback);
          return fallback;
        }
        return { rows: [], nextCursor: null, source: 'db' };
      }
    } else if (definition.table === 'totals' && params.stage !== 'genesis') {
      // A single-key verse-level sort has the same unbounded shape: when no verse of the stage
      // carries the key, the statement walks the whole sort index to return nothing.
      let present: boolean;
      try {
        const probe = await sortKeyHasRows(pool, params, definition.column);
        // Executed probes are database evidence, exactly like the cross-asset ones above.
        if (probe.queried && noteDbSuccess(rankedBreaker, 'ranked-page', dbVersion)) {
          dbVersion = rankedBreaker.version;
        }
        present = probe.present;
      } catch (error) {
        return probeFailed(error, params, key, cursor, epoch, dbVersion);
      }
      if (!present) {
        // A cursor page has no cheaper form than "nothing left"; a first page still gets the
        // default order when the stage itself has rows (spec §15②).
        const fallback = firstPage ? await emptyPageFallback(pool, params) : null;
        if (fallback) {
          remember(fallback);
          return fallback;
        }
        return { rows: [], nextCursor: null, source: 'db' };
      }
    }

    try {
      const result = await queryDb(pool, params, definition, dbCursor, prices, rankedAssets);
      if (noteDbSuccess(rankedBreaker, 'ranked-page', dbVersion)) {
        dbVersion = rankedBreaker.version;
      }
      if (result.rows.length === 0 && firstPage) {
        // A successful empty first page on a non-empty stage is a derived-key gap, not "no
        // verses" — fall back to the default order instead of surfacing an empty list (§15②).
        const fallback = await emptyPageFallback(pool, params);
        if (fallback) {
          remember(fallback);
          return fallback;
        }
      }
      remember(result);
      return result;
    } catch (error) {
      if (isStatementTimeout(error)) {
        // Cancelled for its own cost: the database is serving, so only this page degrades.
        // Retrying would run the same statement again; a cursor page has no cheaper form.
        noteStatementTimeout(rankedBreaker, 'ranked-page', dbVersion);
        console.warn('[metrics] ranked statement timed out: degrading this page', {
          chainId: params.chainId,
          stage: params.stage,
          sort: params.sort,
          order: params.order,
        });
        // The default order is far cheaper, so a first page still gets it from the database —
        // unless this timeout completed a run and just opened the breaker.
        if (firstPage && rankedBreaker.state === 'closed') {
          const fallback = await emptyPageFallback(pool, params);
          if (fallback) {
            remember(fallback);
            return fallback;
          }
        }
        return live(params, key, cursor, epoch);
      }
      if (isDataException(error)) {
        // 22xxx is bad input (a boundary value), not connectivity, but the database DID answer:
        // close a half-open probe (never leave `probing` stuck) and never open the breaker.
        // Retry once from the first page, which is the cursor contract's fallback.
        if (dbCursor) {
          try {
            const result = await queryDb(pool, params, definition, null, prices, rankedAssets);
            noteDbSuccess(rankedBreaker, 'ranked-page', dbVersion);
            if (result.rows.length === 0) {
              const fallback = await emptyPageFallback(pool, params);
              if (fallback) {
                remember(fallback);
                return fallback;
              }
            }
            remember(result);
            return result;
          } catch (retryError) {
            notePageError(retryError, 'query-failed', dbVersion);
          }
        } else {
          noteDbSuccess(rankedBreaker, 'ranked-page', dbVersion);
        }
        return live(params, key, cursor, epoch);
      }
      noteDbFailure(rankedBreaker, 'ranked-page', 'query-failed', dbVersion);
      return live(params, key, cursor, epoch);
    }
  }

  async function getMetricTotalsApi(): Promise<MetricTotals | null> {
    const client = deps.apiClient;
    if (client == null) return null;
    if (!canAttemptDb(totalsBreaker, 'home-totals')) return null;
    if (apiGateBlocked(totalsBreaker)) {
      metricTotalsCache = null;
      return null;
    }
    const cached = metricTotalsCache;
    if (cached && now() - cached.at < metricTotalsTtlMs) return cached.value;
    if (totalsInflight) return totalsInflight;
    const totalsVersion = totalsBreaker.version;
    const epoch = invalidations;
    const loading = (async (): Promise<MetricTotals | null> => {
      try {
        const result = await client.totals();
        timeoutStreak = 0;
        apiGateNotReadyAt = null;
        noteDbSuccess(totalsBreaker, 'home-totals', totalsVersion);
        if (epoch !== invalidations) return result;
        const value: MetricTotals = { deployedVerseCount: result.deployedVerseCount };
        if (epoch === invalidations) metricTotalsCache = { at: now(), value };
        return value;
      } catch (error) {
        if (error instanceof MetricsApiClientError) {
          switch (error.kind) {
            case 'not_ready':
              timeoutStreak = 0;
              noteDbSuccess(totalsBreaker, 'home-totals', totalsVersion);
              apiGateNotReadyAt = now();
              metricTotalsCache = null;
              return null;
            case 'invalid_request':
              noteApiAnswered(totalsBreaker, 'home-totals', totalsVersion);
              return null;
            case 'timeout':
              noteStatementTimeout(totalsBreaker, 'home-totals', totalsVersion);
              return null;
            case 'busy':
              timeoutStreak += 1;
              if (timeoutStreak >= TIMEOUT_STREAK_LIMIT) {
                noteDbFailure(totalsBreaker, 'home-totals', 'query-busy', totalsVersion);
              } else {
                releaseHalfOpenProbe(totalsBreaker, 'home-totals', totalsVersion);
              }
              return null;
            case 'unauthorized':
            case 'unavailable':
            case 'protocol':
              if (epoch === invalidations) {
                noteDbFailure(totalsBreaker, 'home-totals', `api-${error.kind}`, totalsVersion);
                metricTotalsCache = null;
              }
              return null;
          }
        }
        if (epoch === invalidations) {
          noteDbFailure(totalsBreaker, 'home-totals', 'aggregate-failed', totalsVersion);
          metricTotalsCache = null;
        }
        return null;
      }
    })();
    totalsInflight = loading;
    try {
      return await loading;
    } finally {
      if (totalsInflight === loading) totalsInflight = null;
    }
  }

  return {
    async getRankedVerseRows(input: RankedVerseParams): Promise<RankedVerseResult> {
      const params = normalizeParams(input);
      const definition = SORT_DEFINITIONS[params.sort];
      // A forged/stale cursor is normalized to "first page" here: fp mismatch, wrong segment
      // shape and invalid boundary values all mean page one, never a rejected request. The
      // cache key follows that position, so every raw string that means page one — or the same
      // position — shares one entry.
      const cursor = params.query === '' ? usableCursor(params, definition, cursorKey) : null;
      const key = pageKey(sourceMode, params, cursor ? cursorIdentity(cursor, definition) : null);
      const cached = pageCache.get(key, now());
      if (cached) return cached;
      const pending = inflight.get(key);
      if (pending) return pending;
      const epoch = invalidations;
      const loading = load(params, key, cursor, epoch).then((result) => {
        // a `none` page is not cached: the next request should retry instead of pinning failure
        if (epoch === invalidations && result.source !== 'none') {
          const ts = now();
          pageCache.set(key, result, ts);
          if (
            result.effectiveSort &&
            result.effectiveSort !== params.sort &&
            cursor == null &&
            result.rows.length > 0
          ) {
            const canonicalKey = pageKey(
              sourceMode,
              { ...params, sort: result.effectiveSort },
              null,
            );
            pageCache.set(
              canonicalKey,
              {
                rows: result.rows,
                nextCursor: result.nextCursor,
                source: result.source,
                ...(result.derivedSortsDisabled ? { derivedSortsDisabled: true } : {}),
              },
              ts,
            );
          }
        }
        return result;
      });
      inflight.set(key, loading);
      try {
        return await loading;
      } finally {
        if (inflight.get(key) === loading) inflight.delete(key);
      }
    },

    invalidatePages(): void {
      pageCache.clear();
      probeCache.clear();
      probeInflight.clear();
      metricTotalsCache = null;
      totalsInflight = null;
      apiGateNotReadyAt = null;
      invalidations += 1;
      inflight.clear();
    },

    async getMetricTotals(): Promise<MetricTotals | null> {
      if (sourceMode === 'live') return null;
      if (sourceMode === 'api') return getMetricTotalsApi();
      const pool = deps.pool;
      if (!pool) return null;

      let gateReady = true;
      if (sourceMode === 'auto') {
        if (!canAttemptDb(totalsBreaker, 'home-totals')) return null;
        gateReady = await backfillComplete(pool, totalsBreaker, 'home-totals');
        if (!gateReady) {
          metricTotalsCache = null;
          return null;
        }
        if (!canAttemptDb(totalsBreaker, 'home-totals')) return null;
      }

      const cached = metricTotalsCache;
      if (cached && now() - cached.at < metricTotalsTtlMs) {
        return cached.value;
      }
      if (totalsInflight) return totalsInflight;
      if (!canAttemptDb(totalsBreaker, 'home-totals')) return null;
      const totalsVersion = totalsBreaker.version;

      const epoch = invalidations;
      const loading = (async (): Promise<MetricTotals | null> => {
        try {
          const result = await run(
            pool,
            `SELECT count(DISTINCT verse_id)::int AS deployed_verse_count
             FROM verse_metrics
             WHERE stage IN ('locked', 'unlocked')`,
          );
          const count = asInteger(result.rows[0]?.deployed_verse_count);
          noteDbSuccess(totalsBreaker, 'home-totals', totalsVersion);
          if (count == null) return null;
          const value: MetricTotals = { deployedVerseCount: count };
          if (epoch === invalidations) {
            metricTotalsCache = { at: now(), value };
          }
          return value;
        } catch {
          if (epoch === invalidations) {
            noteDbFailure(totalsBreaker, 'home-totals', 'aggregate-failed', totalsVersion);
            metricTotalsCache = null;
          }
          return null;
        }
      })();
      totalsInflight = loading;
      try {
        return await loading;
      } finally {
        if (totalsInflight === loading) totalsInflight = null;
      }
    },
  };
}

// --- production wiring ------------------------------------------------------------------------

let defaultRepository: Promise<MetricsRepository> | null = null;

export type MetricsSourceMode = 'auto' | 'api' | 'db' | 'live';

export type MetricsSourceSelection = {
  mode: MetricsSourceMode;
  apiClient: MetricsApiClient | null;
  configError?: string;
};

let loggedApiConfigError = false;
let loggedCursorSecretError = false;

/** Resolve OUTRUN_METRICS_MODE + env into the repository source. A non-empty
 *  OUTRUN_METRICS_API_URL signals API intent; invalid API config degrades to live instead of
 *  silently selecting the direct-Postgres adapter. */
export function selectMetricsSource(
  env: Record<string, string | undefined> = process.env,
  options: {
    production?: boolean;
    createClient?: (config: MetricsApiClientConfig) => MetricsApiClient;
  } = {},
): MetricsSourceSelection {
  const rawMode = env.OUTRUN_METRICS_MODE;
  const mode: 'auto' | 'api' | 'db' | 'live' =
    rawMode === 'api' || rawMode === 'db' || rawMode === 'live' ? rawMode : 'auto';
  if (mode === 'live') return { mode: 'live', apiClient: null };
  if (mode === 'db') return { mode: 'db', apiClient: null };
  const apiIntent = hasMetricsApiIntent(env);
  if (mode === 'api' || apiIntent) {
    const parsed = loadMetricsApiConfig(env, { production: options.production });
    if (!parsed.ok) {
      if (!loggedApiConfigError) {
        loggedApiConfigError = true;
        console.error(`[metrics] API mode unavailable: ${parsed.reason}`);
      }
      return { mode: 'api', apiClient: null, configError: parsed.reason };
    }
    const production = options.production ?? env.NODE_ENV === 'production';
    if (production && (env.CURSOR_SECRET ?? '').trim().length === 0 && !loggedCursorSecretError) {
      loggedCursorSecretError = true;
      console.error(
        '[metrics] CURSOR_SECRET is required in production API mode; pagination cursors will not persist across instances',
      );
    }
    const createClient = options.createClient ?? createMetricsApiClient;
    return { mode: 'api', apiClient: createClient(parsed.config) };
  }
  if ((env.DATABASE_URL ?? '').trim().length > 0) return { mode: 'auto', apiClient: null };
  return { mode: 'live', apiClient: null };
}

type MetricsGlobal = typeof globalThis & { __outrunMetricsPool?: import('pg').Pool };

/** Server-side cap: an overloaded database cancels the statement itself (SQLSTATE 57014), so
 *  the timeout-streak accounting still sees a database that answered. */
const READ_ONLY_STATEMENT_TIMEOUT_MS = 5_000;
/** Client-side deadline, 1 s above the server cap: a socket that stops answering settles the
 *  statement instead of waiting out the kernel's retransmit budget. Looser than the server cap
 *  so an ordinary overload still surfaces as 57014; far inside one breaker cooldown. */
const READ_ONLY_QUERY_TIMEOUT_MS = READ_ONLY_STATEMENT_TIMEOUT_MS + 1_000;

/** Options for the read-only metrics pool. Pure (no env read, no pg import) so the deadline
 *  wiring is unit-testable without a live database. */
export function readOnlyPoolOptions(url: string) {
  return {
    connectionString: url,
    max: 2,
    statement_timeout: READ_ONLY_STATEMENT_TIMEOUT_MS,
    query_timeout: READ_ONLY_QUERY_TIMEOUT_MS,
    connectionTimeoutMillis: 1_000,
    application_name: 'outrun-site-metrics',
    options: '-c default_transaction_read_only=on',
  };
}

/**
 * Read-only pool on `globalThis` (server hot reloads keep one pool): two connections, a 5 s
 * server-side statement timeout, a 6 s client-side query deadline, a 1 s connect timeout.
 * `DATABASE_URL` is server-only and read here only. A statement that hits the server timeout
 * comes back as SQLSTATE 57014 and degrades only the page it belonged to — the breaker rule
 * sits at the top of this file.
 *
 * `query_timeout` is what makes that rule hold when the host stops answering: a server-side
 * `statement_timeout` only fires once the statement reached the backend, so a blackholed socket
 * would leave the promise unsettled for the kernel's retransmit budget (minutes) — long enough
 * for a half-open probe to pin `probing` and keep the whole site on the live rung. pg's client
 * deadline rejects with a bare `Error` (no SQLSTATE), which the callers classify as a connection
 * failure, so the probe settles and the breaker opens on schedule.
 */
async function getReadOnlyPool(): Promise<MetricsPool | null> {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  const scope = globalThis as MetricsGlobal;
  if (!scope.__outrunMetricsPool) {
    try {
      const { Pool } = await import('pg');
      const pool = new Pool(readOnlyPoolOptions(url));
      // idle-client errors must not crash the process; the next query surfaces the failure
      pool.on('error', () => {});
      scope.__outrunMetricsPool = pool;
    } catch {
      return null;
    }
  }
  const pool = scope.__outrunMetricsPool;
  return {
    async query(text, values = []) {
      const result = await pool.query(text, [...values]);
      return { rows: result.rows as Record<string, unknown>[] };
    },
  };
}

async function defaultPriceOf(symbol: string): Promise<number | null> {
  const { getAssetUsdPrice } = await import('./onchain-source');
  return getAssetUsdPrice(symbol);
}

const ISO_MAX_SECONDS = 8_640_000_000_000n;

function isoFromSeconds(seconds: bigint): string | null {
  if (seconds > ISO_MAX_SECONDS || seconds < -ISO_MAX_SECONDS) return null;
  const date = new Date(Number(seconds) * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Card display fields for one verse; DB metric columns overlay this in `hydrateRow`. */
function cardToVerse(card: VerseCardView): Verse {
  const id = card.verseId.toString();
  const base = blankVerse(id, card.chainId, card.stage);
  return {
    ...base,
    sourceRef: `subgraph:${card.chainId}`,
    name: card.name,
    symbol: card.symbol,
    stage: card.stage,
    governanceChain: Number(card.omnichainIds[0] ?? BigInt(card.chainId)),
    chainId: card.chainId,
    omnichainIds: card.omnichainIds.map(Number),
    createdAt: isoFromSeconds(card.registeredAt),
    description: card.description,
    fastGenesis: card.flashGenesis,
    endsAt: isoFromSeconds(card.endTime),
    unlockTimeAt: isoFromSeconds(card.unlockTime),
    memecoinAddress: card.memecoin,
  };
}

async function defaultLoadCards(
  chainId: number,
  verseIds: readonly string[],
): Promise<Map<string, Verse>> {
  const cards = new Map<string, Verse>();
  if (verseIds.length === 0) return cards;
  const { getGraphRepository } = await import('./graph/graph-repository');
  try {
    // One `verseId_in` read for the whole page (spec §7 card backfill).
    const result = await getGraphRepository().getVerseCards(chainId, verseIds);
    if (result.status !== 'ok') return cards;
    for (const card of result.data) cards.set(card.verseId.toString(), cardToVerse(card));
  } catch {
    return cards;
  }
  return cards;
}

function graphListFilter(params: NormalizedRankedParams) {
  const filter: { stage?: VerseStage; fastGenesis?: boolean; query?: string } = {};
  if (params.query !== '') {
    filter.query = params.query;
  } else {
    filter.stage = (STAGES as readonly string[]).includes(params.stage)
      ? (params.stage as VerseStage)
      : 'genesis';
    if (params.stage === 'genesis' && params.mode !== 'all') {
      filter.fastGenesis = params.mode === 'fast';
    }
  }
  return filter;
}

/** Ranked rows from one chain page. `getChainVersePage` degrades an unavailable chain page to an
 *  empty result with an empty chain option set: that must surface as a hard failure (the caller
 *  then reports `none`), never as "no rows" — the discovery empty state would otherwise claim no
 *  Verse exists while the data path is down. */
function rowsFromChainPage(page: { rows: Verse[]; chainIds: number[] }): Verse[] {
  if (page.chainIds.length === 0) throw new Error('chain page unavailable');
  return page.rows;
}

/** Source label for a direct chain-page read (keyword search): an unavailable page must surface
 *  as `none`, so the discovery empty state stays silent instead of asserting "no matches". */
export function chainPageSource(page: { chainIds: number[] }): RankedVerseSource {
  return page.chainIds.length === 0 ? 'none' : 'graph';
}

async function pageFromGraph(
  params: NormalizedRankedParams,
  cursor: LivePageCursor | null = null,
  fallbackOnDerivedCap = false,
): Promise<LivePageResult> {
  const { getChainVersePage } = await import('./onchain-source');
  const skip = cursor?.kind === 'offset' ? cursor.offset : 0;
  const page = await getChainVersePage(
    params.chainId,
    graphListFilter(params),
    params.limit,
    skip,
    params.sort,
    params.order,
    {
      cursor: cursor?.kind === 'keyset' ? cursor : undefined,
      anchorIds: cursor?.kind === 'offset' ? cursor.anchorIds : undefined,
      fallbackOnDerivedCap,
    },
  );
  const rows = rowsFromChainPage(page);
  return {
    rows,
    hasMore: page.hasMore,
    nextOffset: page.nextOffset,
    derivedFallbackToDefault: page.derivedFallbackToDefault,
    derivedSortsDisabled: page.derivedSortsDisabled,
  };
}

function defaultLivePage(
  params: NormalizedRankedParams,
  cursor: LivePageCursor | null,
): Promise<LivePageResult> {
  return pageFromGraph(params, cursor, true);
}

async function defaultSearchPage(params: NormalizedRankedParams): Promise<Verse[]> {
  return (await pageFromGraph(params, null, false)).rows;
}

async function getDefaultRepository(): Promise<MetricsRepository> {
  defaultRepository ??= (async () => {
    const selection = selectMetricsSource(process.env);
    const pool =
      selection.mode === 'auto' || selection.mode === 'db' ? await getReadOnlyPool() : null;
    return createMetricsRepository({
      pool,
      sourceMode: selection.mode,
      apiClient: selection.apiClient,
      priceOf: defaultPriceOf,
      loadCards: defaultLoadCards,
      livePage: defaultLivePage,
      searchPage: defaultSearchPage,
    });
  })();
  return defaultRepository;
}

/**
 * Ranked discovery rows. The site's single entry point for list ordering: Postgres when the
 * backfill gate allows it, Graph search for keyword queries, the existing live page otherwise.
 */
export async function getRankedVerseRows(params: RankedVerseParams): Promise<RankedVerseResult> {
  return (await getDefaultRepository()).getRankedVerseRows(params);
}

/**
 * Home-page economy total from the derived index. Null means the caller must use its Graph
 * fallback: explicit live mode, no DATABASE_URL, breaker open, or auto-mode backfill not done.
 */
export async function getMetricTotals(): Promise<MetricTotals | null> {
  return (await getDefaultRepository()).getMetricTotals();
}

/** Post-write ranked-page invalidation. A no-op when the repository (and its pool) was never
 *  built — there is then nothing cached to drop. */
export function invalidateRankedPages(): void {
  if (!defaultRepository) return;
  void defaultRepository
    .then((repo) => repo.invalidatePages())
    .catch(() => {
      // a failed repository build has no cache; the next read re-attempts the build
    });
}
