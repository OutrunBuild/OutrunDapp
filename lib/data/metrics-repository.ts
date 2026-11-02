// Site read path for the million-verse ranking table (spec §7). Postgres answers the ordering
// question (one index scan per sort, three parallel legs for the uAsset keys, merged at query
// time by the *current* uAsset USD price); Graph only fills the card's display fields.
//
// Cursor discipline: every boundary value stays a string. verse ids are uint256 and numeric
// columns arrive from `pg` as strings — neither is ever parsed as a JS number on this path.
// A cursor whose fingerprint (chain/stage/mode/query/sort/order) does not match the request is
// treated as the first page instead of being rejected.
//
// Degradation ladder (spec §10): db → graph (search) → live (first page only) → none. The
// breaker opens on the first database failure, waits 30 s, then lets exactly one probe through.
// A 10 s page cache (LRU 200) and a last-good page LRU (128) sit in front of the ladder.
import type { Verse } from './domain';
import type { VerseCardView } from './graph/graph-repository';
import type { VerseStage } from './types';
import {
  CURSOR_VERSION,
  decodeCursor,
  encodeCursor,
  verseListFingerprint,
  type FingerprintFields,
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
  sort: string;
  order: 'asc' | 'desc';
  cursor: string | null;
  limit: number;
};

export type RankedVerseSource = 'db' | 'graph' | 'live' | 'none';

export type RankedVerseResult = {
  rows: Verse[];
  nextCursor: string | null;
  source: RankedVerseSource;
};

export type MetricsRepositoryDeps = {
  pool?: MetricsPool | null;
  sourceMode?: 'auto' | 'db' | 'live';
  /** Chains whose backfill must be complete before auto mode reads the rank table */
  expectedChainIds?: readonly number[];
  priceOf?: (symbol: string) => Promise<number | null>;
  loadCards?: (chainId: number, verseIds: readonly string[]) => Promise<Map<string, Verse>>;
  livePage?: (params: NormalizedRankedParams) => Promise<Verse[]>;
  searchPage?: (params: NormalizedRankedParams) => Promise<Verse[]>;
  now?: () => number;
  pageCacheTtlMs?: number;
  breakerCooldownMs?: number;
  gateTtlMs?: number;
  /** Existence-probe cache for unpriced assets (default 60 s) */
  probeTtlMs?: number;
};

export type MetricsRepository = {
  getRankedVerseRows(params: RankedVerseParams): Promise<RankedVerseResult>;
};

// --- sort vocabulary ------------------------------------------------------------------------

type SortKind = 'numeric' | 'timestamp';

type SortDefinition = {
  column: string;
  kind: SortKind;
  /** uAsset-denominated: needs the three-leg merge multiplied by the current asset USD price */
  crossAsset: boolean;
};

const SORT_DEFINITIONS: Record<string, SortDefinition> = {
  createtime: { column: 'created_at', kind: 'timestamp', crossAsset: false },
  endtime: { column: 'ends_at', kind: 'timestamp', crossAsset: false },
  unlocktime: { column: 'unlocks_at', kind: 'timestamp', crossAsset: false },
  participants: { column: 'omni_holders', kind: 'numeric', crossAsset: false },
  progress: { column: 'progress_sort', kind: 'numeric', crossAsset: false },
  stakingapr: { column: 'staking_apr', kind: 'numeric', crossAsset: false },
  treasury: { column: 'treasury_usd', kind: 'numeric', crossAsset: false },
  size: { column: 'size_uasset', kind: 'numeric', crossAsset: true },
  marketcap: { column: 'market_cap_uasset', kind: 'numeric', crossAsset: true },
  volume: { column: 'volume_uasset_24h', kind: 'numeric', crossAsset: true },
};

/** Unknown keys share the spec's default order (registration time; spec §6 created_at). */
const DEFAULT_SORT = 'createtime';

const CROSS_ASSETS = ['UUSD', 'UETH', 'UBNB'] as const;
const SINGLE_SEGMENT = '*';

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
const DEFAULT_PROBE_TTL_MS = 60_000;
const PAGE_CACHE_LIMIT = 200;
const LAST_GOOD_LIMIT = 128;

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
    sort: params.sort != null && params.sort in SORT_DEFINITIONS ? params.sort : DEFAULT_SORT,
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

const NUMERIC_BOUNDARY = /^\d+(?:\.\d+)?$/;
const TIMESTAMP_BOUNDARY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

/** A boundary value must be exactly the shape the column can store; a crafted cursor must not
 *  reach SQL and turn a data exception into a circuit-breaker trip. */
function validBoundaryValue(value: string, kind: SortKind): boolean {
  if (kind === 'numeric') return NUMERIC_BOUNDARY.test(value);
  return TIMESTAMP_BOUNDARY.test(value) && Number.isFinite(Date.parse(value));
}

/** A cursor is usable only when its fingerprint, segment shape and boundary value shapes match
 *  this request. Anything else is treated as the first page (spec §7). */
function usableCursor(
  params: NormalizedRankedParams,
  definition: SortDefinition,
): VerseCursor | null {
  const decoded = decodeCursor(params.cursor);
  if (!decoded) return null;
  if (decoded.fp !== verseListFingerprint(fingerprintFields(params))) return null;
  const keys = expectedSegmentKeys(definition);
  if (!keys.every((key) => key in decoded.seg)) return null;
  if (
    !keys.every((key) => {
      const segment = decoded.seg[key];
      return segment == null || validBoundaryValue(segment.v, definition.kind);
    })
  ) {
    return null;
  }
  return decoded;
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
 * Display-only conversion of a database numeric (string) to a human number by moving the
 * decimal point in string space. Ordering, keyset boundaries and the cursor never come through
 * here — those stay exact strings/BigInt in SQL.
 */
function displayDecimal(value: string | null, decimals: number): number | null {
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
    minSuccessThreshold: 0,
    normalRaised: 0,
    leverageInterest: 0,
    preorderRaised: 0,
    participationSize: 0,
    raiseAsset: null,
    normalProgress: 0,
    leverageProgress: 0,
    preorderProgress: 0,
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
  const aprRatio = displayDecimal(asText(row.staking_apr), USD_DECIMALS);
  const normal = displayDecimal(asText(row.genesis_raised), E18_DECIMALS) ?? 0;
  const leverage = displayDecimal(asText(row.leverage_interest), E18_DECIMALS) ?? 0;
  const preorder = displayDecimal(asText(row.preorder_raised), E18_DECIMALS) ?? 0;
  // progress_sort is max(normal, leverage) / threshold × 100 (six decimals). The threshold is a
  // card slot the rank table does not store, so recover it for display only; ordering and the
  // cursor never use this value.
  const progressPercent = displayDecimal(asText(row.progress_sort), USD_DECIMALS);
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
    omniRaised: displayDecimal(asText(row.omni_raised), E18_DECIMALS),
    omniParticipantCount: asInteger(row.omni_holders),
    participantCount: asInteger(row.local_holders) ?? base.participantCount,
    normalRaised: normal,
    leverageInterest: leverage,
    preorderRaised: preorder,
    participationSize: displayDecimal(asText(row.size_uasset), E18_DECIMALS) ?? 0,
    minSuccessThreshold: threshold ?? base.minSuccessThreshold,
    normalProgress: threshold != null ? (normal / threshold) * 100 : base.normalProgress,
    leverageProgress: threshold != null ? (leverage / threshold) * 100 : base.leverageProgress,
    marketCapUsd: marketCapBase != null && usdPrice != null ? marketCapBase * usdPrice : null,
    volume24h: volumeBase != null && usdPrice != null ? volumeBase * usdPrice : null,
    stakingApr: aprRatio != null ? aprRatio * APR_RATIO_TO_PERCENT : null,
    treasuryFundUsd: displayDecimal(asText(row.treasury_usd), USD_DECIMALS),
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

function sortTextExpression(column: string, kind: SortKind): string {
  return kind === 'timestamp'
    ? `to_char(m.${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
    : `m.${column}::text`;
}

function modeClause(params: NormalizedRankedParams, builder: QueryBuilder): string {
  if (params.stage !== 'genesis' || params.mode === 'all') return '';
  const value = builder.param(params.mode === 'fast', 'boolean');
  return ` AND m.flash_genesis = ${value}`;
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
  const id = builder.param(segment.id, 'numeric');
  const operator = direction === 'asc' ? '>' : '<';
  return ` AND (m.${definition.column}, m.verse_id) ${operator} (${value}, ${id})`;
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
  const legLimit = outputLimit * 2;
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
      `(SELECT m.*, ${sortTextExpression(definition.column, definition.kind)} AS sort_text,` +
        ` ${usdParam} AS usd FROM verse_metrics m` +
        ` WHERE m.chain_id = ${chainId} AND m.stage = ${stage} AND m.raise_asset = ${assetParam}` +
        ` AND m.${definition.column} IS NOT NULL${mode}${boundary}` +
        ` ORDER BY m.${definition.column} ${directionSql}, m.verse_id ${directionSql}` +
        ` LIMIT ${legLimit})`,
    );
  }
  const text =
    `SELECT u.*, (u.${definition.column} * u.usd) AS sort_value FROM (${legs.join(' UNION ALL ')}) u` +
    ` ORDER BY sort_value ${directionSql}, u.verse_id ${directionSql} LIMIT ${outputLimit}`;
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
  const text =
    `SELECT m.*, ${sortTextExpression(definition.column, definition.kind)} AS sort_text` +
    ` FROM verse_metrics m` +
    ` WHERE m.chain_id = ${chainId} AND m.stage = ${stage}` +
    ` AND m.${definition.column} IS NOT NULL${mode}${boundary}` +
    ` ORDER BY m.${definition.column} ${directionSql}, m.verse_id ${directionSql}` +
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
}

type Breaker = {
  state: 'closed' | 'open' | 'half-open';
  openedAt: number;
  probing: boolean;
};

function pageKey(sourceMode: string, params: NormalizedRankedParams): string {
  return JSON.stringify([
    sourceMode,
    params.chainId,
    params.stage,
    params.mode,
    params.query,
    params.sort,
    params.order,
    params.cursor ?? '',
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

// --- repository ------------------------------------------------------------------------------

export function createMetricsRepository(deps: MetricsRepositoryDeps): MetricsRepository {
  const now = deps.now ?? Date.now;
  const sourceMode = deps.sourceMode ?? 'auto';
  const pageCache = new LruCache<RankedVerseResult>(
    PAGE_CACHE_LIMIT,
    deps.pageCacheTtlMs ?? DEFAULT_PAGE_CACHE_TTL_MS,
  );
  const lastGood = new LruCache<RankedVerseResult>(LAST_GOOD_LIMIT, Number.POSITIVE_INFINITY);
  const breakerCooldownMs = deps.breakerCooldownMs ?? DEFAULT_BREAKER_COOLDOWN_MS;
  const gateTtlMs = deps.gateTtlMs ?? DEFAULT_GATE_TTL_MS;
  const probeTtlMs = deps.probeTtlMs ?? DEFAULT_PROBE_TTL_MS;
  const breaker: Breaker = { state: 'closed', openedAt: 0, probing: false };
  let gate: { at: number; value: boolean } | null = null;
  const probeCache = new Map<string, { at: number; present: boolean }>();

  function canAttemptDb(): boolean {
    if (breaker.state === 'closed') return true;
    if (
      breaker.state === 'open' &&
      now() - breaker.openedAt >= breakerCooldownMs &&
      !breaker.probing
    ) {
      breaker.state = 'half-open';
      breaker.probing = true;
      return true;
    }
    return false;
  }

  function noteDbSuccess(): void {
    breaker.state = 'closed';
    breaker.probing = false;
  }

  function noteDbFailure(): void {
    breaker.state = 'open';
    breaker.openedAt = now();
    breaker.probing = false;
  }

  async function expectedChains(): Promise<readonly number[]> {
    if (deps.expectedChainIds) return deps.expectedChainIds;
    const { TESTNET_CHAIN_IDS } = await import('@/lib/web3/chains');
    return TESTNET_CHAIN_IDS;
  }

  /** auto-mode gate: every configured chain must have finished its backfill. */
  async function backfillComplete(pool: MetricsPool): Promise<boolean> {
    const current = now();
    // A cached gate answer is not database evidence, so it must not consume a half-open probe.
    if (breaker.state === 'closed' && gate && current - gate.at < gateTtlMs) return gate.value;
    try {
      const result = await pool.query('SELECT chain_id, backfill_done FROM sync_state');
      const done = new Map<number, boolean>();
      for (const row of result.rows) {
        const chainId = asInteger(row.chain_id);
        if (chainId != null) done.set(chainId, asBoolean(row.backfill_done) === true);
      }
      const chains = await expectedChains();
      const value = chains.every((chainId) => done.get(chainId) === true);
      gate = { at: current, value };
      noteDbSuccess();
      return value;
    } catch {
      noteDbFailure();
      return false;
    }
  }

  /** Does this chain/stage hold any row for `asset` that can take part in this sort? Index
   *  prefix `(chain_id, stage, raise_asset, <col> DESC)` answers it with `LIMIT 1`. Cached per
   *  asset + sort column so paging does not re-probe a structural gap (e.g. no BNB feed). */
  async function assetHasRows(
    pool: MetricsPool,
    params: NormalizedRankedParams,
    column: string,
    asset: string,
  ): Promise<{ present: boolean; queried: boolean }> {
    const key = `${params.chainId}|${params.stage}|${asset}|${column}`;
    const cached = probeCache.get(key);
    // A cached answer is not database evidence, so it must never consume a half-open probe:
    // only a closed breaker may use the cache.
    if (breaker.state === 'closed' && cached && now() - cached.at < probeTtlMs) {
      return { present: cached.present, queried: false };
    }
    const result = await pool.query(
      `SELECT 1 FROM verse_metrics
       WHERE chain_id = $1::int AND stage = $2::text AND raise_asset = $3::text
         AND ${column} IS NOT NULL
       LIMIT 1`,
      [params.chainId, params.stage, asset],
    );
    const present = result.rows.length > 0;
    probeCache.set(key, { at: now(), present });
    if (probeCache.size > 64) {
      const oldest = probeCache.keys().next().value;
      if (oldest !== undefined) probeCache.delete(oldest);
    }
    return { present, queried: true };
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
    const lastSelected = selected.at(-1);
    const cutIndex = lastSelected ? rows.indexOf(lastSelected) : rows.length - 1;
    // Truly exhausted only when every row the query returned was consumed and the query itself
    // returned less than its limit (so the leg had nothing beyond the boundary).
    if (rows.length < outputLimit && cutIndex >= rows.length - 1) return null;
    if (cutIndex < 0) return null;
    const seg: Record<string, VerseCursorSegment | null> = {};
    for (const asset of CROSS_ASSETS) {
      // A null segment means "this asset has no more rows". Excluded (unpriced, provably empty)
      // assets keep a null segment; a price blip must never rewrite an existing boundary.
      seg[asset] = rankedAssets.has(asset) ? (previous?.seg[asset] ?? null) : null;
    }
    for (let index = 0; index <= cutIndex; index += 1) {
      const row = rows[index]!;
      const asset = asText(row.raise_asset);
      if (asset == null || !(CROSS_ASSETS as readonly string[]).includes(asset)) continue;
      const boundary = boundaryOf(row);
      if (boundary) seg[asset] = boundary;
    }
    return encodeCursor({
      v: CURSOR_VERSION,
      fp: verseListFingerprint(fingerprintFields(params)),
      seg,
    });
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
    if (!boundaryRow) return previous ? encodeCursor(previous) : null;
    const boundary = boundaryOf(boundaryRow);
    if (!boundary) return previous ? encodeCursor(previous) : null;
    return encodeCursor({
      v: CURSOR_VERSION,
      fp: verseListFingerprint(fingerprintFields(params)),
      seg: { [SINGLE_SEGMENT]: boundary },
    });
  }

  async function queryDb(
    pool: MetricsPool,
    params: NormalizedRankedParams,
    definition: SortDefinition,
    cursor: VerseCursor | null,
    crossAssetPrices: ReadonlyMap<string, number | null> | null,
    rankedAssets: ReadonlySet<string> | null,
  ): Promise<RankedVerseResult> {
    const prices = crossAssetPrices ?? (await priceLookup());
    const legs = rankedAssets ?? new Set<string>(CROSS_ASSETS);
    const query = definition.crossAsset
      ? buildCrossAssetQuery(params, definition, cursor, prices, legs)
      : buildSingleKeyQuery(params, definition, cursor);
    const result = await pool.query(query.text, query.values);
    const rows = result.rows;
    const cards = await loadCardsSafe(params.chainId, rows);
    const selected = selectRows(rows, cards, params.limit);
    const verses = selected.map((row) =>
      hydrateRow(row, cards.get(rowId(row)), prices.get(asText(row.raise_asset) ?? '') ?? null),
    );
    const nextCursor = definition.crossAsset
      ? crossAssetCursor(params, rows, selected, cursor, legs)
      : singleKeyCursor(params, rows, selected, cursor);
    return { rows: verses, nextCursor, source: 'db' };
  }

  async function live(
    params: NormalizedRankedParams,
    key: string,
    firstPage: boolean,
  ): Promise<RankedVerseResult> {
    // live degrades to the first page only; a cursor page cannot be reconstructed there
    if (!firstPage) return lastGood.getStale(key) ?? EMPTY_RESULT;
    const loader = deps.livePage ?? defaultLivePage;
    try {
      const rows = await loader(params);
      const result: RankedVerseResult = { rows, nextCursor: null, source: 'live' };
      lastGood.set(key, result, now());
      return result;
    } catch {
      return lastGood.getStale(key) ?? EMPTY_RESULT;
    }
  }

  async function search(params: NormalizedRankedParams, key: string): Promise<RankedVerseResult> {
    const loader = deps.searchPage ?? defaultSearchPage;
    try {
      const rows = await loader(params);
      const result: RankedVerseResult = { rows, nextCursor: null, source: 'graph' };
      lastGood.set(key, result, now());
      return result;
    } catch {
      return live(params, key, true);
    }
  }

  async function load(params: NormalizedRankedParams, key: string): Promise<RankedVerseResult> {
    if (params.query !== '') return search(params, key);
    const definition = SORT_DEFINITIONS[params.sort] ?? SORT_DEFINITIONS[DEFAULT_SORT]!;
    // A forged/stale cursor is normalized to "first page" here: fp mismatch, wrong segment
    // shape and invalid boundary values all mean page one, never a rejected request.
    const cursor = usableCursor(params, definition);
    const firstPage = cursor == null;

    if (sourceMode === 'live') return live(params, key, firstPage);
    const pool = deps.pool;
    if (!pool) return live(params, key, firstPage);
    if (!canAttemptDb()) return live(params, key, firstPage);
    if (sourceMode === 'auto') {
      const ready = await backfillComplete(pool);
      if (!ready) return live(params, key, firstPage);
      // the gate read itself may have tripped the breaker
      if (!canAttemptDb()) return live(params, key, firstPage);
    }

    // Cross-asset ranks exist only in the common USD unit. An unpriced asset matters only when
    // it actually has rows competing in this sort: probe existence (cached 60 s). No rows →
    // the asset simply does not join the merge and the priced legs still serve from db; rows
    // present → there is something to compare but no unit, so degrade down the ladder.
    let prices: Map<string, number | null> | null = null;
    let rankedAssets: ReadonlySet<string> | null = null;
    if (definition.crossAsset) {
      const priced = await priceLookup();
      prices = priced;
      const unpriced = CROSS_ASSETS.filter((asset) => priced.get(asset) == null);
      try {
        let presentAsset: string | null = null;
        let probed = false;
        for (const asset of unpriced) {
          const probe = await assetHasRows(pool, params, definition.column, asset);
          probed = probed || probe.queried;
          if (probe.present) {
            presentAsset = asset;
            break;
          }
        }
        // Only an executed probe is database evidence. A cached answer must not consume a
        // half-open probe, and a probe that forces a degradation still proves the connection.
        if (probed) noteDbSuccess();
        if (presentAsset != null) {
          console.warn('[metrics] cross-asset ranking degraded: unpriced asset has rows', {
            sort: params.sort,
            asset: presentAsset,
          });
          return live(params, key, firstPage);
        }
      } catch (error) {
        // 22xxx means the database answered (bad input, not connectivity): close a half-open
        // probe instead of leaving it stuck, and never open the breaker for it.
        if (isDataException(error)) noteDbSuccess();
        else noteDbFailure();
        return live(params, key, firstPage);
      }
      rankedAssets = new Set(CROSS_ASSETS.filter((asset) => !unpriced.includes(asset)));
      if (rankedAssets.size === 0) {
        // Every asset is unpriced and every probe found nothing to rank: a genuinely empty page.
        return { rows: [], nextCursor: null, source: 'db' };
      }
    }

    try {
      const result = await queryDb(pool, params, definition, cursor, prices, rankedAssets);
      noteDbSuccess();
      lastGood.set(key, result, now());
      return result;
    } catch (error) {
      if (isDataException(error)) {
        // 22xxx is bad input (a boundary value), not connectivity, but the database DID answer:
        // close a half-open probe (never leave `probing` stuck) and never open the breaker.
        // Retry once from the first page, which is the cursor contract's fallback.
        if (cursor) {
          try {
            const result = await queryDb(pool, params, definition, null, prices, rankedAssets);
            noteDbSuccess();
            lastGood.set(key, result, now());
            return result;
          } catch (retryError) {
            if (isDataException(retryError)) noteDbSuccess();
            else noteDbFailure();
          }
        } else {
          noteDbSuccess();
        }
        return live(params, key, firstPage);
      }
      noteDbFailure();
      return live(params, key, firstPage);
    }
  }

  return {
    async getRankedVerseRows(input: RankedVerseParams): Promise<RankedVerseResult> {
      const params = normalizeParams(input);
      const key = pageKey(sourceMode, params);
      const cached = pageCache.get(key, now());
      if (cached) return cached;
      const result = await load(params, key);
      // a `none` page is not cached: the next request should retry instead of pinning failure
      if (result.source !== 'none') pageCache.set(key, result, now());
      return result;
    },
  };
}

// --- production wiring ------------------------------------------------------------------------

let defaultRepository: Promise<MetricsRepository> | null = null;

function readSourceMode(): 'auto' | 'db' | 'live' {
  const value = process.env.OUTRUN_METRICS_MODE;
  return value === 'db' || value === 'live' ? value : 'auto';
}

type MetricsGlobal = typeof globalThis & { __outrunMetricsPool?: import('pg').Pool };

/**
 * Read-only pool on `globalThis` (server hot reloads keep one pool): two connections, a 5 s
 * statement timeout, a 1 s connect timeout. `DATABASE_URL` is server-only and read here only.
 */
async function getReadOnlyPool(): Promise<MetricsPool | null> {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  const scope = globalThis as MetricsGlobal;
  if (!scope.__outrunMetricsPool) {
    try {
      const { Pool } = await import('pg');
      const pool = new Pool({
        connectionString: url,
        max: 2,
        statement_timeout: 5_000,
        connectionTimeoutMillis: 1_000,
        application_name: 'outrun-site-metrics',
        options: '-c default_transaction_read_only=on',
      });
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

async function pageFromGraph(params: NormalizedRankedParams): Promise<Verse[]> {
  const { getChainVersePage } = await import('./onchain-source');
  const page = await getChainVersePage(
    params.chainId,
    graphListFilter(params),
    params.limit,
    0,
    params.sort,
    params.order,
  );
  return page.rows;
}

function defaultLivePage(params: NormalizedRankedParams): Promise<Verse[]> {
  return pageFromGraph(params);
}

function defaultSearchPage(params: NormalizedRankedParams): Promise<Verse[]> {
  return pageFromGraph(params);
}

async function getDefaultRepository(): Promise<MetricsRepository> {
  defaultRepository ??= (async () =>
    createMetricsRepository({
      pool: await getReadOnlyPool(),
      sourceMode: readSourceMode(),
      priceOf: defaultPriceOf,
      loadCards: defaultLoadCards,
      livePage: defaultLivePage,
      searchPage: defaultSearchPage,
    }))();
  return defaultRepository;
}

/**
 * Ranked discovery rows. The site's single entry point for list ordering: Postgres when the
 * backfill gate allows it, Graph search for keyword queries, the existing live page otherwise.
 */
export async function getRankedVerseRows(params: RankedVerseParams): Promise<RankedVerseResult> {
  return (await getDefaultRepository()).getRankedVerseRows(params);
}
