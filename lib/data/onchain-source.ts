// Onchain data adapter — the site's only data source. Every page reads through it (directly or
// via the `site-data` facade); there is no second source and no build-time switch. Domain shapes
// come from the type leaves (`./domain`, `./view-models`, `./types`), so display contracts are
// shared while this module supplies the real RPC/Graph reads.
//
// Degrade discipline: fields without an on-chain source render nothing (null/empty), never
// samples and never zero-addresses; sections with zero rows collapse by their existing
// contracts (e.g. pending-referral area unmounts on zero rows). The faucet cooldown slot is null
// for want of an on-chain source (claimable set comes from claim() probes).
import type {
  Asset,
  CandleContext,
  CandleGranularity,
  CandleProtectionWindow,
  FineCandles,
  GovernanceState,
  Participation,
  ParticipationOptions,
  ParticipationRow,
  PolPosition,
  PortfolioAction,
  PsmPair,
  Staking,
  UsrSavings,
  VaultRow,
  Verse,
  VerseHead,
  VerseChainAggregates,
  VerseTrade,
  WalletAsset,
  YieldSource,
} from './domain';
import { hasConfiguredUsdFeed, uAssetUsdFeedChain } from './domain';
import type { CreateConfig, Faucet, Referral } from './view-models';
import type { DataResult } from '@/lib/data/repository';
import { getOnchainRepository } from '@/lib/data/repository';
import { getMetricTotals } from '@/lib/data/metrics-repository';
import {
  getVerseCandles,
  pickDefaultGranularity,
  type CandlePageResult,
} from '@/lib/data/candle-repository';
import {
  buildStakingApr,
  buildStakingAprFromVaultState,
  type StakingApr,
  type VaultAprState,
} from '@/lib/data/staking-apr';
import { getGraphRepository } from '@/lib/data/graph/graph-repository';
import type {
  SubgraphKeysetCursor,
  VaultAprStateView,
  VerseListFilter,
  VerseSummaryView,
} from '@/lib/data/graph/graph-repository';
import { readSeed, writeSeed, deleteSeedsMatching } from '@/lib/data/persisted-swr';
import { cachedSwr } from '@/lib/data/swr-cache';
import { uAssetSymbolEntries } from '@/lib/data/uasset-symbol';
import { canonicalViewOf } from '@/lib/data/canonical-view';
import { LruMap } from '@/lib/data/lru-map';
import { executionChainId, type EnvLookup } from '@/lib/web3/chains';
import { getChainConfig, resolveOutrunChain } from '@/lib/web3/chains.server';
import {
  activeChainIds,
  activeEnvironment,
  browserGraphOrigins,
  hubChainId,
  PUBLIC_MANIFEST,
} from '@/lib/web3/environment';
import { viemChainForId } from '@/lib/web3/viem-chains';
import { getPublicClient } from '@/lib/web3/public-client';
import { verseIdFromDetail } from '@/lib/web3/verse-id';
import { readNativeUsdPrice } from '@/lib/web3/native-price';
import { hookPoolKey, lpPerQuoteUnit, poolIdOf, priceQuotePerBase } from '@/lib/web3/pool-quote';
import { MAX_SQRT_PRICE_X96, MIN_SQRT_PRICE_X96 } from '@/lib/web3/session-actions';
import { cache } from 'react';
import { compareVerses } from './verse-sort';
import { formatUnits, toHex, type Hex } from 'viem';
import type { ChainInfo } from '@/lib/data/types';
import {
  swapRouterAbi,
  feePreviewReaderAbi,
  launcherAbi,
  polendAbi,
  splitterAbi,
} from '@/lib/web3/abis';
import { executorRewardRateSlot } from '@/lib/web3/claim-slots';
import { isEvmAddress } from '@/lib/web3/evm-address';

// 24h liquidity protection window — single source in lib/data/types (client-safe)
import { PROTECTION_WINDOW_MS } from '@/lib/data/types';
export { PROTECTION_WINDOW_MS };

const rpc = () => getOnchainRepository();
const graph = () => getGraphRepository();
const TESTNETS = activeChainIds();
const REGISTRATION_HUB = hubChainId();
const E18 = 1e18;
/** Date's representable range is ±8.64e15 ms. A graph row outside it is dirty data and
 *  toISOString() would throw out of the row projection (one bad row killing the whole
 *  getter) — out of range reads as a null slot instead. */
const ISO_MAX_SECONDS = 8_640_000_000_000n;
const iso = (seconds: bigint): string | null =>
  seconds > ISO_MAX_SECONDS || seconds < -ISO_MAX_SECONDS
    ? null
    : new Date(Number(seconds) * 1000).toISOString();

function unwrap<T>(r: DataResult<T>): T | null {
  return r.status === 'ok' ? r.data : null;
}

// --- connected account ---------------------------------------------------------------------
// The client writes this cookie on wallet connect/disconnect (use-account-center) and calls
// router.refresh(); account-scoped reads below follow it, so a demo account's data becomes
// real-wallet data — never persisted (no disk seed on these paths). The shell also reads it to
// decide whether account-only navigation (Portfolio) is reachable.

const ACCOUNT_COOKIE = 'outrun_account';

export async function getConnectedAccount(): Promise<string | null> {
  try {
    const { cookies } = await import('next/headers');
    const value = (await cookies()).get(ACCOUNT_COOKIE)?.value;
    return value && isEvmAddress(value) ? value : null;
  } catch {
    // non-request scope (tests, build workers) — accountless
    return null;
  }
}

// Accountless config reads (faucet limits/fees, registration preview, verse financials
// overlay) are chain-config-like: low churn, no per-user data — last value serves instantly,
// refresh runs in background (§9). Mid-tier TTL (30s): fresher than the graph list tier
// (60s) since detail pages show capacity/rate numbers. A null/failed read is never cached as
// fresh; the next request retries while callers keep seeing the last good value.
const CONFIG_TTL_MS = 30_000;
/** Past 2× TTL the last value stops returning blind: the request waits this long for the
 *  refreshing read, then falls back to it (same bounded degradation as the graph tier). */
const CONFIG_STALE_WAIT_MAX_MS = 2_000;
/** Seed-file safety cap; config seeds are chain-level keys, far below this. */
const CONFIG_SEED_MAX_ENTRIES = 256;
/** Bound: keys are per verse × per group, so an unbounded Map would retain every verse a
 *  long-lived process ever read (the million-verse target). */
const CONFIG_CACHE_LIMIT = 2_000;
type ConfigEntry = {
  at: number;
  value: unknown;
  inflight: Promise<unknown> | null;
  /** Last rejected read; the stale gate returns last-good immediately for one TTL after a
   *  failure instead of making every request wait the 2s refresh bound (graph-tier parity). */
  lastFailedAt: number | null;
};
const configCache = new LruMap<string, ConfigEntry>(CONFIG_CACHE_LIMIT);
const VERSE_TIMESTAMP_TTL_MS = 24 * 60 * 60 * 1000;
const VERSE_CACHE_LIMIT = 2_000;
const verseTimestampCache = new LruMap<string, { value: number; expiresAt: number }>(
  VERSE_CACHE_LIMIT,
);
const VERSE_PT_TTL_MS = 24 * 60 * 60 * 1000;
const versePtCache = new LruMap<string, { value: string; expiresAt: number }>(VERSE_CACHE_LIMIT);

/** Post-write invalidation: drop every verse-scoped config-cache group for one verse across
 *  every chain — `verse-fin|trade|split|gov|vault|stage|lockedat-<chain>-<id>` (runtime
 *  overlay, trade-desk composition, splitter info, governance snapshot, vault state, stage
 *  head read, settlement timestamp) plus the omnichain supply sum — in memory and on the
 *  seed disk. Paired with the graph-tier `invalidateVerse` — together they force the next
 *  detail render onto fresh blocking reads. */
export function invalidateVerseConfig(verseId: string): void {
  // The id arrives in whatever surface spelling the write flow carried (hand-typed URLs can
  // be zero-padded or verse-prefixed); the keys hold loadVerse's canonical decimal, so fold
  // the input to the same form before matching or every group silently misses
  const match = /^(?:verse-)?(\d+)$/i.exec(verseId);
  if (!match) return;
  const id = match[1].replace(/^0+(?=\d)/, '');
  // All per-verse cachedConfig groups rerun after a confirmed verse write: swaps/LP move the
  // trade composition, stakes move vault totals, POL moves the split legs, a stage advance
  // moves the stage head read and the settlement timestamp, and the DAO panel's pending-fee
  // snapshot moves as the launcher-held fees settle. The `pending-protocol-fees-*`
  // spelling is matched too so seeds from both forms are swept.
  dropConfigKeys(
    (key) =>
      key === `verse-meme-supply-${id}` ||
      ((/^verse-(fin|trade|split|gov|vault|stage|lockedat|unlockedat|pending-protocol-fees)-\d+-/.test(
        key,
      ) ||
        /^pending-protocol-fees-\d+-/.test(key)) &&
        key.endsWith(`-${id}`)),
  );
  // The YT redemption preview has its own cache group so a null preview is retried instead of
  // cached with the splitter info; it is per-verse and never persisted (verse- prefix), so
  // the in-memory drop is its whole invalidation.
  for (const key of configCache.keys()) {
    if (/^verse-split-yt-\d+-/.test(key) && key.endsWith(`-${id}`)) configCache.delete(key);
  }
  for (const key of verseTimestampCache.keys()) {
    if (key.endsWith(`:${id}`)) verseTimestampCache.delete(key);
  }
}

const versePtInflight = new Map<string, Promise<string | null>>();

async function cachedVersePtAddress(
  chainId: number,
  splitter: string,
  verseId: bigint,
): Promise<string | null> {
  const key = `${chainId}:${splitter.toLowerCase()}:${verseId}`;
  const cached = versePtCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const pending = versePtInflight.get(key);
  if (pending) return pending;
  const promise = rpc()
    .getVersePtAddress(chainId, splitter, verseId)
    .then((result) => {
      const pt = unwrap(result);
      if (!pt || pt === ZERO_ADDRESS) return null;
      versePtCache.set(key, { value: pt, expiresAt: Date.now() + VERSE_PT_TTL_MS });
      return pt;
    })
    .finally(() => {
      if (versePtInflight.get(key) === promise) versePtInflight.delete(key);
    });
  versePtInflight.set(key, promise);
  return promise;
}

// Seed namespace carries a schema version: a 0n leg means an honestly empty pool, never a
// failed read — seed files written under an incompatible schema are deliberately orphaned
// (one background cold fetch per key) instead of being re-read. Read/write/invalidate must
// switch together.
export const CONFIG_SEED_NS = 'adapter-config-v2';

function dropConfigKeys(matches: (key: string) => boolean): void {
  for (const key of configCache.keys()) {
    if (!matches(key)) continue;
    configCache.delete(key);
  }
  // Seeds survive restarts, so the seed file holds matching keys this process's Map never
  // materialized (nothing read here since the last boot). Run the same predicate over the
  // disk keyspace directly — Map-borrowed deletion would leave those seeds in place and a
  // later cold start would serve the pre-write value.
  deleteSeedsMatching(CONFIG_SEED_NS, matches);
}

/** uAsset supply totals sit on the existing 30 s config tier (spec §3.4 asks ~60 s), so home
 *  renders do not re-issue three multicalls each time. Exported for tests to start cold. */
const HOME_SUPPLY_KEY = 'home-uasset-supplies';

export function clearHomeMetricsCache(): void {
  dropConfigKeys((key) => key === HOME_SUPPLY_KEY);
}

/** Config keys admitted to the seed file. `pending-protocol-fees-*` is per verse despite not
 *  carrying the `verse-` prefix; the prefix is kept here so both forms are pruned. The
 *  combined `participation:*` key is swept the same way — its two halves cache
 *  under `swap-reserves:*` / `stake-registry:*`, so a leftover seed would never be read. */
function isPersistableConfigKey(key: string): boolean {
  return (
    !key.startsWith('verse-') &&
    !key.startsWith('pending-protocol-fees-') &&
    !key.startsWith('participation:')
  );
}

/** Shared 30-second config cache (null/[value expired] never serve as fresh). Exported so the
 *  server-side registration-spread reader uses the same tier and `invalidateVerseConfig` sweep
 *  instead of maintaining a parallel cache. */
export function cachedConfig<T>(key: string, run: () => Promise<T | null>): Promise<T | null> {
  return cachedSwr<ConfigEntry, T | null>({
    cache: configCache,
    key,
    ttlMs: CONFIG_TTL_MS,
    staleWaitMaxMs: CONFIG_STALE_WAIT_MAX_MS,
    now: () => Date.now(),
    create: () => ({ at: 0, value: undefined, inflight: null, lastFailedAt: null }),
    loadSeed: (entry) => {
      if (!isPersistableConfigKey(key)) return;
      // cold process (fresh boot or restart): seed the last ok value from disk (null seeds are skipped —
      // a degraded read must not stick across restarts)
      const seed = readSeed<T | null>(CONFIG_SEED_NS, key, CONFIG_TTL_MS * 2);
      if (seed?.value != null) {
        entry.value = seed.value;
        // Keep the seed's settle time so the 2× stale gate below applies to a restart value
        // instead of treating it as "no timestamp" (which returned it blind forever).
        entry.at = seed.at;
      }
    },
    hasValue: (entry) => entry.value !== undefined,
    valueOf: (entry) => entry.value as T | null,
    run,
    onValue: (entry, value) => {
      entry.inflight = null;
      entry.lastFailedAt = null;
      entry.value = value;
      entry.at = value == null ? 0 : Date.now();
      // Per-verse keys are not persisted: the seed file rewrites its whole namespace per
      // write, and one JSON rewrite per verse read is unbounded at the million-verse target.
      // Chain-config/list seeds (create config, thresholds, home supplies) still persist;
      // the predicate also prunes `pending-protocol-fees-*` keys in the same rewrite.
      if (value != null && isPersistableConfigKey(key)) {
        writeSeed(CONFIG_SEED_NS, key, entry.at, value, {
          maxAgeMs: CONFIG_TTL_MS * 2,
          maxEntries: CONFIG_SEED_MAX_ENTRIES,
          keep: isPersistableConfigKey,
        });
      }
    },
    onReject: (entry) => {
      // config-read failures degrade to null (§9) and expire immediately for a retry
      entry.inflight = null;
      entry.at = 0;
      entry.lastFailedAt = Date.now();
      return null;
    },
    // Past 2× the last value is not returned blind: wait for the refreshing read,
    // bounded, then fall back to it when the refresh fails (degradation keeps the page).
    preferRefreshed: (value, settled) => (value ?? settled) as T | null,
  });
}

/** uAsset address -> symbol via the deployment contract tables (UAsset.<SYM> keys). Unknown
 *  addresses resolve to null — never to a known symbol: a known-symbol sentinel would ride
 *  that symbol's real price sample (getAssetUsdPrice) and fabricate USD values downstream.
 *  null degrades every raise-asset slot instead (caps/labels hide, lookups fail closed). */
let uAssetSymbolMap: Map<string, string> | null = null;
const chainNameCache = new Map<number, string>();

function getUAssetSymbolMap(): Map<string, string> {
  if (uAssetSymbolMap != null) return uAssetSymbolMap;
  const map = new Map<string, string>();
  for (const chainId of TESTNETS) {
    const resolved = resolveOutrunChain(chainId);
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') continue;
    for (const [symbol, lower] of uAssetSymbolEntries(resolved.config.contracts.addresses)) {
      if (!map.has(lower)) map.set(lower, symbol);
    }
  }
  if (map.size > 0) uAssetSymbolMap = map;
  return map;
}

function uAssetSymbol(address: string): string | null {
  return getUAssetSymbolMap().get(address.toLowerCase()) ?? null;
}

function deployedContracts(chainId: number): Record<string, string> {
  const resolved = resolveOutrunChain(chainId);
  return resolved.status === 'ok' && resolved.config.contracts.status === 'deployed'
    ? resolved.config.contracts.addresses
    : {};
}

/** Raise-asset whitelist from the deployment tables (UAsset.<SYM> per chain, deduped) — the
 * create page's fund-type dropdown and submit gate (assets.length===0) stay alive onchain */
function deployedAssets(): Asset[] {
  const bySymbol = new Map<string, Asset>();
  for (const chainId of TESTNETS) {
    for (const [key, addr] of Object.entries(deployedContracts(chainId))) {
      if (!key.startsWith('UAsset.')) continue;
      const symbol = key.slice('UAsset.'.length);
      if (!bySymbol.has(symbol)) {
        bySymbol.set(symbol, {
          id: addr,
          symbol,
          sourceRef: `deployments/${activeEnvironment}/${chainId}.json#${key}`,
        });
      }
    }
  }
  return [...bySymbol.values()];
}

/** Display name of a chain; the id itself when the chain does not resolve (an id outside the
 *  registry, or a deployed chain whose RPC env is unprovisioned) — never another chain's name. */
export function chainNameOf(chainId: number, env: EnvLookup = process.env): string {
  if (env === process.env) {
    const cached = chainNameCache.get(chainId);
    if (cached !== undefined) return cached;
  }
  const resolved = resolveOutrunChain(chainId, env);
  const name = resolved.status === 'ok' ? resolved.config.viemChain.name : String(chainId);
  if (env === process.env && resolved.status === 'ok') {
    chainNameCache.set(chainId, name);
  }
  return name;
}

/** Leveraged principal behind a chain's leveraged leg, for the genesis market cap. The pool
 *  is funded from normal funds + this principal (`totalGenesisFunds`), never from the
 *  interest the user paid. null only when the endpoint served no `totalLeveragedDebt`
 *  (pre-fix deployment, or the participation-legs fallback): nothing leveraged borrows
 *  nothing, so that resolves to exactly 0; leveraged interest without a known principal
 *  stays unknown and the chain contributes no genesis cap. */
function leveragedDebtOf(raised: VerseSummaryView['raised']): bigint | null {
  if (raised.leveragedDebt != null) return raised.leveragedDebt;
  return raised.leveraged === 0n ? 0n : null;
}

/** Genesis market cap in USD for the row builders: the main pool is seeded with
 *  `totalGenesisFunds × 7 / 10` uAsset at `fundBasedAmount` memecoin per uAsset
 *  (MemeverseLiquidityImpl.sol:57,69-70), so FDV = (normal + leveraged principal) × 7 / 10
 *  + preorder. `totalGenesisFunds` is the genesis participation capital: normal funds plus
 *  the principal POLend lent (`getTotalLeveragedDebt` = interest × 1e18 ÷ interestRate) —
 *  not the interest, which is only the price of borrowing that principal.
 *  BigInt multiply-then-divide keeps the seeding ratio exact; preorder is added unscaled.
 *  Deployed stages are filled separately by `fillDeployedStageMetrics`; the detail getter
 *  uses `verseMarketCapUsdFromChains` so both sides agree with the rank table's per-chain
 *  formula. The price read is cached per symbol, so per-row calls here are cheap. */
async function verseMarketCapUsd(
  stage: string,
  raiseAsset: string | null,
  genesisDebtBase: bigint | null,
  preorderBase: bigint | null,
): Promise<number | null> {
  if (stage !== 'genesis' || raiseAsset == null || genesisDebtBase == null || preorderBase == null)
    return null;
  const usd = await getAssetUsdPrice(raiseAsset);
  if (usd == null) return null;
  const contribution = (genesisDebtBase * 7n) / 10n + preorderBase;
  return (Number(contribution) / E18) * usd;
}

type MarketCapChainInput = {
  chainId: number;
  verseId: bigint;
  stage: string;
  /** Local fundraising legs in uAsset base units (genesis + the leveraged principal seed the
   *  pool, preorder is added to FDV unscaled; `leveragedDebt` null = principal unknown). */
  raised: VerseSummaryView['raised'];
  memecoin: string | null;
  uAsset: string;
};

type ChainMarketData = {
  prices: Map<string, { token0: string; token1: string; sqrtPriceX96: bigint }> | null;
  stats: Map<string, { decimals: number; totalSupply: bigint }> | null;
  statsComplete: boolean;
};

/**
 * Per-render memo of the token-stats half of the market data: unlike the pool prices beside it
 * (graph cache), this is a raw multicall, and one render loads the same verse through several
 * `getVerse` slots (generateMetadata and the page body spell the call differently). Keyed on
 * chain + sorted tokens — React's `cache` keys primitives only.
 */
const readTokenStats = cache((chainId: number, tokens: string) =>
  rpc()
    .getTokenStats(chainId, tokens === '' ? [] : tokens.split(','))
    .then(unwrap),
);

/** Per-chain market reads for a set of chains, batched: one Graph price read and one RPC token
 *  stats read per chain, however many verses share that chain. Deployed chains only — genesis
 *  and refund contributions need no reads. */
async function loadChainMarketData(
  chains: readonly MarketCapChainInput[],
): Promise<Map<number, ChainMarketData>> {
  const idsByChain = new Map<number, Set<bigint>>();
  const tokensByChain = new Map<number, Set<string>>();
  for (const chain of chains) {
    if (chain.stage !== 'locked' && chain.stage !== 'unlocked') continue;
    if (chain.memecoin == null) continue;
    const ids = idsByChain.get(chain.chainId) ?? new Set<bigint>();
    ids.add(chain.verseId);
    idsByChain.set(chain.chainId, ids);
    const tokens = tokensByChain.get(chain.chainId) ?? new Set<string>();
    tokens.add(chain.memecoin.toLowerCase());
    tokens.add(chain.uAsset.toLowerCase());
    tokensByChain.set(chain.chainId, tokens);
  }
  const data = new Map<number, ChainMarketData>();
  await Promise.all(
    [...idsByChain].map(async ([chainId, ids]) => {
      const expectedTokens = [...(tokensByChain.get(chainId) ?? [])].sort();
      const [prices, stats] = await Promise.all([
        graph()
          .getVersePoolPrices(chainId, [...ids])
          .then(unwrap),
        readTokenStats(chainId, expectedTokens.join(',')),
      ]);
      const statsComplete = stats != null && expectedTokens.every((token) => stats.has(token));
      data.set(chainId, { prices, stats, statsComplete });
    }),
  );
  return data;
}

/** One chain's contribution in uAsset base units, purely from loaded data.
 *  genesis = (normal + leveraged principal) × 7 / 10 + preorder (the main pool is seeded
 *  with 70% of totalGenesisFunds — normal funds + the principal POLend lent — at
 *  fundBasedAmount memecoin per uAsset, so FDV = 0.7 × funds + preorder);
 *  locked/unlocked = local supply × local main-pool price; refund = 0.
 *  null = this chain's contribution is unknown (missing price/supply, or a leveraged
 *  principal the endpoint does not carry); the caller skips it and sums the readable
 *  chains — the interest paid never stands in for the principal the pool receives. */
function chainMarketCapContribution(
  chain: MarketCapChainInput,
  data: Map<number, ChainMarketData>,
): number | null {
  if (chain.stage === 'genesis') {
    const debt = leveragedDebtOf(chain.raised);
    if (debt == null) return null;
    const seeded = (chain.raised.genesis + debt) * 7n;
    return Number(seeded / 10n + chain.raised.preorder) / E18;
  }
  if (chain.stage === 'refund') return 0;
  if (chain.memecoin == null) return null;
  const chainData = data.get(chain.chainId);
  if (!chainData?.prices || !chainData.stats) return null;
  const memecoinStats = chainData.stats.get(chain.memecoin.toLowerCase());
  const uAssetStats = chainData.stats.get(chain.uAsset.toLowerCase());
  if (!memecoinStats || !uAssetStats) return null;
  const price = mainPoolPrice(
    chainData.prices.get(String(chain.verseId)) ?? null,
    chain.memecoin,
    chain.uAsset,
    memecoinStats.decimals,
    uAssetStats.decimals,
  );
  if (price == null) return null;
  return price * (Number(memecoinStats.totalSupply) / 10 ** memecoinStats.decimals);
}

/** Sum of readable chain contributions in uAsset base units; null only when no chain answered
 *  with a computable contribution. A 0 contribution (refund chain) still counts as readable. */
function sumReadableMarketCapUasset(
  chains: readonly MarketCapChainInput[],
  data: Map<number, ChainMarketData>,
): number | null {
  let totalUasset = 0;
  let readable = 0;
  for (const chain of chains) {
    const contribution = chainMarketCapContribution(chain, data);
    if (contribution == null) continue;
    totalUasset += contribution;
    readable += 1;
  }
  return readable > 0 ? totalUasset : null;
}

/** Verse-wide market cap in USD with the rank table's per-chain formula (spec §3.2):
 *  genesis chain = (normal + leveraged principal) × 7 / 10 + preorder; locked/unlocked chain
 *  = local memecoin supply × local main-pool price; refund chain = 0. Contributions are summed
 *  in uAsset and priced once. A chain whose read failed (or whose leveraged principal is
 *  unknown) is skipped — the cap is the sum over the readable chains; null only when no
 *  chain answered with a computable contribution (never a fabricated 0). */
async function verseMarketCapUsdFromChains(
  chains: readonly MarketCapChainInput[],
  raiseAsset: string | null,
): Promise<number | null> {
  if (raiseAsset == null || chains.length === 0) return null;
  const usd = await getAssetUsdPrice(raiseAsset);
  if (usd == null) return null;
  const data = await loadChainMarketData(chains);
  const totalUasset = sumReadableMarketCapUasset(chains, data);
  return totalUasset == null ? null : totalUasset * usd;
}

/** One sibling chain's sidecar for a page window (see `VerseRaisedSums`). */
type VerseSiblingSidecar = {
  chainId: number;
  sums: Map<string, VerseSummaryView['raised']> | null;
  participants: Map<string, number> | null;
  stages: Map<string, VerseSummaryView['stage']> | null;
  present: Map<string, string | null> | null;
  /** That chain's governor per verse (only the governance chain's row carries a deployed
   *  governor; the treasury read uses it instead of the viewed chain's zero row). */
  governors?: Map<string, string | null> | null;
  /** That chain's uAsset token address per verse — the token to read on the governance chain. */
  uAssets?: Map<string, string> | null;
};

/** The `size` axis ranks the raise's USD value (same axis as the rank table's cross-asset
 *  merge): uAsset sums of different raise assets are only comparable priced. An unpriced or
 *  unresolved asset — or a row whose raw size has not been computed — leaves the key null
 *  and the size sort sinks those rows. */
function createRequestPriceLookup(): (asset: string) => Promise<number | null> {
  const memo = new Map<string, Promise<number | null>>();
  return (asset: string) => {
    let pending = memo.get(asset);
    if (!pending) {
      pending = getAssetUsdPrice(asset);
      memo.set(asset, pending);
    }
    return pending;
  };
}

export async function applySizeUsdKey(
  rows: Verse[],
  priceOf: (asset: string) => Promise<number | null>,
): Promise<boolean> {
  let complete = true;
  for (const asset of new Set(rows.map((row) => row.raiseAsset))) {
    if (asset == null) continue;
    const usd = await priceOf(asset);
    if (usd == null) {
      if (hasConfiguredUsdFeed(asset)) complete = false;
      continue;
    }
    for (const row of rows) {
      if (row.raiseAsset === asset && row.participationSize != null)
        row.participationSizeUsd = row.participationSize * usd;
    }
  }
  return complete;
}

/** Fill `marketCapUsd` for one page window with the detail page's per-chain derivation, batched
 *  by chain: at most one price read and one token-stats read per chain for the whole window.
 *  A chain whose read failed is skipped — the row shows the readable chains' sum; it stays
 *  null only when no chain answered. Called only on a derived-list cache miss, so a cached
 *  page issues zero reads. */
async function fillPageMarketCaps(
  views: readonly VerseSummaryView[],
  siblings: readonly VerseSiblingSidecar[],
  rows: readonly Verse[],
  priceOf: (asset: string) => Promise<number | null> = getAssetUsdPrice,
): Promise<{ data: Map<number, ChainMarketData>; complete: boolean }> {
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const plans: Array<{
    row: Verse;
    chains: MarketCapChainInput[];
    raiseAsset: string;
  }> = [];
  for (const view of views) {
    const row = rowById.get(String(view.verseId));
    if (!row) continue;
    const id = String(view.verseId);
    const raiseAsset = uAssetSymbol(view.uAsset);
    if (raiseAsset == null) continue;
    const chains: MarketCapChainInput[] = [
      {
        chainId: view.chainId,
        verseId: view.verseId,
        stage: view.stage,
        raised: view.raised,
        memecoin: view.memecoin,
        uAsset: view.uAsset,
      },
    ];
    for (const sibling of siblings) {
      if (sibling.present?.has(id) !== true) continue;
      const stage = sibling.stages?.get(id);
      const raised = sibling.sums?.get(id);
      if (stage == null || raised == null) continue;
      chains.push({
        chainId: sibling.chainId,
        verseId: view.verseId,
        stage,
        raised,
        memecoin: sibling.present.get(id) ?? null,
        uAsset: view.uAsset,
      });
    }
    plans.push({ row, chains, raiseAsset });
  }
  if (plans.length === 0) return { data: new Map(), complete: true };
  const raiseAssets = [...new Set(plans.map((plan) => plan.raiseAsset))];
  const [data, usdEntries] = await Promise.all([
    loadChainMarketData(plans.flatMap((plan) => plan.chains)),
    Promise.all(raiseAssets.map(async (asset) => [asset, await priceOf(asset)] as const)),
  ]);
  let complete = true;
  for (const chainData of data.values()) {
    if (chainData.prices == null || !chainData.statsComplete) {
      complete = false;
      break;
    }
  }
  const usdByAsset = new Map<string, number | null>();
  for (const [asset, usd] of usdEntries) {
    usdByAsset.set(asset, usd);
    if (usd == null && hasConfiguredUsdFeed(asset)) complete = false;
  }
  for (const plan of plans) {
    const usd = usdByAsset.get(plan.raiseAsset);
    if (usd == null) continue;
    const totalUasset = sumReadableMarketCapUasset(plan.chains, data);
    if (totalUasset != null) plan.row.marketCapUsd = totalUasset * usd;
  }
  return { data, complete };
}

/** One raised leg's uAsset size: genesis + leveraged interest, 18-decimal base units to float. */
function raisedUasset(raised: { genesis: bigint; leveraged: bigint }): number {
  return Number(raised.genesis + raised.leveraged) / E18;
}

/** Build one chain-scoped row from a single chain's subgraph view. Raised/progress/participants
 * are that chain's own local genesis state — each chain settles its own genesis independently,
 * so these are never summed across chains. */
function toVerse(view: VerseSummaryView): Verse {
  const raiseAsset = uAssetSymbol(view.uAsset);
  const normalRaised = Number(view.raised.genesis) / E18;
  const leverageInterest = Number(view.raised.leveraged) / E18;
  const preorderRaised = Number(view.raised.preorder) / E18;
  // Governance chain = first registered omnichain id (registration truth); the display name
  // rides the chain table, fallback keeps the registration hub label
  const omnichainIds = view.omnichainIds.map(Number);
  const governanceChain = omnichainIds[0] ?? REGISTRATION_HUB;
  // Ranked size key: normal + leverage only. Preorder is its own capacity slot and never
  // counted as raised size. Single-chain placeholder — list assemblies overwrite it with the
  // cross-chain sum (the rank-table contract: `verse_totals.size_uasset` = Σ every landed
  // chain's legs), so db and live rungs rank one verse identically.
  const participationSize = normalRaised + leverageInterest;
  return {
    id: String(view.verseId),
    sourceRef: `subgraph:${view.chainId}`,
    name: view.name,
    symbol: view.symbol,
    stage: view.stage,
    governanceChain,
    governanceChainName: chainNameOf(governanceChain),
    // This row views view.chainId's own local state (see the function comment)
    chainId: view.chainId,
    chainName: chainNameOf(view.chainId),
    omnichainIds,
    // Filled by the callers that know the cross-chain group (chain rows / paged sidecar)
    deployedChainIds: null,
    createdAt: iso(view.registeredAt),
    participantCount: view.participantCount,
    description: view.description ?? null,
    socials: [],
    // Filled by the callers that know the cross-chain group (genesis: (normal + leveraged
    // principal) × 7/10 + preorder; deployed: supply × pool price)
    marketCapUsd: null,
    raiseAsset,
    // Threshold and its ratios are not subgraph fields: null until a caller that knows the
    // chain group reads them (list overlay / detail financials). A 0 here would claim a
    // readable "0 UUSD minimum" and a "0%" progress on an unknown base.
    minSuccessThreshold: null,
    normalRaised,
    leverageInterest,
    preorderRaised,
    participationSize,
    // Filled where the page price pass runs (participationSize × the asset's USD price)
    participationSizeUsd: null,
    // Filled by the chain-rows builder below (cross-chain totals of the same verse)
    omniRaised: participationSize,
    omniParticipantCount: view.participantCount,
    normalProgress: null,
    leverageProgress: null,
    preorderProgress: null,
    endsAt: iso(view.endTime),
    preorderCapacityRatio: null,
    leverageInterestRate: null,
    leverageDebtCap: null,
    leverageInterestRateWad: null,
    preorderCapRatioBps: null,
    preorderRemainingBase: null,
    fastGenesis: view.flashGenesis,
    unlockTimeAt: iso(view.unlockTime),
    volume24h: null,
    stakingApr: null,
    treasuryFundUsd: null,
    unlockedAt: null,
    currentPrice: null,
    change24h: null,
    memecoinAddress: view.memecoin,
    markets: [],
  };
}

/** List-path threshold overlay: the subgraph carries raised sums but no min-success threshold
 * (fundMetaDatas is per-uAsset RPC). Group views by chain+uAsset, fetch one threshold per
 * distinct asset (cached per chain+asset, degraded to null on any failure), then fill each
 * row's threshold + progress with the list-card semantics (raised / threshold * 100, unclamped).
 * Detail pages keep their full per-verse financial overlay; this is the list-card equivalent so
 * cards with real raised funds never sit at 0%. */
async function thresholdByAsset(views: VerseSummaryView[]): Promise<Map<string, number>> {
  const representative = new Map<string, { chainId: number; uAsset: string; verseId: bigint }>();
  for (const view of views) {
    const key = `${view.chainId}:${view.uAsset.toLowerCase()}`;
    if (!representative.has(key)) {
      representative.set(key, {
        chainId: view.chainId,
        uAsset: view.uAsset,
        verseId: view.verseId,
      });
    }
  }
  const entries = await Promise.all(
    [...representative.entries()].map(async ([key, rep]) =>
      cachedConfig<number>(`threshold-${rep.chainId}-${rep.uAsset.toLowerCase()}`, async () => {
        const r = unwrap(await rpc().getVerseFinancials(rep.chainId, rep.verseId, rep.uAsset));
        if (!r) return null;
        const threshold = Number(r.minTotalFund) / E18;
        return Number.isFinite(threshold) && threshold > 0 ? threshold : null;
      }).then((threshold) => ({ key, threshold })),
    ),
  );
  const out = new Map<string, number>();
  for (const { key, threshold } of entries) {
    if (threshold != null) out.set(key, threshold);
  }
  return out;
}

function withListProgress(row: Verse, threshold: number | undefined): Verse {
  if (threshold == null) return row;
  const pct = (raised: number) => (raised / threshold) * 100;
  return {
    ...row,
    minSuccessThreshold: threshold,
    normalProgress: pct(row.normalRaised),
    leverageProgress: pct(row.leverageInterest),
    preorderProgress: pct(row.preorderRaised),
  };
}

// --- shared snapshot (home + explore + every page shell) -------------------------------

// Graph views behind the last snapshot build, keyed by verse id — the detail getter needs the
// raw view (chainId/uAsset/verseId) to run the RPC financial overlay below
/** Detail views are only needed for the render that reads them; a process-lifetime map would
 *  grow with every verse ever viewed (the million-verse target). Insertion-ordered bound. */
const SNAPSHOT_VIEWS_LIMIT = 2_000;
const snapshotViews = new LruMap<string, VerseSummaryView>(SNAPSHOT_VIEWS_LIMIT);
const rememberSnapshotView = (key: string, view: VerseSummaryView): void => {
  snapshotViews.set(key, view);
};

/** Read-through LRU refresh: a hit moves the key to the newest position so frequently read
 *  detail views are evicted last. */
const readSnapshotView = (key: string) => snapshotViews.get(key);

/** Detail-view key: one selected chain view per verse+chain — the detail getters run mixed
 *  chains in one render (page chain for trade/POL, governance chain for vault/dao), so an
 *  id-only key would let concurrent getters clobber each other's view. */
function snapshotKey(verseId: string, chainId: number): string {
  return `${verseId}:${chainId}`;
}

// Per-verse landed memecoin OFT addresses, filled by getVerse's fan-out — the omnichain
// supply sum reads each landed chain's own token contract (same-lifecycle bound as
// snapshotViews so a long-lived process cannot retain every verse it ever rendered)
const landedMemecoins = new LruMap<string, Array<{ chainId: number; memecoin: Hex }>>(
  SNAPSHOT_VIEWS_LIMIT,
);

/** Omnichain supply is the readable-chain sum, like every other cross-chain slot: a leg whose
 *  read failed contributes nothing. null only when no leg is readable (an empty set included) —
 *  nothing answered must not render as a circulation of 0. */
export function sumReadableSupplies(rows: ReadonlyArray<bigint | null>): bigint | null {
  let sum: bigint | null = null;
  for (const row of rows) {
    if (row == null) continue;
    sum = (sum ?? 0n) + row;
  }
  return sum;
}

/** Omnichain memecoin supply: the OFT burns on the source chain and mints on the
 *  destination, so each chain's totalSupply() is that chain's local circulation — the
 *  global total is the sum over the landed set (readable chains only, see
 *  `sumReadableSupplies`); cached per verse, invalidated with the verse config tier. */
async function omniMemecoinSupply(
  verseId: string,
  legs: ReadonlyArray<{ chainId: number; memecoin: Hex }>,
): Promise<bigint | null> {
  if (legs.length === 0) return null;
  return cachedConfig(`verse-meme-supply-${verseId}`, async () => {
    const rows = await Promise.all(
      legs.map((leg) => rpc().getTokenTotalSupply(leg.chainId, leg.memecoin).then(unwrap)),
    );
    return sumReadableSupplies(rows);
  });
}

export type ChainVersePage = {
  rows: Verse[];
  hasMore: boolean;
  /** Chain filter options for this read. `[]` means the chain page was unavailable (the read
   *  degrades to an empty result); a successful read always carries the static testnet set, so
   *  emptiness is the availability signal callers must not read as "no rows". */
  chainIds: number[];
  /** Zero-based offset immediately after this page for derived live sorts. */
  nextOffset?: number;
  /** True when a ranked live derived sort hit the 1000-row subgraph cap and fell back to
   *  subgraph-native `createtime` ordering instead of serving a truncated partial ranking. */
  derivedFallbackToDefault?: boolean;
  /** True when this `(chainId, filter)` recently hit the 1000-row derived cap in live mode. */
  derivedSortsDisabled?: boolean;
};

export type ChainVersePageOptions = {
  /** Keyset boundary for subgraph-native sorts (createtime/endtime/unlocktime). */
  cursor?: SubgraphKeysetCursor;
  /** Anchor verse_id(s) for derived sorts so paging resists minor drift and DB->live failover. */
  anchorIds?: readonly string[];
  /** When true (ranked live path, not keyword search), a >=1000-row derived sort falls back
   *  to subgraph-native createtime instead of serving a truncated partial ranking. */
  fallbackOnDerivedCap?: boolean;
};

/** Single-build loader: one fan-out builds the chain rows and the raw views for the detail
 *  overlay — every page getter below reads from one build, never a second subgraph pull. */
async function buildChainRows(): Promise<{
  rows: Verse[];
  views: Map<string, VerseSummaryView>;
}> {
  // three per-chain subgraph round trips are independent — fan out instead of serializing
  const results = await Promise.all(TESTNETS.map((chainId) => graph().getVerseSummaries(chainId)));
  // A failed chain read is not "this chain has no verse" — every cross-chain total below
  // (raised, participants, cap) is the partial sum over the chains that answered: one
  // indexer outage never blanks an all-chain slot.
  const byVerseId = new Map<string, VerseSummaryView[]>();
  for (const result of results) {
    const list = unwrap(result);
    if (list) {
      for (const view of list) {
        const group = byVerseId.get(String(view.verseId));
        if (group) group.push(view);
        else byVerseId.set(String(view.verseId), [view]);
      }
    }
  }
  const rows: Verse[] = [];
  const views = new Map<string, VerseSummaryView>();
  // List rows need the same raised/threshold progress as detail rows (fundMetaDatas is
  // per-uAsset RPC, not a subgraph field): resolve one threshold per distinct chain+uAsset
  // across every view so cards with raised funds never render 0%.
  const flatViews = [...byVerseId.values()].flat();
  const thresholds = await thresholdByAsset(flatViews);
  // Per-verse price reads are independent and deduped per symbol by the cached feed — fan out
  // like the per-chain reads above so the per-symbol feed round trips overlap.
  const buildVerseRows = async ([id, group]: [string, VerseSummaryView[]]) => {
    const canonicalView = canonicalViewOf(group);
    const omniRaised = group.reduce((sum, view) => sum + raisedUasset(view.raised), 0);
    const omniParticipantCount = group.reduce((sum, view) => sum + view.participantCount, 0);
    // Genesis cap seed: BigInt legs so the 7/10 seeding ratio is applied multiply-then-divide,
    // with preorder added unscaled (see `verseMarketCapUsd`). Summed over the answered chains
    // whose borrowed principal is known — a chain with leveraged interest but no known
    // principal contributes nothing here, exactly as in `chainMarketCapContribution`.
    let omniGenesisDebt = 0n;
    let omniPreorder = 0n;
    for (const view of group) {
      const debt = leveragedDebtOf(view.raised);
      if (debt == null) continue;
      omniGenesisDebt += view.raised.genesis + debt;
      omniPreorder += view.raised.preorder;
    }
    // The group is exactly the set of chains whose subgraph holds this verse — the landed set.
    // The requested omnichainIds can name chains that never received the registration message.
    const deployedChainIds = group.map((view) => view.chainId);
    const marketCapUsd = await verseMarketCapUsd(
      canonicalView.stage,
      uAssetSymbol(canonicalView.uAsset),
      omniGenesisDebt,
      omniPreorder,
    );
    const groupRows: Verse[] = [];
    for (const view of group) {
      const row = withListProgress(
        {
          ...toVerse(view),
          participationSize: omniRaised,
          omniRaised,
          omniParticipantCount,
          deployedChainIds,
          marketCapUsd,
        },
        thresholds.get(`${view.chainId}:${view.uAsset.toLowerCase()}`),
      );
      groupRows.push(row);
    }
    return { id, canonicalView, groupRows };
  };
  const built = await Promise.all([...byVerseId].map(buildVerseRows));
  // Promise.all preserves input order, so rows keep the byVerseId order.
  for (const { id, canonicalView, groupRows } of built) {
    views.set(id, canonicalView);
    views.set(snapshotKey(id, canonicalView.chainId), canonicalView);
    rows.push(...groupRows);
  }
  // Merge, never replace: detail renders hold selected-chain views (snapshotKey) whose
  // lifecycle is the detail getter's own getVerse call — a list build must not drop them.
  for (const [key, view] of views) rememberSnapshotView(key, view);
  return { rows, views };
}

/** Chain-scoped verse rows: one row per (verse, registered chain). The row's local legs
 * (normalRaised/leverageInterest/preorderRaised/participantCount/progress) are that chain's own
 * genesis state; the card's all-chain slots (omniRaised/omniParticipantCount/participationSize/
 * marketCapUsd) are the landed-set sums every caller writes onto each row. The discovery browser
 * filters rows by the selected chain — no single merged row exists here because each chain
 * settles its own genesis independently. A chain whose subgraph failed contributes no rows. */
export async function getChainVerses(): Promise<Verse[]> {
  return (await buildChainRows()).rows;
}

/** Lean portfolio scan heads: only the identity/deadline fields the ledger probes consume.
 *  Avoids paying for the full list payload, threshold RPC, market caps, and snapshot writes
 *  that the discovery/home pages need. A failed chain contributes no heads (partial sum). */
export async function getPortfolioVerseHeads(): Promise<VerseHead[]> {
  const results = await Promise.all(TESTNETS.map((chainId) => graph().getVerseHeads(chainId)));
  const heads: VerseHead[] = [];
  for (const result of results) {
    const list = unwrap(result);
    if (!list) continue;
    for (const view of list) {
      heads.push({
        id: String(view.verseId),
        symbol: view.symbol,
        name: view.name,
        stage: view.stage,
        raiseAsset: uAssetSymbol(view.uAsset),
        endsAt: iso(view.endTime),
        unlockAt: iso(view.unlockTime),
        unlockedAt: null,
        execChain: executionChainId(view.chainId),
      });
    }
  }
  return heads;
}

/** Derived-sort list cache: the full filtered list must be enriched (prices, supply, volume,
 *  treasury) before it can be ordered, which is far more work than a page read. A short-lived
 *  in-process cache keeps paging and tab re-renders from repeating it; a confirmed write clears
 *  it through `clearDiscoveryListCache`. Bounded: every distinct filter/sort combination is a
 *  key, so an unbounded map would retain every discovery view a process ever served. */
const LIST_CACHE_TTL_MS = 30_000;
const DERIVED_LIST_CACHE_LIMIT = 32;
const ENRICHED_PAGES_CACHE_LIMIT = 12;
const SUBGRAPH_DERIVED_CAP = 1000;

type DerivedListCacheEntry = {
  at: number;
  capSaturated: boolean;
  sortKeyComplete: boolean;
  views: VerseSummaryView[];
  sortedRows: Verse[];
  siblings?: VerseSiblingSidecar[];
  thresholds?: Map<string, number>;
  aprStates?: Map<string, VaultAprStateView> | null;
  marketData?: Map<number, ChainMarketData>;
  hasMarketCaps: boolean;
  hasVolume: boolean;
  hasTreasury: boolean;
  hasSizeUsd: boolean;
  enrichedPages: LruMap<string, Verse[]>;
  enrichedInflight: Map<string, Promise<Verse[]>>;
};

const derivedListCache = new LruMap<string, DerivedListCacheEntry>(DERIVED_LIST_CACHE_LIMIT);
const derivedCapSaturatedAt = new LruMap<string, number>(DERIVED_LIST_CACHE_LIMIT);
const derivedListInflight = new Map<string, Promise<DerivedListCacheEntry | null>>();
let derivedListGeneration = 0;

export function clearDiscoveryListCache(): void {
  derivedListCache.clear();
  derivedCapSaturatedAt.clear();
  derivedListGeneration += 1;
  derivedListInflight.clear();
  uAssetSymbolMap = null;
  chainNameCache.clear();
}

function canonicalFilterKey(
  chainId: number,
  filter: {
    stage?: 'genesis' | 'refund' | 'locked' | 'unlocked';
    fastGenesis?: boolean;
    query?: string;
  },
): string {
  const query = (filter.query ?? '').trim();
  if (query !== '') {
    return JSON.stringify([chainId, '', filter.fastGenesis ?? null, query]);
  }
  return JSON.stringify([chainId, filter.stage ?? '', filter.fastGenesis ?? null, '']);
}

/** The adapter calls the genesis mode flag `fastGenesis`; the graph repository calls it
 *  `flashGenesis`. Map explicitly at this boundary so the Graph where-clause actually applies
 *  the mode filter, omitting absent keys to keep exact-argument callers unchanged. */
function toGraphListFilter(filter: {
  stage?: 'genesis' | 'refund' | 'locked' | 'unlocked';
  fastGenesis?: boolean;
  query?: string;
}): VerseListFilter {
  const mapped: VerseListFilter = {};
  if (filter.stage !== undefined) mapped.stage = filter.stage;
  if (filter.query !== undefined) mapped.query = filter.query;
  if (filter.fastGenesis !== undefined) mapped.flashGenesis = filter.fastGenesis;
  return mapped;
}

function isDerivedCapActive(
  chainId: number,
  filter: {
    stage?: 'genesis' | 'refund' | 'locked' | 'unlocked';
    fastGenesis?: boolean;
    query?: string;
  },
): boolean {
  const at = derivedCapSaturatedAt.get(canonicalFilterKey(chainId, filter));
  return at != null && Date.now() - at < LIST_CACHE_TTL_MS;
}

/** Sort keys the subgraph can orderBy directly; every other key sorts the full filtered list
 *  in memory (bounded 1000) so page 2+ keeps global order. */
const SUBGRAPH_ORDER_FIELDS: Record<string, 'registeredAtTimestamp' | 'endTime' | 'unlockTime'> = {
  createtime: 'registeredAtTimestamp',
  endtime: 'endTime',
  unlocktime: 'unlockTime',
};

/** 24h main-pool volume per verse, summed over the verse's landed chains. The rank table's
 *  `volume_uasset_24h` is the same all-chain sum (the rollup lane sums every chain's hourly
 *  buckets), so the live row must read each landed chain instead of the viewed one only.
 *  A chain whose read failed is skipped — the slot keeps the readable chains' sum (the same
 *  partial-sum rule as the market cap and the omni slots); a verse with no bucket in the window
 *  is a real 0 (spec §7: zero trade belongs in the volume ranking), while a verse whose landed
 *  chain never answered stays absent so the card keeps its unavailable slot. Base units are
 *  summed in BigInt and converted once by the caller: every landed chain's uAsset shares one
 *  symbol and 18 decimals by contract design (spec §3.2 单位假设). */
async function loadLandedVolumes(
  deployedViews: readonly VerseSummaryView[],
  rows: readonly Verse[],
  siblings: readonly VerseSiblingSidecar[],
  volumeSince: number,
): Promise<{ sums: Map<string, bigint>; complete: boolean }> {
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const idsByChain = new Map<number, Set<bigint>>();
  for (const view of deployedViews) {
    const id = String(view.verseId);
    const landed = rowById.get(id)?.deployedChainIds ?? [view.chainId];
    for (const landedChain of landed) {
      const stage =
        landedChain === view.chainId
          ? view.stage
          : siblings.find((entry) => entry.chainId === landedChain)?.stages?.get(id);
      if (stage !== 'locked' && stage !== 'unlocked') continue;
      const idsOnChain = idsByChain.get(landedChain) ?? new Set<bigint>();
      idsOnChain.add(view.verseId);
      idsByChain.set(landedChain, idsOnChain);
    }
  }
  const legs = await Promise.all(
    [...idsByChain].map(async ([landedChain, idsOnChain]) => ({
      ids: idsOnChain,
      volumes: unwrap(await graph().getVerseVolumes(landedChain, [...idsOnChain], volumeSince)),
    })),
  );
  const sums = new Map<string, bigint>();
  const unknown = new Set<string>();
  for (const leg of legs) {
    if (leg.volumes == null) {
      for (const id of leg.ids) unknown.add(String(id));
      continue;
    }
    for (const [id, volume] of leg.volumes) sums.set(id, (sums.get(id) ?? 0n) + volume);
  }
  const siblingUnreadable = siblings.some((entry) => entry.present == null || entry.stages == null);
  if (!siblingUnreadable) {
    for (const view of deployedViews) {
      const id = String(view.verseId);
      if (!sums.has(id) && !unknown.has(id)) sums.set(id, 0n);
    }
  }
  return { sums, complete: !siblingUnreadable && unknown.size === 0 };
}

async function fillDeployedStageMetrics(
  chainId: number,
  views: VerseSummaryView[],
  rows: Verse[],
  marketData?: ChainMarketData,
  siblings: VerseSiblingSidecar[] = [],
  scope?: { price?: boolean; volume?: boolean; treasury?: boolean },
  priceOf: (asset: string) => Promise<number | null> = getAssetUsdPrice,
): Promise<{ volumeComplete: boolean; treasuryComplete: boolean }> {
  const wantPrice = scope?.price ?? true;
  const wantVolume = scope?.volume ?? true;
  const wantTreasury = scope?.treasury ?? true;
  const deployedViews = views.filter(
    (view) => view.stage === 'locked' || view.stage === 'unlocked',
  );
  if (deployedViews.length === 0) {
    return { volumeComplete: wantVolume, treasuryComplete: wantTreasury };
  }
  const ids = deployedViews.map((view) => view.verseId);
  const nowSec = Math.floor(Date.now() / 1000);
  const volumeSince = Math.floor(nowSec / 3600) * 3600 - 24 * 60 * 60;
  const [prices, volumeResult, ownStatsResult] = await Promise.all([
    wantPrice
      ? marketData
        ? Promise.resolve(marketData.prices)
        : graph().getVersePoolPrices(chainId, ids).then(unwrap)
      : Promise.resolve(null),
    wantVolume
      ? loadLandedVolumes(deployedViews, rows, siblings, volumeSince)
      : Promise.resolve({ sums: new Map<string, bigint>(), complete: false }),
    wantPrice
      ? marketData
        ? Promise.resolve({
            stats: marketData.stats,
            complete: marketData.statsComplete,
          })
        : (() => {
            const tokens = [
              ...new Set(
                deployedViews
                  .map((view) => view.memecoin?.toLowerCase())
                  .filter((token): token is string => token != null),
              ),
            ];
            return rpc()
              .getTokenStats(chainId, tokens)
              .then(unwrap)
              .then((stats) => ({
                stats,
                complete: stats != null && tokens.every((token) => stats.has(token)),
              }));
          })()
      : Promise.resolve({ stats: null, complete: false }),
  ]);
  const usdSymbols = [...new Set(deployedViews.map((view) => uAssetSymbol(view.uAsset)))];
  const usdByAssetPromise =
    wantVolume || wantTreasury
      ? Promise.all(
          usdSymbols.map(
            async (symbol) => [symbol, symbol == null ? null : await priceOf(symbol)] as const,
          ),
        ).then((entries) => {
          const usdByAsset = new Map<string | null, number | null>();
          let usdPricesComplete = true;
          for (const [symbol, usd] of entries) {
            usdByAsset.set(symbol, usd);
            if (symbol != null && usd == null && hasConfiguredUsdFeed(symbol))
              usdPricesComplete = false;
          }
          return { usdByAsset, usdPricesComplete };
        })
      : Promise.resolve({
          usdByAsset: new Map<string | null, number | null>(),
          usdPricesComplete: true,
        });
  const volumes = volumeResult.sums;
  const ownStats = ownStatsResult.stats;
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const governanceByVerse = new Map<
    string,
    { chainId: number; governor: string; uAsset: string }
  >();
  const treasuries = new Map<string, Map<string, bigint>>();
  let treasuryReadsComplete = wantTreasury;
  if (wantTreasury) {
    if (siblings.some((entry) => entry.governors == null || entry.uAssets == null)) {
      treasuryReadsComplete = false;
    }
    for (const view of deployedViews) {
      const row = rowById.get(String(view.verseId));
      if (!row) continue;
      if (view.chainId === row.governanceChain) {
        const governor = view.governor?.toLowerCase();
        if (governor && governor !== ZERO_ADDRESS) {
          governanceByVerse.set(String(view.verseId), {
            chainId: view.chainId,
            governor,
            uAsset: view.uAsset,
          });
          continue;
        }
      }
      const sidecar = siblings.find((entry) => entry.chainId === row.governanceChain);
      const governor = sidecar?.governors?.get(row.id)?.toLowerCase();
      const uAsset = sidecar?.uAssets?.get(row.id);
      if (governor && governor !== ZERO_ADDRESS && uAsset) {
        governanceByVerse.set(row.id, {
          chainId: row.governanceChain,
          governor,
          uAsset,
        });
      }
    }
    const treasuryGroups = new Map<
      string,
      { chainId: number; token: string; owners: Set<string> }
    >();
    for (const reference of governanceByVerse.values()) {
      const token = reference.uAsset.toLowerCase();
      const key = `${reference.chainId}:${token}`;
      const group = treasuryGroups.get(key) ?? {
        chainId: reference.chainId,
        token,
        owners: new Set<string>(),
      };
      group.owners.add(reference.governor);
      treasuryGroups.set(key, group);
    }
    await Promise.all(
      [...treasuryGroups].map(async ([key, group]) => {
        const owners = [...group.owners];
        const balances = unwrap(await rpc().getBalancesOf(group.chainId, group.token, owners));
        if (balances) {
          treasuries.set(key, balances);
          if (owners.some((owner) => !balances.has(owner))) treasuryReadsComplete = false;
        } else {
          treasuryReadsComplete = false;
        }
      }),
    );
  }
  const { usdByAsset, usdPricesComplete } = await usdByAssetPromise;
  for (const view of deployedViews) {
    const row = rowById.get(String(view.verseId));
    if (!row) continue;
    const memecoin = view.memecoin?.toLowerCase() ?? null;
    const decimals = memecoin ? (ownStats?.get(memecoin)?.decimals ?? null) : null;
    const uAssetDecimals = ownStats?.get(view.uAsset.toLowerCase())?.decimals ?? 18;
    const uAssetUsd = usdByAsset.get(row.raiseAsset) ?? null;
    if (wantPrice) {
      const price = mainPoolPrice(
        prices?.get(String(view.verseId)) ?? null,
        memecoin,
        view.uAsset,
        decimals,
        uAssetDecimals,
      );
      if (price != null) row.currentPrice = price;
    }
    if (wantVolume) {
      const volume = volumes.get(String(view.verseId));
      if (volume != null && uAssetUsd != null) {
        row.volume24h = (Number(volume) / 10 ** uAssetDecimals) * uAssetUsd;
      }
    }
    if (wantTreasury) {
      const reference = governanceByVerse.get(String(view.verseId));
      const balance = reference
        ? treasuries
            .get(`${reference.chainId}:${reference.uAsset.toLowerCase()}`)
            ?.get(reference.governor)
        : null;
      if (balance != null && uAssetUsd != null) {
        row.treasuryFundUsd = (Number(balance) / 10 ** uAssetDecimals) * uAssetUsd;
      }
    }
  }
  return {
    volumeComplete: wantVolume && volumeResult.complete && usdPricesComplete,
    treasuryComplete: wantTreasury && treasuryReadsComplete && usdPricesComplete,
  };
}

/** Main-pool price in uAsset per memecoin from the latest sqrtPriceX96. Returns null when the
 *  pool row is missing, the token roles cannot be resolved, or decimals are unread. */
export function mainPoolPrice(
  price: { token0: string; token1: string; sqrtPriceX96: bigint } | null,
  memecoin: string | null,
  uAsset: string,
  memecoinDecimals: number | null,
  uAssetDecimals: number,
): number | null {
  if (!price || !memecoin || memecoinDecimals == null) return null;
  const token0 = price.token0.toLowerCase();
  const token1 = price.token1.toLowerCase();
  const quote = uAsset.toLowerCase();
  const memecoinIs0 = token0 === memecoin;
  const memecoinIs1 = token1 === memecoin;
  const quoteIs0 = token0 === quote;
  const quoteIs1 = token1 === quote;
  if (!((memecoinIs0 && quoteIs1) || (memecoinIs1 && quoteIs0))) return null;
  const sqrt = Number(price.sqrtPriceX96) / 2 ** 96;
  const raw = sqrt * sqrt; // token1 per token0, raw units
  const dec0 = memecoinIs0 ? memecoinDecimals : uAssetDecimals;
  const dec1 = memecoinIs0 ? uAssetDecimals : memecoinDecimals;
  const humanToken1PerToken0 = raw * 10 ** (dec0 - dec1);
  if (!Number.isFinite(humanToken1PerToken0) || humanToken1PerToken0 <= 0) return null;
  return memecoinIs0 ? humanToken1PerToken0 : 1 / humanToken1PerToken0;
}

export type DiscoveryChainOption = {
  chainId: number;
  /** Chain subgraph configured: false keeps the option listed but disabled (brief state.data.index-unavailable) */
  available: boolean;
};

/** Pure mapper for the chain filter options: the option set is static config, availability comes
 *  from the same resolver the subgraph reader uses, so an unindexed chain never reads as an
 *  empty result set. */
export function toDiscoveryChainOptions(
  ids: readonly number[],
  resolve: (chainId: number) => {
    status: 'ok' | 'not-configured';
    config?: { subgraphEndpoint: string | null };
  },
): DiscoveryChainOption[] {
  return ids.map((chainId) => {
    const resolved = resolve(chainId);
    return {
      chainId,
      available: resolved.status === 'ok' && (resolved.config?.subgraphEndpoint ?? null) !== null,
    };
  });
}

/** Discovery chain filter options (zero reads: static chain config + cached env resolution). */
export function getDiscoveryChainOptions(): DiscoveryChainOption[] {
  return toDiscoveryChainOptions(TESTNETS, resolveOutrunChain);
}

async function loadSiblingSidecars(
  chainId: number,
  verseIds: readonly bigint[],
): Promise<VerseSiblingSidecar[]> {
  if (verseIds.length === 0) return [];
  return Promise.all(
    TESTNETS.filter((id) => id !== chainId).map(async (sibling): Promise<VerseSiblingSidecar> => {
      const sidecar = unwrap(await graph().getRaisedSums(sibling, verseIds));
      return {
        chainId: sibling,
        sums: sidecar?.sums ?? null,
        participants: sidecar?.participants ?? null,
        stages: sidecar?.stages ?? null,
        present: sidecar?.present ?? null,
        governors: sidecar?.governors ?? null,
        uAssets: sidecar?.uAssets ?? null,
      };
    }),
  );
}

async function loadVaultAprStatesForViews(chainId: number, views: readonly VerseSummaryView[]) {
  const aprVaults = views.filter(
    (view) => view.yieldVault !== null && (view.stage === 'locked' || view.stage === 'unlocked'),
  );
  if (aprVaults.length === 0) return null;
  return graph()
    .getVaultAprStates(
      chainId,
      aprVaults.map((view) => view.yieldVault!.toLowerCase()),
    )
    .then(unwrap);
}

function applySiblingOverlay(
  chainId: number,
  view: VerseSummaryView,
  row: Verse,
  siblings: readonly VerseSiblingSidecar[],
): Verse {
  const id = String(view.verseId);
  const own = raisedUasset(view.raised);
  const omniRaised =
    own +
    siblings.reduce((sum, { sums }) => {
      const raised = sums?.get(id);
      return sum + (raised ? raisedUasset(raised) : 0);
    }, 0);
  const omniParticipantCount =
    view.participantCount +
    siblings.reduce((sum, { participants }) => sum + (participants?.get(id) ?? 0), 0);
  const deployedChainIds = TESTNETS.filter(
    (candidate) =>
      candidate === chainId ||
      siblings.some(
        (sibling) => sibling.chainId === candidate && sibling.present?.has(id) === true,
      ),
  );
  return {
    ...row,
    participationSize: omniRaised,
    omniRaised,
    omniParticipantCount,
    deployedChainIds,
  };
}

/** Vault `VaultAprStateView` row (raw 1e18 strings) -> the APR builder's float input. */
function vaultAprInputFromView(view: VaultAprStateView, nowSec: number): VaultAprState {
  return {
    nowSec,
    deployedAtSec: view.deployedAtSec,
    lastRateAtSec: view.lastRateAtSec,
    lastRate: Number(view.lastRate) / 1e18,
    startRates: {
      '7d': Number(view.startRate7d) / 1e18,
      '14d': Number(view.startRate14d) / 1e18,
      '30d': Number(view.startRate30d) / 1e18,
    },
  };
}

function applyVaultAprOverlay(
  chainId: number,
  views: readonly VerseSummaryView[],
  rows: Verse[],
  aprStates: NonNullable<DerivedListCacheEntry['aprStates']> | null,
): void {
  if (!aprStates) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const rowById = new Map(rows.map((row) => [row.id, row]));
  for (const view of views) {
    if (view.yieldVault === null || (view.stage !== 'locked' && view.stage !== 'unlocked')) {
      continue;
    }
    const state = aprStates.get(`${chainId}-${view.yieldVault.toLowerCase()}`);
    if (!state) continue;
    const apr = buildStakingAprFromVaultState(vaultAprInputFromView(state, nowSec));
    const window = apr.windows.find((entry) => entry.key === '7d');
    if (window == null) continue;
    const row = rowById.get(String(view.verseId));
    if (row) row.stakingApr = window.value * 100;
  }
}

async function loadDerivedListEntry(
  chainId: number,
  filter: {
    stage?: 'genesis' | 'refund' | 'locked' | 'unlocked';
    fastGenesis?: boolean;
    query?: string;
  },
  sort: string,
  order: 'asc' | 'desc',
  fallbackOnDerivedCap: boolean,
): Promise<DerivedListCacheEntry | null> {
  const all = unwrap(await graph().getVerseList(chainId, toGraphListFilter(filter)));
  if (!all) return null;
  if (fallbackOnDerivedCap && all.length >= SUBGRAPH_DERIVED_CAP) {
    return {
      at: Date.now(),
      capSaturated: true,
      sortKeyComplete: true,
      views: [],
      sortedRows: [],
      hasMarketCaps: false,
      hasVolume: false,
      hasTreasury: false,
      hasSizeUsd: false,
      enrichedPages: new LruMap(ENRICHED_PAGES_CACHE_LIMIT),
      enrichedInflight: new Map(),
    };
  }
  const priceOf = createRequestPriceLookup();
  const verseIds = all.map((view) => view.verseId);
  const needSiblings =
    sort === 'size' ||
    sort === 'participants' ||
    sort === 'marketcap' ||
    sort === 'volume' ||
    sort === 'treasury';
  const needThresholds = sort === 'progress';
  const needApr = sort === 'stakingapr';
  const [siblings, thresholds, aprStates] = await Promise.all([
    needSiblings ? loadSiblingSidecars(chainId, verseIds) : Promise.resolve(undefined),
    needThresholds ? thresholdByAsset(all) : Promise.resolve(undefined),
    needApr ? loadVaultAprStatesForViews(chainId, all) : Promise.resolve(undefined),
  ]);
  const rows = all.map((view) => {
    let row: Verse = { ...toVerse(view), marketCapUsd: null };
    if (siblings) row = applySiblingOverlay(chainId, view, row, siblings);
    if (thresholds) {
      row = withListProgress(row, thresholds.get(`${view.chainId}:${view.uAsset.toLowerCase()}`));
    }
    return row;
  });
  if (aprStates !== undefined) applyVaultAprOverlay(chainId, all, rows, aprStates);
  let marketData: Map<number, ChainMarketData> | undefined;
  let hasMarketCaps = false;
  let hasVolume = false;
  let hasTreasury = false;
  let hasSizeUsd = false;
  if (sort === 'size') {
    hasSizeUsd = await applySizeUsdKey(rows, priceOf);
  } else if (sort === 'marketcap') {
    const capResult = await fillPageMarketCaps(all, siblings ?? [], rows, priceOf);
    marketData = capResult.data;
    hasMarketCaps = capResult.complete;
  } else if (sort === 'volume') {
    const metrics = await fillDeployedStageMetrics(
      chainId,
      all,
      rows,
      undefined,
      siblings ?? [],
      { price: false, volume: true, treasury: false },
      priceOf,
    );
    hasVolume = metrics.volumeComplete;
  } else if (sort === 'treasury') {
    const metrics = await fillDeployedStageMetrics(
      chainId,
      all,
      rows,
      undefined,
      siblings ?? [],
      { price: false, volume: false, treasury: true },
      priceOf,
    );
    hasTreasury = metrics.treasuryComplete;
  }
  const siblingsComplete =
    siblings !== undefined &&
    siblings.every((entry) => entry.present != null && entry.stages != null);
  const requiredThresholdKeys = new Set(
    all
      .filter((view) => view.stage === 'genesis')
      .map((view) => `${view.chainId}:${view.uAsset.toLowerCase()}`),
  );
  const thresholdsComplete =
    thresholds !== undefined && [...requiredThresholdKeys].every((key) => thresholds.has(key));
  const hasDeployedVault = all.some(
    (view) => view.yieldVault !== null && (view.stage === 'locked' || view.stage === 'unlocked'),
  );
  const aprComplete = aprStates !== undefined && (aprStates !== null || !hasDeployedVault);
  const sortKeyComplete =
    sort === 'size'
      ? hasSizeUsd && siblingsComplete
      : sort === 'participants'
        ? siblingsComplete
        : sort === 'progress'
          ? thresholdsComplete
          : sort === 'marketcap'
            ? hasMarketCaps && siblingsComplete
            : sort === 'volume'
              ? hasVolume && siblingsComplete
              : sort === 'treasury'
                ? hasTreasury && siblingsComplete
                : sort === 'stakingapr'
                  ? aprComplete
                  : true;
  const pairs = all.map((view, index) => ({ view, row: rows[index]! }));
  pairs.sort((left, right) => compareVerses(left.row, right.row, sort, order));
  return {
    at: Date.now(),
    capSaturated: false,
    sortKeyComplete,
    views: pairs.map((pair) => pair.view),
    sortedRows: pairs.map((pair) => pair.row),
    siblings,
    thresholds: thresholdsComplete ? thresholds : undefined,
    aprStates: aprComplete ? aprStates : undefined,
    marketData: hasMarketCaps ? marketData : undefined,
    hasMarketCaps,
    hasVolume,
    hasTreasury,
    hasSizeUsd,
    enrichedPages: new LruMap(ENRICHED_PAGES_CACHE_LIMIT),
    enrichedInflight: new Map(),
  };
}

/** One discovery page on one chain: the paged subgraph read keeps server memory and the RSC
 *  payload bounded at any verse volume; the sidecar covers only the page's verses. */
export async function getChainVersePage(
  chainId: number,
  filter: {
    stage?: 'genesis' | 'refund' | 'locked' | 'unlocked';
    fastGenesis?: boolean;
    query?: string;
  },
  first: number,
  skip: number,
  sort = 'createtime',
  order: 'asc' | 'desc' = 'desc',
  options?: ChainVersePageOptions,
): Promise<ChainVersePage> {
  if (chainId === 0) return { rows: [], hasMore: false, chainIds: [...TESTNETS] };
  const subgraphField = SUBGRAPH_ORDER_FIELDS[sort];
  if (subgraphField) {
    const listOrder = options?.cursor
      ? { field: subgraphField, direction: order, cursor: options.cursor }
      : { field: subgraphField, direction: order };
    const page = await graph().getVersePage(
      chainId,
      toGraphListFilter(filter),
      first,
      skip,
      listOrder,
    );
    const list = unwrap(page);
    if (!list) return { rows: [], hasMore: false, chainIds: [] };
    const priceOf = createRequestPriceLookup();
    const verseIds = list.verses.map((view) => view.verseId);
    const [siblings, thresholds, aprStates] = await Promise.all([
      loadSiblingSidecars(chainId, verseIds),
      thresholdByAsset(list.verses),
      loadVaultAprStatesForViews(chainId, list.verses),
    ]);
    const rows = list.verses.map((view) =>
      withListProgress(
        applySiblingOverlay(chainId, view, { ...toVerse(view), marketCapUsd: null }, siblings),
        thresholds.get(`${view.chainId}:${view.uAsset.toLowerCase()}`),
      ),
    );
    applyVaultAprOverlay(chainId, list.verses, rows, aprStates);
    const pageMarketCaps = await fillPageMarketCaps(list.verses, siblings, rows, priceOf);
    await fillDeployedStageMetrics(
      chainId,
      list.verses,
      rows,
      pageMarketCaps.data.get(chainId),
      siblings,
      undefined,
      priceOf,
    );
    await applySizeUsdKey(rows, priceOf);
    const capDisabled =
      Boolean(options?.fallbackOnDerivedCap) && isDerivedCapActive(chainId, filter);
    return {
      rows,
      hasMore: list.hasMore,
      chainIds: [...TESTNETS],
      ...(capDisabled ? { derivedSortsDisabled: true } : {}),
    };
  }

  const fallbackOnDerivedCap = Boolean(options?.fallbackOnDerivedCap);
  if (fallbackOnDerivedCap && isDerivedCapActive(chainId, filter)) {
    const fallback = await getChainVersePage(chainId, filter, first, 0, 'createtime', order, {
      cursor: options?.cursor,
      fallbackOnDerivedCap: true,
    });
    return { ...fallback, derivedFallbackToDefault: true, derivedSortsDisabled: true };
  }

  const cacheKey = JSON.stringify([
    canonicalFilterKey(chainId, filter),
    sort,
    order,
    fallbackOnDerivedCap,
  ]);
  const cached = derivedListCache.get(cacheKey);
  let entry: DerivedListCacheEntry | null;
  if (cached && Date.now() - cached.at < LIST_CACHE_TTL_MS) {
    entry = cached;
  } else {
    const pending = derivedListInflight.get(cacheKey);
    if (pending) {
      entry = await pending;
    } else {
      const generation = derivedListGeneration;
      const load = loadDerivedListEntry(chainId, filter, sort, order, fallbackOnDerivedCap).then(
        (loaded) => {
          if (
            loaded &&
            (loaded.capSaturated || loaded.sortKeyComplete) &&
            generation === derivedListGeneration
          ) {
            derivedListCache.set(cacheKey, loaded);
          }
          return loaded;
        },
      );
      derivedListInflight.set(cacheKey, load);
      try {
        entry = await load;
      } finally {
        if (derivedListInflight.get(cacheKey) === load) derivedListInflight.delete(cacheKey);
      }
    }
  }
  if (!entry) return { rows: [], hasMore: false, chainIds: [] };
  if (entry.capSaturated && fallbackOnDerivedCap) {
    derivedCapSaturatedAt.set(canonicalFilterKey(chainId, filter), Date.now());
    const fallback = await getChainVersePage(chainId, filter, first, 0, 'createtime', order, {
      cursor: options?.cursor,
      fallbackOnDerivedCap: true,
    });
    return { ...fallback, derivedFallbackToDefault: true, derivedSortsDisabled: true };
  }

  let start = Math.max(0, Math.floor(skip) || 0);
  if (options?.anchorIds && options.anchorIds.length > 0) {
    let maxIndex = -1;
    for (const anchorId of options.anchorIds) {
      const index = entry.sortedRows.findIndex((row) => row.id === anchorId);
      if (index > maxIndex) maxIndex = index;
    }
    if (maxIndex >= 0) start = maxIndex + 1;
  }
  const pageSize = Math.max(1, Math.floor(first) || 1);
  const sliceKey = `${start}:${pageSize}`;
  const cachedSlice = entry.enrichedPages.get(sliceKey);
  if (cachedSlice) {
    return {
      rows: cachedSlice,
      hasMore: entry.sortedRows.length > start + cachedSlice.length,
      nextOffset: start + cachedSlice.length,
      chainIds: [...TESTNETS],
    };
  }

  const sliceViews = entry.views.slice(start, start + pageSize);
  if (sliceViews.length === 0) {
    return { rows: [], hasMore: false, nextOffset: start, chainIds: [...TESTNETS] };
  }
  let enrichedRows: Verse[];
  const pendingSlice = entry.enrichedInflight.get(sliceKey);
  if (pendingSlice) {
    enrichedRows = await pendingSlice;
  } else {
    const enrichPromise = (async (): Promise<Verse[]> => {
      const priceOf = createRequestPriceLookup();
      const sliceRows = entry.sortedRows.slice(start, start + pageSize).map((row) => ({ ...row }));
      const sliceIds = sliceViews.map((view) => view.verseId);
      const retrySiblings =
        !entry.siblings &&
        (entry.sortKeyComplete ||
          (sort !== 'participants' &&
            sort !== 'size' &&
            sort !== 'marketcap' &&
            sort !== 'volume' &&
            sort !== 'treasury'));
      const retryThresholds = !entry.thresholds && (entry.sortKeyComplete || sort !== 'progress');
      const retryApr =
        entry.aprStates === undefined && (entry.sortKeyComplete || sort !== 'stakingapr');
      const retryMarketCaps =
        !entry.hasMarketCaps && (entry.sortKeyComplete || sort !== 'marketcap');
      const retryVolume = !entry.hasVolume && (entry.sortKeyComplete || sort !== 'volume');
      const retryTreasury = !entry.hasTreasury && (entry.sortKeyComplete || sort !== 'treasury');
      const retrySizeUsd = !entry.hasSizeUsd && (entry.sortKeyComplete || sort !== 'size');
      const [siblings, thresholds, aprStates] = await Promise.all([
        entry.siblings
          ? Promise.resolve(entry.siblings)
          : retrySiblings
            ? loadSiblingSidecars(chainId, sliceIds)
            : Promise.resolve([]),
        entry.thresholds
          ? Promise.resolve(entry.thresholds)
          : retryThresholds
            ? thresholdByAsset(sliceViews)
            : Promise.resolve(new Map<string, number>()),
        entry.aprStates !== undefined
          ? Promise.resolve(entry.aprStates)
          : retryApr
            ? loadVaultAprStatesForViews(chainId, sliceViews)
            : Promise.resolve(null),
      ]);
      const built = sliceViews.map((view, index) => {
        let row = sliceRows[index]!;
        if (retrySiblings) row = applySiblingOverlay(chainId, view, row, siblings);
        if (retryThresholds) {
          row = withListProgress(
            row,
            thresholds.get(`${view.chainId}:${view.uAsset.toLowerCase()}`),
          );
        }
        return row;
      });
      if (retryApr) {
        applyVaultAprOverlay(chainId, sliceViews, built, aprStates);
      }
      let pageMarketData = entry.marketData;
      if (retryMarketCaps) {
        const capResult = await fillPageMarketCaps(sliceViews, siblings, built, priceOf);
        pageMarketData = capResult.data;
      }
      await fillDeployedStageMetrics(
        chainId,
        sliceViews,
        built,
        pageMarketData?.get(chainId),
        siblings,
        {
          volume: retryVolume,
          treasury: retryTreasury,
        },
        priceOf,
      );
      if (retrySizeUsd) {
        await applySizeUsdKey(built, priceOf);
      }
      entry.enrichedPages.set(sliceKey, built);
      return built;
    })();
    entry.enrichedInflight.set(sliceKey, enrichPromise);
    try {
      enrichedRows = await enrichPromise;
    } finally {
      if (entry.enrichedInflight.get(sliceKey) === enrichPromise) {
        entry.enrichedInflight.delete(sliceKey);
      }
    }
  }
  return {
    rows: enrichedRows,
    hasMore: entry.sortedRows.length > start + enrichedRows.length,
    nextOffset: start + enrichedRows.length,
    chainIds: [...TESTNETS],
  };
}

/**
 * Per-render memo of one verse copy. React's `cache` keys on the raw argument list, so
 * `getVerse(id)`, `getVerse(id, undefined)` and `getVerse(id, chain)` are different `loadVerse`
 * slots. Deduplicate the copy across chain-scoped lookups and getVerseReadState. It depends
 * on nothing but the (normalized) id and the chain.
 */
const readVerseCopy = cache((chainId: number, id: bigint) => graph().getVerseDetail(chainId, id));

/** Why a verse id did or did not load. `absent` is a positive answer — every indexed chain
 *  reported no record. `unavailable` means at least one chain read failed and none landed a
 *  copy, so whether the verse exists is unknown. */
type VerseReadState = 'present' | 'absent' | 'unavailable';

function startVerseCopies(id: bigint) {
  return new Map(TESTNETS.map((chainId) => [chainId, readVerseCopy(chainId, id)] as const));
}
type VerseCopies = ReturnType<typeof startVerseCopies>;

// All point reads are already in flight. Resolve priority in registry order, never completion
// order. Only the first landed copy defines governance, even if a faster sibling disagrees.
async function selectVerseCopy(reads: VerseCopies, chainId?: number) {
  const landed = async (cid: number) => {
    const result = await reads.get(cid);
    return result ? unwrap(result) : null;
  };
  if (chainId != null) {
    const requested = await landed(chainId);
    if (requested) return requested;
  }
  for (const cid of reads.keys()) {
    const first = await landed(cid);
    if (!first) continue;
    const governance = Number(first.omnichainIds[0] ?? REGISTRATION_HUB);
    return (await landed(governance)) ?? first;
  }
  return null;
}

async function readVerseCopies(reads: VerseCopies) {
  const details = await Promise.all(
    Array.from(reads, async ([chainId, read]) => ({ chainId, result: await read })),
  );
  // Absence is ok(null); a non-ok status is a failed read. The failed chain simply never
  // enters `landed`, so every cross-chain total below (raised, participants, cap) is the
  // partial sum over the chains that answered.
  const landed = details
    .map((entry) => ({ chainId: entry.chainId, view: unwrap(entry.result) }))
    .filter((entry): entry is { chainId: number; view: VerseSummaryView } => entry.view != null);
  // An empty landed set proves absence only when every chain answered: one failed read leaves
  // whether the id exists unknown.
  const state: VerseReadState =
    landed.length > 0
      ? 'present'
      : details.every((entry) => entry.result.status === 'ok')
        ? 'absent'
        : 'unavailable';
  return { landed, state };
}

// Do not extend a cache hit past its original TTL while an unrelated read is pending.
// Entry identity also changes on write invalidation, even if the new value is identical.
function trackConfigRead(key: string) {
  const entry = configCache.get(key);
  const at = entry?.at;
  return () =>
    entry === configCache.get(key) &&
    (!at || at === entry?.at) &&
    (!entry?.at || Date.now() - entry.at < CONFIG_TTL_MS);
}

function startVerseOverlay(view: VerseSummaryView) {
  // Stage overlay (RPC head truth, started here to overlap the sibling/fin rounds): the
  // subgraph entity trails re-indexing and re-deploys by minutes-plus, and this page's four
  // tab gates (trade/staking/claim/governance) all read the stage. One cached eth_call; a
  // failed read keeps the subgraph stage (degrade, never fabricate). Awaiting must happen
  // BEFORE the verse literal — toVerse and the market-cap stage branch both consume it.
  const stageKey = `verse-stage-${view.chainId}-${view.verseId}`;
  const finKey = `verse-fin-${view.chainId}-${view.verseId}`;
  const stagePromise = cachedConfig(stageKey, async () => {
    const result = await rpc().getVerseStage(view.chainId, view.verseId);
    return unwrap(result);
  });
  // Genesis financial params (preorder ratio / leverage rate+cap / min success) have on-chain
  // getters but no subgraph field — detail-only RPC overlay feeding the constraint UI
  // (preorder capacity meter, real-time preorder cap, leverage preview, success threshold);
  // config-like reads ride the SWR cache (§9); a failed read leaves the null slots null.
  // Started before the verse literal: the USD market-cap sample inside that literal is an
  // independent round, so awaiting the literal first would serialize two RPC rounds.
  const finPromise = cachedConfig(finKey, async () => {
    // Same cached round: the launcher's own remaining-preorder-capacity preview is the
    // authoritative gate input (the panel must not re-derive capacity from float aggregates).
    const [r, runtime] = await Promise.all([
      rpc().getVerseFinancials(view.chainId, view.verseId, view.uAsset),
      rpc().getVerseRuntime(view.chainId, view.verseId),
    ]);
    const fin = unwrap(r);
    if (!fin) return null;
    const remaining = unwrap(runtime);
    const numeric = {
      minSuccessThreshold: Number(fin.minTotalFund) / E18,
      // interest rate is 1e18-scaled ratio, cap ratio is bps — sample units are plain ratios
      leverageInterestRate: Number(fin.interestRate) / E18,
      leverageDebtCap: Number(fin.debtCap) / E18,
      preorderCapacityRatio: Number(fin.preorderCapRatioBps) / 1e4,
    };
    // Parse, don't assert: a decode-shape drift upstream yields undefined -> NaN here; gate
    // the NUMERIC slots only (the exact wad strings below are not numbers) so a malformed
    // read degrades to the null slots (never written to the disk seed) instead of leaking NaN
    if (!Object.values(numeric).every(Number.isFinite)) return null;
    return {
      ...numeric,
      // Exact raw params for the panel's bigint math (strings stay RSC-serializable)
      leverageInterestRateWad: fin.interestRate.toString(),
      preorderCapRatioBps: Number(fin.preorderCapRatioBps),
      preorderRemainingBase:
        remaining != null ? remaining.remainingPreorderCapacity.toString() : null,
    };
  });
  const stageCurrent = trackConfigRead(stageKey);
  const finCurrent = trackConfigRead(finKey);
  return { view, stagePromise, finPromise, current: () => stageCurrent() && finCurrent() };
}

async function loadVerse(
  verseId: string,
  chainId?: number,
  projection: 'full' | 'page' = 'full',
  onCanonical?: (view: { verseId: bigint; omnichainIds: readonly bigint[] }) => void,
): Promise<Verse | null> {
  // A miss stays null for every getter that merely skips a missing row. The one consumer that
  // would present a miss as "not found" (the detail route) asks getVerseReadState first: a
  // failed read on every chain is an unknown, not an absent verse.
  const id = verseIdFromDetail(verseId);
  if (id == null) return null;
  const reads = startVerseCopies(id);
  const overlayPromise = selectVerseCopy(reads, chainId).then(
    (selected) => selected && startVerseOverlay(selected),
  );
  // Report the selected view as soon as the overlay starts — a sibling Graph read may still
  // be pending, and the SSR registration spread only needs this view's chain set.
  let reported = false;
  const report = (selected: { verseId: bigint; omnichainIds: readonly bigint[] }) => {
    if (reported) return;
    reported = true;
    onCanonical?.(selected);
  };
  void overlayPromise.then((overlay) => {
    if (overlay?.current()) report(overlay.view);
  });
  const [copies, overlay] = await Promise.all([readVerseCopies(reads), overlayPromise]);
  if (!overlay) return null;
  const found = copies.landed;
  let currentOverlay = overlay.current() ? overlay : startVerseOverlay(overlay.view);
  const view = currentOverlay.view;
  if (currentOverlay !== overlay) report(view);
  // Omni sidecar for the detail facts row (the same id on the sibling chains)
  const siblings = await Promise.all(
    found.filter((entry) => entry.chainId !== view.chainId).map(async (entry) => entry.view.raised),
  );
  const own = raisedUasset(view.raised);
  const omniRaised = own + siblings.reduce((sum, raised) => sum + raisedUasset(raised), 0);
  // Per-chain rows power the wallet-chain-following displays (meters, panel aggregates) —
  // found already holds every landed chain's copy, so this adds no round trip. The omni
  // participant count sums per-chain distinct counts (cross-chain dedup needs an identity the
  // contracts do not carry — same stance as the home metrics).
  const chainAggregates: Record<string, VerseChainAggregates> = {};
  for (const entry of found) {
    chainAggregates[String(entry.chainId)] = {
      normalRaised: Number(entry.view.raised.genesis) / E18,
      leverageInterest: Number(entry.view.raised.leveraged) / E18,
      preorderRaised: Number(entry.view.raised.preorder) / E18,
      participantCount: entry.view.participantCount,
    };
  }
  // Re-verify the overlay after its slowest reads settle: a write invalidating the verse
  // config while stage/fin/market-cap reads were in flight must not leak pre-write values
  // into this render. One restart pass bounds the loop (a write storm still snapshots).
  for (let pass = 0; ; pass++) {
    const rpcStage = await currentOverlay.stagePromise;
    const stageView =
      rpcStage != null && rpcStage !== view.stage ? { ...view, stage: rpcStage } : view;
    // Same per-chain derivation as the discovery card (rank table `market_cap_uasset`):
    // each landed chain contributes by its own stage, then the uAsset sum is priced once.
    // The settled desk uses trade.tokenStats.marketCap, not the genesis facts row.
    // Decide after the live stage overlay, including when the subgraph still says genesis.
    const desk = stageView.stage === 'locked' || stageView.stage === 'unlocked';
    const marketCapUsd =
      projection === 'page' && desk
        ? null
        : await verseMarketCapUsdFromChains(
            found.map((entry) => ({
              chainId: entry.chainId,
              verseId: entry.view.verseId,
              stage: entry.chainId === view.chainId ? stageView.stage : entry.view.stage,
              raised: entry.view.raised,
              memecoin: entry.view.memecoin,
              uAsset: entry.view.uAsset,
            })),
            uAssetSymbol(stageView.uAsset),
          );
    const verse: Verse = {
      ...toVerse(stageView),
      participationSize: omniRaised,
      omniRaised,
      omniParticipantCount: found.reduce((sum, entry) => sum + entry.view.participantCount, 0),
      deployedChainIds: found.map((entry) => entry.chainId).sort((a, b) => a - b),
      chainAggregates,
      marketCapUsd,
    };
    // Store every landed chain's view from the same fan-out: governance-scoped getters run on a
    // different chain than the page's trade/POL getters and must not trigger a second loadVerse.
    for (const entry of found) {
      rememberSnapshotView(
        snapshotKey(verse.id, entry.chainId),
        entry.chainId === view.chainId ? stageView : entry.view,
      );
    }
    landedMemecoins.set(
      verse.id,
      found.flatMap((entry) =>
        entry.view.memecoin
          ? [{ chainId: entry.chainId, memecoin: entry.view.memecoin as Hex }]
          : [],
      ),
    );
    const fin = await currentOverlay.finPromise;
    if (pass === 0 && !currentOverlay.current()) {
      currentOverlay = startVerseOverlay(view);
      continue;
    }
    if (!fin) return verse;
    // A zero threshold carries no ratio (the contract has none configured, or the read came
    // back empty): every percent slot stays null instead of claiming "0 UUSD minimum / 0%".
    const threshold = fin.minSuccessThreshold > 0 ? fin.minSuccessThreshold : null;
    // Progress bars: each raised pool vs the min success threshold, percent, unclamped on
    // purpose — the meter clamps aria-valuenow to [0,100] and announces the true value via
    // aria-valuetext, so the reached state can be read off the raw ratio
    const pct = (raised: number) => (threshold != null ? (raised / threshold) * 100 : null);
    return {
      ...verse,
      ...fin,
      minSuccessThreshold: threshold,
      normalProgress: pct(verse.normalRaised),
      leverageProgress: pct(verse.leverageInterest),
      // no threshold -> no ratio; 0 would claim "0% preorder capacity" on an unknown base
      preorderProgress: pct(verse.preorderRaised),
    };
  }
}

/** Per-request dedupe: the id-keyed detail getters below each need the verse record, so a
 *  fan-out that calls them with one argument list (the verse page) collapses into one
 *  execution per render — React.cache() keys on the raw argument list. A caller that spells
 *  the arguments differently (`getVerse(id)` vs `getVerse(id, chain)`) lands in its own slot
 *  and assembles its own row; the network reads under every slot are deduped per render by
 *  the source readers (`readVerseCopy`, `readTokenStats`) and by the process caches. */
export const getVerse = cache((verseId: string, chainId?: number) => loadVerse(verseId, chainId));

/** Detail SSR and its bound panels share this projection, never the full row's cache slot. */
export const getVerseForPage = cache(
  (
    verseId: string,
    chainId?: number,
    onCanonical?: (view: { verseId: bigint; omnichainIds: readonly bigint[] }) => void,
  ) => loadVerse(verseId, chainId, 'page', onCanonical),
);

/** The reason behind a `getVerse` miss, for a consumer that would otherwise turn the miss into
 *  a user-facing claim. The detail route renders `unavailable` as its error surface: a
 *  not-found card would say the verse does not exist while the chain is merely unreadable.
 *  Shares readVerseCopy's per-render slots with loadVerse, so asking on the miss path adds no
 *  network round. */
export const getVerseReadState = cache(async (verseId: string): Promise<VerseReadState> => {
  const id = verseIdFromDetail(verseId);
  return id == null ? 'absent' : (await readVerseCopies(startVerseCopies(id))).state;
});

// --- chains / registration --------------------------------------------------------------

export type UAssetSupplyLeg = {
  symbol: string;
  decimals: number;
  totalSupply: bigint;
};

/** Protocol-absorbed TVL (spec §3.4): Σ per chain per uAsset totalSupply × that asset's USD
 *  sample. Supplies are summed exactly per symbol (decimals aligned in BigInt) and priced
 *  once; a non-zero leg without a sample → null, never a partial sum (domain.ts:82-84).
 *  A zero-supply leg contributes exactly zero, so it needs no price. */
export function tvlUsdFromUAssetSupplies(
  legs: readonly UAssetSupplyLeg[],
  priceOf: (symbol: string) => number | null,
): number | null {
  if (legs.length === 0) return null;
  const totals = new Map<string, { units: bigint; decimals: number }>();
  for (const leg of legs) {
    if (!Number.isInteger(leg.decimals) || leg.decimals < 0 || leg.decimals > 255) return null;
    if (leg.totalSupply < 0n) return null;
    const existing = totals.get(leg.symbol);
    if (existing == null) {
      totals.set(leg.symbol, { units: leg.totalSupply, decimals: leg.decimals });
      continue;
    }
    const decimals = Math.max(existing.decimals, leg.decimals);
    totals.set(leg.symbol, {
      units:
        existing.units * 10n ** BigInt(decimals - existing.decimals) +
        leg.totalSupply * 10n ** BigInt(decimals - leg.decimals),
      decimals,
    });
  }
  let usd = 0;
  for (const [symbol, total] of totals) {
    if (total.units === 0n) continue;
    const price = priceOf(symbol);
    if (price == null) return null;
    usd += (Number(total.units) / 10 ** total.decimals) * price;
  }
  return usd;
}

/** Every configured chain's uAsset totalSupply, one multicall per chain. An unconfigured
 *  chain, a failed read, or a table address missing from the response collapses the whole set
 *  to null — a partial TVL would under-report protocol absorption with no downstream signal. */
async function uAssetSupplyLegs(): Promise<UAssetSupplyLeg[] | null> {
  return cachedConfig(HOME_SUPPLY_KEY, readUAssetSupplyLegs);
}

async function readUAssetSupplyLegs(): Promise<UAssetSupplyLeg[] | null> {
  const perChain = await Promise.all(
    TESTNETS.map(async (chainId): Promise<UAssetSupplyLeg[] | null> => {
      const resolved = resolveOutrunChain(chainId);
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null;
      const entries = Object.entries(resolved.config.contracts.addresses).filter(([key]) =>
        key.startsWith('UAsset.'),
      );
      if (entries.length === 0) return [];
      const stats = unwrap(
        await rpc().getTokenStats(
          chainId,
          entries.map(([, address]) => address),
        ),
      );
      if (!stats) return null;
      const legs: UAssetSupplyLeg[] = [];
      for (const [key, address] of entries) {
        const stat = stats.get(address.toLowerCase());
        if (!stat) return null;
        legs.push({
          symbol: key.slice('UAsset.'.length),
          decimals: stat.decimals,
          totalSupply: stat.totalSupply,
        });
      }
      return legs;
    }),
  );
  const legs: UAssetSupplyLeg[] = [];
  for (const chainLegs of perChain) {
    if (chainLegs == null) return null;
    legs.push(...chainLegs);
  }
  return legs;
}

/** Graph fallback for the economy count: per-chain deployed ids, unioned by verse id. A failed
 *  or truncated read degrades to null rather than a partial count (the DB path has no window). */
async function deployedVerseCountFromGraph(): Promise<number | null> {
  const perChain = await Promise.all(
    TESTNETS.map((chainId) => graph().getDeployedVerseIds(chainId)),
  );
  const verseIds = new Set<string>();
  for (const result of perChain) {
    const ids = unwrap(result);
    if (!ids || !ids.complete) return null;
    for (const verseId of ids.verseIds) verseIds.add(verseId);
  }
  return verseIds.size;
}

/** Home KPI band (spec §3.4). TVL is the protocol-absorbed value — Σ per chain per uAsset
 *  totalSupply × its USD sample; genesis/preorder funds and pool balances are already inside
 *  that supply, so participation totals are never added. v1 has two declared gaps (spec §3.4):
 *  the in-pool memecoin/POL inventory term, and the treasury's non-uAsset whitelist assets —
 *  the current chain set's whitelist is uAsset-only, so both are absent rather than
 *  approximated. Economies come from the derived index's COUNT(DISTINCT verse_id), with the
 *  Graph union as fallback; participantCount stays the sum of per-chain distinct counts
 *  (cross-chain identity does not exist on-chain) over the chains whose stats read answered —
 *  a failed chain contributes nothing, and null is kept only when no chain answered, so a
 *  nothing-read band never renders as a fabricated 0. */
export async function getHomeMetrics() {
  const knownSymbols = [...new Set(deployedAssets().map((asset) => asset.symbol))];
  const [indexTotals, perChain, supplies, priceEntries] = await Promise.all([
    getMetricTotals().catch(() => null),
    Promise.all(TESTNETS.map((chainId) => graph().getHomeMetrics(chainId))),
    uAssetSupplyLegs(),
    Promise.all(
      knownSymbols.map(async (symbol) => [symbol, await getAssetUsdPrice(symbol)] as const),
    ),
  ]);

  let participantCount: number | null = null;
  for (const result of perChain) {
    const metrics = unwrap(result);
    if (!metrics) continue;
    participantCount = (participantCount ?? 0) + metrics.participantCount;
  }

  const deployedVerseCount =
    indexTotals?.deployedVerseCount ?? (await deployedVerseCountFromGraph());

  let tvlUsd: number | null = null;
  if (supplies != null) {
    const priceOf = new Map(priceEntries);
    const missing = [
      ...new Set(supplies.map((leg) => leg.symbol).filter((symbol) => !priceOf.has(symbol))),
    ];
    if (missing.length > 0) {
      const extra = await Promise.all(
        missing.map(async (symbol) => [symbol, await getAssetUsdPrice(symbol)] as const),
      );
      for (const [symbol, price] of extra) priceOf.set(symbol, price);
    }
    tvlUsd = tvlUsdFromUAssetSupplies(supplies, (symbol) => priceOf.get(symbol) ?? null);
  }

  return { tvlUsd, deployedVerseCount, participantCount };
}

/** Shell account slot: the server carries no account (the connected wallet owns identity
 * client-side) */
export async function getDisplayAccount() {
  return { address: '', sourceRef: 'onchain:wallet' };
}

/** Raise-asset whitelist for the create form (deployment tables, no subgraph read) */
export async function getAssets(): Promise<Asset[]> {
  return deployedAssets();
}

/** Browser-readable public graph endpoints for the given chains: only an endpoint whose origin
 *  the active environment manifest explicitly allows reaches the browser (gateway URLs stay
 *  server-only and resolve to null). */
export function getBrowserGraphEndpoints(
  chainIds: readonly number[],
): Record<number, string | null> {
  const allowed = browserGraphOrigins();
  const endpoints: Record<number, string | null> = {};
  for (const chainId of chainIds) {
    const resolved = getChainConfig(chainId);
    const endpoint = resolved.status === 'ok' ? resolved.config.subgraphEndpoint : null;
    let parsed: URL | null = null;
    try {
      parsed = endpoint ? new URL(endpoint) : null;
    } catch {
      parsed = null;
    }
    endpoints[chainId] =
      parsed &&
      allowed.includes(parsed.origin) &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.search === '' &&
      parsed.hash === ''
        ? endpoint
        : null;
  }
  return endpoints;
}

export async function getChains(): Promise<ChainInfo[]> {
  return activeChainIds().map((chainId) => {
    const chain = PUBLIC_MANIFEST.chains[String(chainId)];
    const viemChain = viemChainForId(chainId);
    return {
      chainId,
      name: viemChain?.name ?? String(chainId),
      env: chain?.environment ?? activeEnvironment,
      nativeSymbol: viemChain?.nativeCurrency.symbol ?? '',
      sourceRef: 'lib/web3/environment.ts',
    };
  });
}

export async function getCreateConfig(): Promise<CreateConfig | null> {
  return cachedConfig('create-config', async () => {
    const preview = unwrap(await rpc().getRegistrationPreview('PROBE'));
    if (!preview) return null;
    return {
      minDurationDays: preview.minDurationDays,
      maxDurationDays: preview.maxDurationDays,
      lockupDays: preview.lockupDays,
      // cross-chain fees are live quoteSend reads on the client submit path (execution-reads), not config
      sourceRef: `rpc:${preview.hubChainId}:MemeverseRegistrationCenter`,
    };
  });
}

/** Symbol occupancy has no enumerable on-chain source: `symbolRegistry` is a mapping
 *  (MemeverseRegistrationCenterUpgradeable.sol:55) and occupancy is the per-candidate,
 *  time-relative `previewRegistration(symbol)` view at :112-118, so it can only be answered for
 *  the symbol the user is typing. The create form probes it on the client — debounced while
 *  typing and again at submit, where a false verdict fails the send closed instead of letting
 *  registration() revert with SymbolNotUnlock.
 *  This getter exists to keep the repository contract's shape; it always returns the empty set
 *  and MUST NOT be read as "no symbol is occupied" — the authoritative answer is the client
 *  probe, never this list. */
export async function getOccupiedSymbols(): Promise<string[]> {
  return [];
}

/** PSM face-value reserve for a raise asset. Chain-independent by construction —
 *  `psmReserveAsset` resolves the pair from the deployment tables in TESTNETS order and
 *  ignores the execution chain. Cached apart from the stake registry so the trade desk,
 *  which consumes only this half for its swap panel, does not pay the per-execution-chain
 *  stake-source read. Config-tier (low churn, accountless): 30s TTL + disk seed. */
export async function getSwapReserves(raiseAssetSymbol: string | null): Promise<Asset[]> {
  if (raiseAssetSymbol == null) return [];
  const reserves = await cachedConfig(`swap-reserves:${raiseAssetSymbol}`, async () => {
    const reserve = await psmReserveAsset(raiseAssetSymbol);
    return reserve ? [reserve] : [];
  });
  return reserves ?? [];
}

/** Staking-path source registry for one execution chain — SP instances differ per chain
 *  (slisBNB is BSC-only), so this half's cache key carries the chain while the reserve half's
 *  does not. Hidden on a chain without them; the registry is chain-read, never faked. */
async function readStakeRegistry(
  raiseAssetSymbol: string,
  execChainId?: number,
): Promise<YieldSource[]> {
  const stakeChain = TESTNETS.includes(execChainId ?? -1) ? (execChainId as number) : null;
  const uAssetAddress =
    stakeChain != null ? deployedContracts(stakeChain)[`UAsset.${raiseAssetSymbol}`] : undefined;
  if (stakeChain == null || uAssetAddress == null) return [];
  const stakeSources = unwrap(await rpc().getStakeSources(stakeChain, uAssetAddress)) ?? [];
  return stakeSources.map((source) => ({
    id: source.sp,
    sourceRef: `rpc:${stakeChain}:${source.name}`,
    // deployments instance key minus the contract prefix doubles as the yield-source label —
    // the brand name has no chain source
    name: source.name.replace(/^OutrunStakingPosition\./, ''),
    assets: source.tokens.map((token) => ({
      id: token.address,
      symbol: token.symbol,
      decimals: token.decimals,
      sourceRef: `rpc:${stakeChain}:${source.name}#${token.symbol}`,
      sp: source.sp,
      anchorValue: token.anchorValue ?? undefined,
      // Exact preview base (uAsset units per ONE whole token) for the bigint conversion.
      anchorPreviewBase: token.previewBase?.toString(),
    })),
  }));
}

export async function getParticipationOptions(
  raiseAssetSymbol: string | null,
  execChainId?: number,
): Promise<ParticipationOptions> {
  // Unknown raise asset (address outside the deployment tables) — every participation
  // route fails closed; empty options keep the panel's direct-pay toggle disabled instead
  // of borrowing a deployed family's contracts
  if (raiseAssetSymbol == null) {
    return { raiseAsset: null, reserves: [], yieldSourceRegistry: [], creditAsset: null };
  }
  // The two halves are independent reads with different scopes (the PSM pair is chain-
  // agnostic, the stake registry is per execution chain), so they cache apart and start
  // together; awaiting one before the other stacked their cold-cache rounds.
  const [reserves, yieldSourceRegistry] = await Promise.all([
    getSwapReserves(raiseAssetSymbol),
    cachedConfig(`stake-registry:${raiseAssetSymbol}:${execChainId ?? 0}`, () =>
      readStakeRegistry(raiseAssetSymbol, execChainId),
    ).then((sources) => sources ?? []),
  ]);
  return {
    raiseAsset: {
      id: `uasset:${raiseAssetSymbol}`,
      sourceRef: 'lib/web3/chains.ts',
      symbol: raiseAssetSymbol,
    },
    reserves,
    yieldSourceRegistry,
    // Deployment-table wired: the raise uAsset's paired GenesisCredit (leverage-credit direct
    // pay) — table lookup only, no network leg. Credit deployments can differ per chain (the
    // Season 1 crUUSD exists only on Ethereum Sepolia and Base Sepolia), so an execution-chain
    // scope must not fall back to another chain's token.
    creditAsset: contractAsset(`GenesisCredit.${raiseAssetSymbol}`, execChainId),
  };
}

function contractAsset(key: string, execChainId?: number): Asset | null {
  const chains = execChainId != null && TESTNETS.includes(execChainId) ? [execChainId] : TESTNETS;
  for (const chainId of chains) {
    const addr = deployedContracts(chainId)[key];
    if (addr) {
      const family = key.split('.').pop() ?? key;
      // Credit carries its own ERC20 symbol on-chain, but the UI vocabulary is the sample
      // term "SYM(Credit)" — a bare family symbol would collide with the uAsset in the
      // credit route's balance lookups (walletBalances is keyed by symbol)
      const symbol = key.startsWith('GenesisCredit.') ? `${family}(Credit)` : family;
      return {
        id: addr,
        symbol,
        sourceRef: `deployments/${activeEnvironment}/${chainId}.json#${key}`,
      };
    }
  }
  return null;
}

async function psmReserveAsset(uAssetSymbol: string): Promise<Asset | null> {
  for (const chainId of TESTNETS) {
    const psm = deployedContracts(chainId)[`OutrunPSM.${uAssetSymbol}`];
    if (!psm) continue;
    const state = unwrap(await rpc().getPsmState(chainId, psm));
    if (!state) continue;
    // Metadata piggybacks on the token-balance view (zero-address owner: symbol/decimals only)
    const rows = unwrap(
      await rpc().getTokenBalances(chainId, '0x0000000000000000000000000000000000000000', [
        state.reserve,
      ]),
    );
    const meta = rows?.[0];
    if (meta) {
      return {
        id: state.reserve,
        symbol: meta.symbol,
        decimals: meta.decimals,
        sourceRef: `rpc:${chainId}:OutrunPSM.${uAssetSymbol}`,
        // PSM mint-side fee (tin): 18-dec point value (1e18 = 100%) — the same read the faucet
        // Fee row uses; the face-value direct path deducts it before uAsset is minted.
        psmFeeIn: Number(state.tinWad) / E18,
        // Exact wad for the panel's bigint mint math (amountOut = face * (1e18-tin)/1e18).
        psmFeeInWad: state.tinWad.toString(),
      };
    }
  }
  return null;
}

// --- faucet (surface.faucet, real RPC data) ---------------------------------------------------------

// Personal values never ride the SSR path — account-scoped reads
// (balances, claim probes) moved client-side (FaucetSwapDialog reads PSM balances through the
// wallet provider; FaucetClaims already probes claim()). The server keeps only the accountless
// config read (limits/fees/headroom), fully SWR-cached (§9).
export async function getFaucet(): Promise<Faucet | null> {
  return cachedConfig('faucet-hub', async () => {
    const status = unwrap(await rpc().getFaucetStatus(REGISTRATION_HUB));
    if (!status) return null;
    const resolved = resolveOutrunChain(REGISTRATION_HUB);
    return {
      chainId: status.chainId,
      chainName: resolved.status === 'ok' ? resolved.config.viemChain.name : String(status.chainId),
      tokens: status.tokens.map((token) => ({
        symbol: token.symbol,
        name: token.name,
        dailyLimit: Number(token.dailyLimit) / E18,
        // per-user cooldown has no on-chain getter/event — slot not rendered
        cooldownRemainingMs: null,
      })),
      swap: {
        uAssetSymbol: uAssetSymbol(status.swap.uAsset),
        reserveSymbol: 'USDC',
        // PSM tin/tout are 18-dec point values (1e18 = 100%), not bps
        feeIn: Number(status.swap.tinWad) / E18,
        feeOut: Number(status.swap.toutWad) / E18,
        feeInWad: status.swap.tinWad.toString(),
        feeOutWad: status.swap.toutWad.toString(),
        headroom: Number(status.swap.headroom) / E18,
        // accountless read: always null→0 here; the connected wallet reads real balances
        // client-side (see the section comment above)
        myUAsset: status.swap.myUAsset != null ? Number(status.swap.myUAsset) / E18 : 0,
        myReserve: status.swap.myReserve != null ? Number(status.swap.myReserve) / E18 : 0,
      },
    };
  });
}

// --- referral (real registry config via RPC; per-referrer tier/split/pending read client-side) ---

// The SSR path is accountless — querying MemeverseReferralRegistry for the zero address reads
// the T1 baseline split and per-currency activity thresholds via the 30s config cache; connected
// wallets read their live per-chain tier, active referees, discount setting, and claimable pending
// rebates client-side. Unwired history KPI scalars stay null (never fabricated 0/$0).
export async function getReferral(): Promise<Referral | null> {
  const snapshot = await cachedConfig('referral-hub', async () =>
    unwrap(
      await rpc().getReferralSnapshot(
        REGISTRATION_HUB,
        '0x0000000000000000000000000000000000000000',
      ),
    ),
  );
  const ratePercent = snapshot?.ratePercent ?? null;
  const discountPercent = snapshot?.discountPercent ?? null;
  const activityThresholds = (snapshot?.pending ?? [])
    .filter((row) => row.activityThreshold > 0n)
    .map((row) => ({
      symbol: row.symbol,
      address: row.currency,
      threshold: Number(row.activityThreshold) / E18,
    }));
  return {
    referralCode: null,
    ratePercent,
    discountPercent,
    activityThresholds,
    totalEarnedUsd: null,
    pendingUsd: null,
    friendsCount: null,
    pending: [],
    transactions: [],
    friends: [],
  };
}

// --- verse detail sections ----------------------------------------------------------------

type PoolKind = 'main' | 'pol-uasset' | 'pt-uasset' | 'pt-pol';
type VerseTokenKind = 'memecoin' | 'pol' | 'pt' | 'uAsset';

/** (base, quote) token kinds per pool — the pairing bootstrap liquidity deploys at settlement:
 *  main=memecoin/uAsset, POL pool=POL/uAsset, PT pools=PT/uAsset and PT/POL. */
const POOL_SIDES: Record<PoolKind, [VerseTokenKind, VerseTokenKind]> = {
  main: ['memecoin', 'uAsset'],
  'pol-uasset': ['pol', 'uAsset'],
  'pt-uasset': ['pt', 'uAsset'],
  'pt-pol': ['pt', 'pol'],
};

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
/** Dust size for the flash-channel marginal read: near-zero size carries ~no slippage, so
 *  the fee-net out/in IS the tick price (1e6 wei of an 18-dec token = 1e-12 — sub-cent). */
const FLASH_DUST_AMOUNT = 1_000_000n;

/** Trade desk with no pool data yet (genesis/refund verse, or every composition read failed):
 *  pools empty, stats slotted — never fabricated values. */
function emptyVerseTrade(verse: Verse): VerseTrade {
  return {
    candles: [],
    fineCandles: null,
    tokenStats: {
      price: null,
      change24h: null,
      marketCap: null,
      liquidity: null,
      volume24h: null,
      holders: null,
      totalSupply: null,
      tokenAddress: verse.memecoinAddress,
    },
    pools: [],
  };
}

type VersePoolComposition = {
  chainId: number;
  tokens: Record<VerseTokenKind, Hex>;
  /** lowercased token address -> decimals (plain record: the composition rides the JSON seed) */
  decimals: Record<string, number>;
  polSupply: bigint | null;
  /** supply/amounts null = the read failed (unknown); a zero-LP pool reads exactly 0n —
   *  unknown degrades its price/TVL slot to null, empty keeps the honest 0 */
  legs: Array<{
    kind: PoolKind;
    supply: bigint | null;
    amountBase: bigint | null;
    amountQuote: bigint | null;
  }>;
  /** Fee-net POL out per 1 PT in at dust size on the PT/POL (flash) pool — the channel's
   *  MARGINAL price. The full-range reserve ratio cannot stand in: a 1:1-seeded pool keeps
   *  ratio exactly 1 whatever the tick price, which collapses the YT identity to 0. */
  flashPtPolDust: number | null;
  /** Main-pool opening-fee decay window (hook `poolLaunchTimestamp` + `defaultLaunchFeeConfig`);
   *  all four pools launch in one settlement tx, so one read covers the verse. */
  launchFeeWindow: import('./domain').LaunchFeeWindow | null;
};

/** Governance contracts (vault/governor/incentivizer) off the Verse row. The row is rewritten
 *  by the proxy deployer's settlement events (subgraph/src/governance-deploy.ts), so a
 *  zero/absent field = settlement genuinely deployed none (or a spoke-chain row, which never
 *  carries them — the DApp reads the governance-chain copy). */
function governanceContractsOf(view: VerseSummaryView): {
  vault: string | null;
  governor: string | null;
  incentivizer: string | null;
} {
  return {
    vault: view.yieldVault && view.yieldVault !== ZERO_ADDRESS ? view.yieldVault : null,
    governor: view.governor && view.governor !== ZERO_ADDRESS ? view.governor : null,
    incentivizer:
      view.incentivizer && view.incentivizer !== ZERO_ADDRESS ? view.incentivizer : null,
  };
}

/** One verse's four pool legs off the canonical chain: LP supply (hook cache) per locally
 *  computed pool id, then the full-range reserve amounts through the router quote. A pool
 *  without LP settles at zero reserves (amounts 0n) — its price/TVL slots degrade, never
 *  block the others. A failed supply/reserve read is UNKNOWN, not empty: it keeps null
 *  amounts so downstream slots hide instead of printing a fabricated $0.00. */
async function readVersePoolComposition(
  chainId: number,
  view: VerseSummaryView,
  onMetadata?: (tokens: VersePoolComposition['tokens']) => void,
): Promise<VersePoolComposition | null> {
  const contracts = deployedContracts(chainId);
  const router = contracts.MemeverseSwapRouter;
  const hook = contracts.MemeverseUniswapHook;
  const splitter = contracts.POLSplitter;
  if (!router || !hook || !splitter || !view.memecoin || !view.pol) return null;
  const pt = await cachedVersePtAddress(chainId, splitter, view.verseId);
  if (!pt) return null;
  const tokens: Record<VerseTokenKind, Hex> = {
    memecoin: view.memecoin as Hex,
    pol: view.pol as Hex,
    pt: pt as Hex,
    uAsset: view.uAsset as Hex,
  };
  // decimals ride the batched metadata read (zero-address owner: symbol/decimals only).
  // Independent reads start together: metadata, POL supply, all four LP supplies and the
  // optional flash-channel quote share the first round after the PT address; reserve amounts
  // form the only dependent round (supply -> reserve), preserving per-leg null degradation.
  const ptIsCurrency0 = tokens.pt.toLowerCase() < tokens.pol.toLowerCase();
  const metaPromise = rpc().getTokenBalances(chainId, ZERO_ADDRESS, [
    tokens.memecoin,
    tokens.pol,
    tokens.pt,
    tokens.uAsset,
  ]);
  // Memecoin totalSupply is NOT read here: the OFT splits circulation across chains, so
  // the market cap sums every landed chain's local supply (omniMemecoinSupply) instead
  const polSupplyPromise = rpc().getTokenTotalSupply(chainId, tokens.pol);
  // Flash-channel marginal price (PT→POL dust, fee-net): what the PT half actually fetches
  // at the tick — the buy-side YT price derives from it (1 − dust). Fail-soft by contract:
  // this is an OPTIONAL enrichment on top of the composition — a failed read must degrade
  // only the YT market slot to '--', never take the whole composition (and every downstream
  // pool price) down with it. The limit must sit past the tick in the swap's direction (the
  // hook reverts on a zero limit).
  const flashDustPromise = rpc()
    .getSwapQuote(
      chainId,
      hookPoolKey(tokens.pt, tokens.pol, hook as Hex),
      ptIsCurrency0,
      -FLASH_DUST_AMOUNT,
      ZERO_ADDRESS,
      ptIsCurrency0 ? MIN_SQRT_PRICE_X96 + 1n : MAX_SQRT_PRICE_X96 - 1n,
    )
    .then((result) => unwrap(result))
    .catch((error) => {
      if (process.env.NODE_ENV !== 'production') {
        console.error('[flash-dust] marginal read failed', error);
      }
      return null;
    });
  const mainPoolId = poolIdOf(hookPoolKey(tokens.memecoin, tokens.uAsset, hook as Hex));
  const launchFeeWindowPromise = (
    rpc().getPoolLaunchFeeWindow?.(chainId, hook, mainPoolId) ?? Promise.resolve(null)
  )
    .then((result) => (result ? unwrap(result) : null))
    .catch(() => null);
  const legsPromise = Promise.all(
    (Object.keys(POOL_SIDES) as PoolKind[]).map(async (kind) => {
      const [baseKind, quoteKind] = POOL_SIDES[kind];
      const base = tokens[baseKind];
      const quote = tokens[quoteKind];
      const poolId = poolIdOf(hookPoolKey(base, quote, hook as Hex));
      const supply = unwrap(await rpc().getPoolLpSupply(chainId, hook, poolId));
      // supply read failed -> unknown; supply 0 -> a genuinely empty pool
      if (supply == null) return { kind, supply: null, amountBase: null, amountQuote: null };
      if (supply <= 0n) return { kind, supply, amountBase: 0n, amountQuote: 0n };
      const amounts = unwrap(
        await rpc().getPoolReserveAmounts(chainId, router, base, quote, supply),
      );
      if (!amounts) return { kind, supply, amountBase: null, amountQuote: null };
      return { kind, supply, amountBase: amounts[0], amountQuote: amounts[1] };
    }),
  );
  const [metaRaw, polSupplyRaw, flashDust, legs, launchFeeWindow] = await Promise.all([
    metaPromise.then((result) => {
      if (unwrap(result)) onMetadata?.(tokens);
      return result;
    }),
    polSupplyPromise,
    flashDustPromise,
    legsPromise,
    launchFeeWindowPromise,
  ]);
  const meta = unwrap(metaRaw);
  if (!meta) return null;
  const decimals = Object.fromEntries(
    meta.map((row) => [row.address.toLowerCase(), row.decimals] as const),
  );
  const polSupply = unwrap(polSupplyRaw);
  const flashPtPolDust =
    flashDust != null &&
    flashDust.estimatedUserInputAmount > 0n &&
    flashDust.estimatedUserOutputAmount > 0n
      ? Number(flashDust.estimatedUserOutputAmount) / Number(flashDust.estimatedUserInputAmount)
      : null;
  return { chainId, tokens, decimals, polSupply, legs, flashPtPolDust, launchFeeWindow };
}

/** Display price of one pool from the composition legs (quote per base). Shared by the trade
 *  desk and the POL position — the reserve ratio is the pool's live price, no extra read. */
function poolPriceOf(comp: VersePoolComposition, kind: PoolKind): number | null {
  const leg = comp.legs.find((entry) => entry.kind === kind);
  if (!leg || leg.amountBase == null || leg.amountQuote == null) return null;
  const [baseKind, quoteKind] = POOL_SIDES[kind];
  const dec = (tokenKind: VerseTokenKind) =>
    comp.decimals[comp.tokens[tokenKind].toLowerCase()] ?? 18;
  return priceQuotePerBase(leg.amountBase, dec(baseKind), leg.amountQuote, dec(quoteKind));
}

/** POL-position unit price: an honestly empty pool (no LP / both sides 0) reads as 0 — the
 *  gauge shows full deviation rather than a fake mid — while a failed read is unknown, not
 *  worthless, and stays null so the gauge slots instead of printing a fabricated $0. */
function polPricePerPol(comp: VersePoolComposition, kind: PoolKind): number | null {
  const leg = comp.legs.find((entry) => entry.kind === kind);
  if (!leg || leg.amountBase == null || leg.amountQuote == null) return null;
  if (leg.amountBase <= 0n && leg.amountQuote <= 0n) return 0;
  return poolPriceOf(comp, kind);
}

/** YT market price = the Flash Swap channel's BUY-side price（不用跨池相减，也不用储备比恒等式——
 *  1:1 种子池储备比恒为 1，会把 YT 价坍缩成 0，读作「免费」）：买 1 极小 YT 的成本 = mint 1 POL、
 *  把 PT 半边按池子边际价卖回 ≈ dust POL（dust 已含费——买入方付）→ 净成本 ≈ (1 −
 *  dust) POL，× POL 的 uAsset 市价折本位。dust 缺失/PT≥1
 *  （套利态无诚实参照）→ null → '--'。 */
function flashYtPrice(ptPolDust: number | null, polUAssetPrice: number | null): number | null {
  if (ptPolDust == null || ptPolDust >= 1 || polUAssetPrice == null) return null;
  return (1 - ptPolDust) * polUAssetPrice;
}

/** 7-day LP fee APR for one pool (market fee-APR convention): fees (per-currency sums from
 *  the subgraph's windowed PoolFee events, kind=lp) valued in uAsset through each
 *  currency's own pool price, ÷ the pool's TVL in the same uAsset terms, annualized ×365/7
 *  — a ratio of two uAsset-denominated quantities, so no USD sample rides the math.
 *  Fail-closed: a currency the caller cannot price, or an unknown/zero TVL, nulls the
 *  whole figure — a partial fee sum must not dress up as APR. A landed-but-zero fee window
 *  is the honest 0, not null. Exported for the unit tests. */
export function poolFeeApr7d(input: {
  fees: Map<string, bigint>;
  /** uAsset-equivalent price per currency (lowercase address); null = unpriceable */
  priceUAsset: (currency: string) => number | null;
  /** lowercased address -> token decimals */
  decimals: (currency: string) => number;
  tvlUAsset: number | null;
}): number | null {
  const { fees, priceUAsset, decimals, tvlUAsset } = input;
  if (tvlUAsset == null || tvlUAsset <= 0) return null;
  let feeUAsset = 0;
  for (const [currency, amount] of fees) {
    const price = priceUAsset(currency);
    if (amount > 0n && price == null) return null;
    feeUAsset += (Number(amount) / 10 ** decimals(currency)) * (price ?? 0);
  }
  return (feeUAsset / tvlUAsset) * (365 / 7);
}

/** Price/TVL mapping over the raw composition. Every display value derives from the pool
 *  reserves: pool price = quote/base reserve ratio; TVL = uAsset leg at face + other leg
 *  converted through its own pool's price (PT/POL pool legs convert via the PT and POL
 *  uAsset pools). USD scale multiplies by the uAsset USD sample; an absent sample (failed
 *  feed / unresolved raise asset) nulls the $-prefixed slots — they hide, never render
 *  uAsset-unit numbers with a $ prefix. */
function buildVerseTrade(
  verse: Verse,
  comp: VersePoolComposition,
  uAssetUsd: number | null,
  omniSupply: bigint | null,
  poolFees: Map<string, Map<string, bigint>> | null = null,
  candlePage: CandlePageResult | null = null,
  candleContext?: CandleContext,
): VerseTrade {
  const legOf = (kind: PoolKind) => comp.legs.find((leg) => leg.kind === kind)!;
  const dec = (kind: VerseTokenKind) => comp.decimals[comp.tokens[kind].toLowerCase()] ?? 18;
  const priceMeme = poolPriceOf(comp, 'main');
  const pricePol = poolPriceOf(comp, 'pol-uasset');
  const pricePt = poolPriceOf(comp, 'pt-uasset');
  const uAssetEq = (kind: PoolKind): number | null => {
    const leg = legOf(kind);
    // A failed read is unknown, not an empty pool — hide the slot, never print a fake $0
    if (leg.amountBase == null || leg.amountQuote == null) return null;
    const [baseKind, quoteKind] = POOL_SIDES[kind];
    const base = Number(leg.amountBase) / 10 ** dec(baseKind);
    const quote = Number(leg.amountQuote) / 10 ** dec(quoteKind);
    // main/pol-uasset/pt-uasset price their base off their OWN pool and value the quote side
    // (uAsset) at face; pt-pol converts both sides through the PT and POL uAsset pools.
    const basePrice = kind === 'pt-pol' ? pricePt : poolPriceOf(comp, kind);
    const quotePrice = kind === 'pt-pol' ? pricePol : 1;
    // Only a zero side may read 0; a non-zero side whose conversion price is unknown leaves
    // the leg value unknown (a drained backing pool must not halve this pool's TVL).
    if ((base > 0 && basePrice == null) || (quote > 0 && quotePrice == null)) return null;
    return base * (basePrice ?? 0) + quote * (quotePrice ?? 0);
  };
  const liquidityEq = uAssetEq('main');
  // Market cap rides the OMNICHAIN supply (per-chain totalSupply summed by the caller) —
  // the OFT model splits circulation across chains, so any single chain's read understates
  const totalSupply = omniSupply != null ? Number(omniSupply) / 10 ** dec('memecoin') : null;
  const symbolOf = (kind: VerseTokenKind) =>
    kind === 'memecoin'
      ? verse.symbol
      : kind === 'pol'
        ? `POL-${verse.symbol}`
        : kind === 'pt'
          ? `PT-${verse.symbol}`
          : // unknown raise asset: the uAsset pool side renders symbol-less (slot degrade);
            // its price read is null so USD-derived stats stay null too
            (verse.raiseAsset ?? '');
  // Fee-APR context: pair key (sorted lowercase join) matching the graph reader's keying,
  // and each currency priced in uAsset through its own pool (uAsset itself at face)
  const pairKeyOf = (kind: PoolKind) => {
    const [base, quote] = POOL_SIDES[kind];
    return [comp.tokens[base], comp.tokens[quote]]
      .map((a) => a.toLowerCase())
      .sort()
      .join(':');
  };
  const priceUAssetOf = (kind: VerseTokenKind): number | null =>
    kind === 'uAsset'
      ? 1
      : kind === 'memecoin'
        ? priceMeme
        : kind === 'pol'
          ? pricePol
          : kind === 'pt'
            ? pricePt
            : null;
  const kindByAddress = new Map(
    (Object.keys(comp.tokens) as VerseTokenKind[]).map((kind) => [
      comp.tokens[kind].toLowerCase(),
      kind,
    ]),
  );
  const pools: VerseTrade['pools'] = comp.legs.map((leg) => {
    const [baseKind, quoteKind] = POOL_SIDES[leg.kind];
    const uAssetValue = uAssetEq(leg.kind);
    // 7d LP fee APR: the subgraph's windowed fee sums for THIS pool's pair; a missing pair
    // row (no fee event yet / graph degraded) leaves the slot — the graph reader only
    // creates rows for pools it discovered
    const fees = poolFees?.get(pairKeyOf(leg.kind)) ?? null;
    const apr7d =
      fees != null
        ? poolFeeApr7d({
            fees,
            priceUAsset: (currency) => {
              const kind = kindByAddress.get(currency);
              return kind != null ? priceUAssetOf(kind) : null;
            },
            decimals: (currency) => comp.decimals[currency] ?? 18,
            tvlUAsset: uAssetValue,
          })
        : null;
    return {
      id: `${verse.id}-${leg.kind}`,
      sourceRef: `rpc:${comp.chainId}:${leg.kind}`,
      verseId: verse.id,
      pool: leg.kind,
      tvl: uAssetValue != null && uAssetUsd != null ? uAssetValue * uAssetUsd : null,
      // dynamic fee is swap-context dependent; 24h volume needs the indexed PoolSwap
      // history — both stay slotted until those reads land
      feeState: 'normal',
      feeRate: null,
      volume24h: null,
      apr7d,
      lpPerQuote:
        leg.supply != null && leg.amountQuote != null
          ? lpPerQuoteUnit(leg.supply, leg.amountQuote)
          : null,
      baseSymbol: symbolOf(baseKind),
      quoteSymbol: symbolOf(quoteKind),
    };
  });
  const initialCandles = candlePage?.candles ?? [];
  const defaultGranularity = candleContext?.defaultGranularity ?? '1h';
  const isFineDefault =
    defaultGranularity === '1m' || defaultGranularity === '5m' || defaultGranularity === '15m';
  const fineCandles: FineCandles | null =
    isFineDefault && initialCandles.length > 0
      ? {
          '1m': defaultGranularity === '1m' ? initialCandles : [],
          '5m': defaultGranularity === '5m' ? initialCandles : [],
          '15m': defaultGranularity === '15m' ? initialCandles : [],
        }
      : null;
  return {
    candles: isFineDefault ? [] : initialCandles,
    fineCandles,
    ...(candleContext ? { candleContext } : {}),
    ...(comp.launchFeeWindow ? { launchFeeWindow: comp.launchFeeWindow } : {}),
    tokenStats: {
      price: priceMeme,
      change24h: null,
      marketCap:
        priceMeme != null && totalSupply != null && uAssetUsd != null
          ? priceMeme * totalSupply * uAssetUsd
          : null,
      liquidity: liquidityEq != null && uAssetUsd != null ? liquidityEq * uAssetUsd : null,
      volume24h: null,
      holders: null,
      totalSupply,
      tokenAddress: verse.memecoinAddress,
    },
    pools,
  };
}

async function resolveCandleProtectionWindow(
  verse: Verse,
  chainId: number,
): Promise<CandleProtectionWindow | null> {
  const durationSec = Math.floor(PROTECTION_WINDOW_MS / 1000);
  if (verse.unlockedAt) {
    const parsed = Math.floor(Date.parse(verse.unlockedAt) / 1000);
    if (Number.isFinite(parsed) && parsed > 0) {
      return { start: parsed, end: parsed + durationSec };
    }
  }
  if (verse.stage !== 'unlocked' || !process.env.DATABASE_URL) return null;
  const unlockedAt = await getVerseUnlockedAt(chainId, BigInt(verse.id)).catch(() => null);
  if (unlockedAt == null || unlockedAt <= 0) return null;
  return { start: unlockedAt, end: unlockedAt + durationSec };
}

export async function getVerseTrade(
  verseId: string,
  chainId?: number,
  resolvedVerse?: Verse,
  options?: { includeCandles?: boolean },
): Promise<VerseTrade | null> {
  const verse = resolvedVerse ?? (await getVerse(verseId, chainId));
  if (!verse) return null;
  // Pools exist only after settlement (memecoin + POL deploy at launch) — the trade desk is
  // not rendered on these stages; keep the empty shape for the four-tab guard.
  if (verse.stage === 'genesis' || verse.stage === 'refund') return emptyVerseTrade(verse);
  const view = readSnapshotView(snapshotKey(verse.id, verse.chainId));
  if (!view?.memecoin || !view.pol) return emptyVerseTrade(verse);
  const key = `verse-trade-${view.chainId}-${verse.id}`;
  let early: { result: ReturnType<typeof readTradeExtras>; current: () => boolean } | undefined;
  const comp = await cachedConfig(key, () => {
    // Only overlap the cold owner's reads. SWR can return an older composition while a
    // refresh runs in the background. Never attach its fee currencies to that response.
    const entry = configCache.get(key);
    return readVersePoolComposition(view.chainId, view, (tokens) => {
      if (!entry || entry.value !== undefined || configCache.get(key) !== entry) return;
      const since = tradeFeeSince();
      const result = readTradeExtras(verse, view.chainId, tokens, since);
      const supplyCurrent = trackConfigRead(`verse-meme-supply-${verse.id}`);
      early = {
        result,
        current: () =>
          configCache.get(key) === entry && supplyCurrent() && since === tradeFeeSince(),
      };
      // Observe rejection even if the remaining composition fails before we await it.
      void result.catch(() => undefined);
    });
  });
  if (!comp) return emptyVerseTrade(verse);
  const poolAgeSec =
    view.endTime != null && Number(view.endTime) > 0
      ? Math.max(0, Math.floor(Date.now() / 1000) - Number(view.endTime))
      : null;
  const defaultGranularity: CandleGranularity = pickDefaultGranularity(poolAgeSec);
  const includeCandles = options?.includeCandles !== false;
  const protectionWindowPromise = includeCandles
    ? resolveCandleProtectionWindow(verse, view.chainId)
    : Promise.resolve(null);
  const candlePromise: Promise<CandlePageResult | null> =
    includeCandles && process.env.DATABASE_URL
      ? getVerseCandles({
          chainId: view.chainId,
          verseId: verse.id,
          granularity: defaultGranularity,
          limit: 300,
        }).catch(() => null)
      : Promise.resolve(null);
  const [uAssetUsd, [omniSupply, feesR], candlePage, protectionWindow] = await Promise.all([
    getAssetUsdPrice(verse.raiseAsset),
    early?.current()
      ? early.result
      : readTradeExtras(verse, view.chainId, comp.tokens, tradeFeeSince()),
    candlePromise,
    protectionWindowPromise,
  ]);
  const candleContext: CandleContext | undefined = includeCandles
    ? {
        chainId: view.chainId,
        verseId: verse.id,
        defaultGranularity,
        hasMore: candlePage?.hasMore ?? false,
        indexedThroughTs: candlePage?.indexedThroughTs ?? null,
        protectionWindow,
        livePool: {
          memecoin: comp.tokens.memecoin,
          uAsset: comp.tokens.uAsset,
          memecoinDecimals: comp.decimals[comp.tokens.memecoin.toLowerCase()] ?? 18,
          uAssetDecimals: comp.decimals[comp.tokens.uAsset.toLowerCase()] ?? 18,
        },
      }
    : undefined;
  return buildVerseTrade(
    verse,
    comp,
    uAssetUsd,
    omniSupply,
    feesR.status === 'ok' ? feesR.data : null,
    candlePage,
    candleContext,
  );
}

function tradeFeeSince() {
  return (
    Math.floor(Date.now() / 1000 / APR_CUTOFF_BUCKET_SEC) * APR_CUTOFF_BUCKET_SEC - 7 * 24 * 3600
  );
}

function readTradeExtras(
  verse: Verse,
  chainId: number,
  tokens: VersePoolComposition['tokens'],
  feeSince: number,
) {
  // 7d LP fee APR legs: the verse's token set discovers its four pools on the subgraph, the
  // windowed PoolFee(lp) sums ride the same bucketed cutoff convention as the vault APR
  const feeCurrencies = [
    ...new Set(
      (Object.values(tokens) as string[]).filter(
        (token) => token != null && token !== ZERO_ADDRESS,
      ),
    ),
  ];
  return Promise.all([
    omniMemecoinSupply(verse.id, landedMemecoins.get(verse.id) ?? []),
    getGraphRepository().getPoolLpFeesSince(chainId, feeCurrencies, feeSince),
  ]);
}

/** Cutoffs are bucketed to keep the graph cache key stable while the window slides: shifting a
 *  7-day window's start by up to 5 minutes moves the annualized value by <0.005%. */
const APR_CUTOFF_BUCKET_SEC = 300;

/** Realized APR windows for one vault. Primary: the mapping-maintained `Vault` row (one id
 *  lookup, window samples resolved at the latest accrual — as-of-last-accrual semantics).
 *  Fallback: pre-entity subgraph deployments, via settlement age + event point queries. Both
 *  paths fail closed — any partial read degrades the whole cell. */
async function readStakingApr(
  chainId: number,
  verseId: bigint,
  vault: string,
  currentRate: number,
): Promise<StakingApr> {
  const states = await getGraphRepository().getVaultAprStates(chainId, [vault]);
  if (states.status === 'ok') {
    const row = states.data.get(`${chainId}-${vault.toLowerCase()}`);
    if (row) {
      return buildStakingAprFromVaultState(
        vaultAprInputFromView(row, Math.floor(Date.now() / 1000)),
      );
    }
  }
  return readStakingAprFromActivity(chainId, verseId, vault, currentRate);
}

/** Verse settlement (Locked) timestamp: the launcher's ChangeStage event log at head first
 *  (the subgraph stage-change entity trails re-indexing/re-deploys the same way the verse
 *  stage does), the subgraph log as fallback — an unreachable RPC must not take the timestamp
 *  down with it. Null = never locked on the queried chain, or both sources failed. */
export async function getVerseLockedAt(chainId: number, verseId: bigint): Promise<number | null> {
  return cachedVerseTimestamp('locked', chainId, verseId, () =>
    cachedConfig(`verse-lockedat-${chainId}-${verseId}`, async () => {
      const fromChain = await rpc().getVerseLockedAt(chainId, verseId);
      if (fromChain.status === 'ok') return fromChain.data;
      return graph().getVerseLockedAt(chainId, verseId);
    }),
  );
}

/** Verse unlock (Unlocked) timestamp — the start of the 24-hour liquidity protection window.
 *  Same two sources as getVerseLockedAt (the launcher's ChangeStage log at head first, the
 *  subgraph stage-change entity as fallback): the window opens at the transaction that moved
 *  the verse to Unlocked, which neither the struct's scheduled unlockTime nor any storage slot
 *  records (genesis.md:59). Null = never unlocked on the queried chain, or both sources failed. */
export async function getVerseUnlockedAt(chainId: number, verseId: bigint): Promise<number | null> {
  return cachedVerseTimestamp('unlocked', chainId, verseId, () =>
    cachedConfig(`verse-unlockedat-${chainId}-${verseId}`, async () => {
      const fromChain = await rpc().getVerseUnlockedAt(chainId, verseId);
      if (fromChain.status === 'ok') return fromChain.data;
      return graph().getVerseUnlockedAt(chainId, verseId);
    }),
  );
}

async function cachedVerseTimestamp(
  kind: 'locked' | 'unlocked',
  chainId: number,
  verseId: bigint,
  read: () => Promise<number | null>,
): Promise<number | null> {
  const key = `${kind}:${chainId}:${verseId}`;
  const cached = verseTimestampCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const value = await read();
  if (value != null) {
    verseTimestampCache.set(key, { value, expiresAt: Date.now() + VERSE_TIMESTAMP_TTL_MS });
  }
  return value;
}

/** Pre-entity fallback: settlement age + the share price at each window cutoff, read off the
 *  `VaultActivity` log. Same fail-closed discipline as the primary path. */
async function readStakingAprFromActivity(
  chainId: number,
  verseId: bigint,
  vault: string,
  currentRate: number,
): Promise<StakingApr> {
  const nowSec = Math.floor(Date.now() / 1000);
  const inceptionSec = await getVerseLockedAt(chainId, verseId);
  if (inceptionSec == null) return { windows: [], degraded: true };
  const ageSec = nowSec - inceptionSec;
  // A vault younger than 7 days still owes the inception window, so an empty `needed` skips the
  // reads but must not skip the build
  const needed = ([7, 14, 30] as const).filter((days) => ageSec >= days * 86_400);
  const reads =
    needed.length === 0
      ? []
      : await Promise.all(
          needed.map((days) =>
            getGraphRepository().getVaultAccrualBefore(
              chainId,
              vault,
              Math.floor((nowSec - days * 86_400) / APR_CUTOFF_BUCKET_SEC) * APR_CUTOFF_BUCKET_SEC,
            ),
          ),
        );
  if (reads.some((result) => result.status !== 'ok')) return { windows: [], degraded: true };
  const startRates: Partial<Record<'7d' | '14d' | '30d', number | null>> = {};
  needed.forEach((days, index) => {
    const result = reads[index];
    const rate = result.status === 'ok' && result.data ? Number(result.data.rate) / 1e18 : null;
    startRates[`${days}d` as '7d' | '14d' | '30d'] = rate;
  });
  return buildStakingApr({ nowSec, inceptionSec, currentRate, startRates });
}

export async function getStaking(
  verseId: string,
  chainId?: number,
  resolvedVerse?: Verse,
): Promise<Staking | null> {
  const verse = resolvedVerse ?? (await getVerse(verseId, chainId));
  if (!verse) return null;
  // The vault deploys at settlement — no staking exists on genesis/refund verses
  if (verse.stage === 'genesis' || verse.stage === 'refund') return null;
  // Staking is governance-scoped: the view chain only selects the caller's row, the vault
  // always lives (and is read) on the governance chain.
  const governanceChain = verse.governanceChain;
  const view =
    readSnapshotView(snapshotKey(verse.id, governanceChain)) ??
    readSnapshotView(snapshotKey(verse.id, verse.chainId));
  if (!view) return null;
  // Zero vault after the launcher fallback = settlement deployed no staking
  const { vault } = governanceContractsOf(view);
  if (!vault) return null;
  const read = await cachedConfig(`verse-vault-${governanceChain}-${verse.id}`, async () => {
    const stateResult = await rpc().getVaultState(governanceChain, vault);
    if (stateResult.status !== 'ok') return null;
    const { totalAssets, assetsPerShareBase } = stateResult.data;
    return {
      totalAssets,
      assetsPerShareBase,
      apr: await readStakingApr(
        governanceChain,
        view.verseId,
        vault,
        Number(assetsPerShareBase) / 1e18,
      ),
    };
  });
  if (!read) return null;
  return {
    vaultAddress: vault,
    totalStaked: Number(read.totalAssets) / 1e18,
    assetsPerShare: Number(read.assetsPerShareBase) / 1e18,
    apr: read.apr,
    // Account half (shares/queue) is probe-owned client-side; not carried here.
  };
}

export async function getPolPosition(
  verseId: string,
  chainId?: number,
  resolvedVerse?: Verse,
): Promise<PolPosition | null> {
  const verse = resolvedVerse ?? (await getVerse(verseId, chainId));
  if (!verse) return null;
  // POL/PT/YT exist only after settlement — the Tokenization panel is not rendered earlier
  if (verse.stage === 'genesis' || verse.stage === 'refund') return null;
  const view = readSnapshotView(snapshotKey(verse.id, verse.chainId));
  if (!view?.memecoin || !view.pol) return null;
  // Composition, splitter wiring and the YT redemption preview are independent cached groups:
  // start them together so the cold position pays one overlapping round instead of three
  // serial ones.
  const [comp, split, ytLeg] = await Promise.all([
    cachedConfig(`verse-trade-${view.chainId}-${verse.id}`, () =>
      readVersePoolComposition(view.chainId, view),
    ),
    cachedConfig(`verse-split-${view.chainId}-${verse.id}`, async () => {
      const splitter = deployedContracts(view.chainId).POLSplitter;
      if (!splitter) return null;
      // PT backing ratio (= uAsset per POL, registered once at settlement). The YT
      // redemption preview has its own cache group: a reverting preview resolves null and
      // is retried rather than cached as a hard failure.
      const infoRaw = await rpc().getVerseSplitInfo(view.chainId, splitter, view.verseId);
      const info = unwrap(infoRaw);
      if (!info) return null;
      // Memecoin leg is a settlement truth: settlementMemecoin split over the circulating YT
      // supply — only meaningful once settled; pre-settlement there is no memecoin leg at all
      const ytSupply =
        info.settled && info.settlementMemecoin > 0n && info.yt !== ZERO_ADDRESS
          ? unwrap(await rpc().getTokenTotalSupply(view.chainId, info.yt))
          : null;
      const memeLegPerUnit =
        ytSupply != null && ytSupply > 0n
          ? Number(info.settlementMemecoin) / Number(ytSupply)
          : null;
      return { info, memeLegPerUnit };
    }),
    cachedConfig(`verse-split-yt-${view.chainId}-${verse.id}`, async () => {
      const splitter = deployedContracts(view.chainId).POLSplitter;
      if (!splitter) return null;
      return unwrap(
        await rpc().getPreviewRedeemYtUAsset(view.chainId, splitter, view.verseId, 10n ** 18n),
      );
    }),
  ]);
  if (!comp || !split || split.info.ptBackingDenominator <= 0n) return null;
  // PT's fixed redemption anchor: the splitter ratio is registered ONCE at bootstrap
  // (MemeverseLiquidityImpl recordPTBackingRatio) and immutable by contract — it is NOT the
  // current composition, so it must not feed burn-value or residual derivations.
  const uAssetPerPol =
    Number(split.info.ptBackingNumerator) / Number(split.info.ptBackingDenominator);
  const polDecimals = comp.decimals[comp.tokens.pol.toLowerCase()] ?? 18;
  // POL nominal = current burn value (pol-splitter.md): POL is minted 1:1 with main-pool LP
  // raw, so the main pool's uAsset reserve over POL supply is the uAsset side behind one POL,
  // and the full-range twin is exactly twice that. The pool legs are null on a failed read —
  // the nominal slots (unknown) instead of pinning to the frozen anchor.
  const mainLeg = comp.legs.find((entry) => entry.kind === 'main');
  const nominalValuePerPol =
    mainLeg && mainLeg.amountQuote != null && comp.polSupply != null && comp.polSupply > 0n
      ? (Number(mainLeg.amountQuote) / Number(comp.polSupply)) * 2
      : null;
  return {
    polAddress: view.pol,
    polSupply: comp.polSupply != null ? Number(comp.polSupply) / 10 ** polDecimals : null,
    uAssetPerPol,
    nominalValuePerPol,
    marketPricePerPol: polPricePerPol(comp, 'pol-uasset'),
    marketPricePerPt: polPricePerPol(comp, 'pt-uasset'),
    marketPricePerYt: flashYtPrice(comp.flashPtPolDust, polPricePerPol(comp, 'pol-uasset')),
    // The flash fee is swap-context dependent (dynamic fee on the PT full-leg notional) — no
    // static view exists; the dialog's fee row slots until an execution-time quote lands
    flashUserFeeRate: null,
    // Account legs are not carried on this object at all: wallet probes read them
    // client-side and feed the dialogs/panels directly (see trade-balances.ts).
    ytRedeemUAssetPerUnit: ytLeg != null ? Number(ytLeg) / 1e18 : null,
    ytRedeemMemecoinPerUnit: split.memeLegPerUnit,
  };
}

export async function getGovernanceState(
  verseId: string,
  chainId?: number,
  resolvedVerse?: Verse,
): Promise<GovernanceState | null> {
  const verse = resolvedVerse ?? (await getVerse(verseId, chainId));
  if (!verse) return null;
  // Governance contracts deploy at settlement — no DAO state on genesis/refund verses
  if (verse.stage === 'genesis' || verse.stage === 'refund') return null;
  // Governance is governance-scoped: the view chain only selects the caller's row, the DAO
  // contracts always live (and are read) on the governance chain.
  const viewChainId = verse.governanceChain;
  const view =
    readSnapshotView(snapshotKey(verse.id, viewChainId)) ??
    readSnapshotView(snapshotKey(verse.id, verse.chainId));
  if (!view) return null;
  // Zero contracts after the launcher fallback = governance never deployed — absent, not errored
  const { vault, governor, incentivizer } = governanceContractsOf(view);
  if (!vault || !governor || !incentivizer) return null;
  const gov = await cachedConfig(`verse-gov-${viewChainId}-${verse.id}`, async () => {
    const snapshot = unwrap(await rpc().getGovernanceSnapshot(viewChainId, incentivizer));
    if (!snapshot) return null;
    // Token metadata for treasury/reward rows (batched symbol+decimals via the zero-address read)
    const pricedTokens = new Set([view.uAsset.toLowerCase(), (view.memecoin ?? '').toLowerCase()]);
    const listTokens = [
      ...new Set(
        [
          ...snapshot.treasury.tokens,
          ...snapshot.rewards.tokens,
          ...(snapshot.previousTreasury?.tokens ?? []),
        ].map((token) => token.toLowerCase()),
      ),
    ].filter((token) => pricedTokens.has(token));
    const [votingShares, meta] = await Promise.all([
      rpc().getTokenTotalSupply(viewChainId, vault).then(unwrap),
      listTokens.length
        ? rpc().getTokenBalances(viewChainId, ZERO_ADDRESS, listTokens).then(unwrap)
        : [],
    ]);
    return { snapshot, votingShares, meta };
  });
  if (!gov) return null;
  // Only the governance query needs the cycle id. Pricing must not wait for its round trip.
  const [status, uAssetUsd, comp] = await Promise.all([
    graph()
      .getGovernanceStatus(viewChainId, governor, incentivizer, gov.snapshot.currentCycleId, vault)
      .then(unwrap),
    getAssetUsdPrice(verse.raiseAsset),
    cachedConfig(`verse-trade-${viewChainId}-${verse.id}`, () =>
      readVersePoolComposition(viewChainId, view),
    ),
  ]);
  const priceMeme = comp ? poolPriceOf(comp, 'main') : null;
  const metaOf = new Map((gov.meta ?? []).map((row) => [row.address.toLowerCase(), row]));
  const unitUsdOf = (token: string): number | null => {
    if (!metaOf.has(token.toLowerCase())) return null;
    return token.toLowerCase() === view.uAsset.toLowerCase()
      ? uAssetUsd
      : priceMeme != null && uAssetUsd != null
        ? priceMeme * uAssetUsd
        : null;
  };
  const toPricedAssets = (
    tokens: readonly string[],
    balances: readonly bigint[],
  ): {
    rows: Array<{ symbol: string; name: string; amount: number; usdValue: number }> | null;
    usdTotal: number | null;
  } => {
    if (tokens.length === 0) return { rows: null, usdTotal: null };
    const rows: Array<{ symbol: string; name: string; amount: number; usdValue: number }> = [];
    let usdTotal: number | null = null;
    let unpricedHolding = false;
    tokens.forEach((token, index) => {
      const meta = metaOf.get(token.toLowerCase());
      const balance = balances[index];
      if (!meta || balance == null || balance <= 0n) return;
      const amount = Number(balance) / 10 ** meta.decimals;
      const usdEach = unitUsdOf(token);
      if (usdEach == null) {
        unpricedHolding = true;
        return;
      }
      rows.push({ symbol: meta.symbol, name: meta.symbol, amount, usdValue: amount * usdEach });
      usdTotal = (usdTotal ?? 0) + amount * usdEach;
    });
    // A held registered token without a USD price makes the total unknown: presenting the
    // priced subtotal as complete would hide the unpriceable holding (contract: pricing
    // unavailable → total null → row not rendered; never a fabricated partial total).
    if (unpricedHolding) return { rows: null, usdTotal: null };
    return { rows: rows.length > 0 ? rows : null, usdTotal };
  };
  const treasury = toPricedAssets(gov.snapshot.treasury.tokens, gov.snapshot.treasury.balances);
  const rewards = toPricedAssets(gov.snapshot.rewards.tokens, gov.snapshot.rewards.amounts);
  const previousTreasury = gov.snapshot.previousTreasury
    ? toPricedAssets(gov.snapshot.previousTreasury.tokens, gov.snapshot.previousTreasury.balances)
    : { rows: null, usdTotal: null };
  const totalVotes = Number(gov.snapshot.current.totalVotes) / 1e18;
  // Live reward ratio + registered reward-token list off metaData(); a missing field degrades the
  // chip/estimate to null instead of failing the whole snapshot.
  const rewardRatioRaw = gov.snapshot.metaData?.rewardRatio ?? null;
  const rewardRatioBps = rewardRatioRaw != null ? Number(rewardRatioRaw) : null;
  const rewardTokenList = gov.snapshot.metaData?.rewardTokenList ?? null;
  // Current-cycle reward pool if finalized now: finalize allocates only registered reward tokens
  // with a positive treasury balance, at rewardRatio (governance-yield-details §8). Any eligible
  // held token without a price makes the USD pool unknown — never a partial pool.
  let currentCycleRewardPoolUsd: number | null = null;
  if (rewardRatioBps != null && rewardTokenList != null) {
    if (totalVotes <= 0) {
      // Contract finalize allocates nothing while the current cycle has no votes.
      currentCycleRewardPoolUsd = 0;
    } else {
      const rewardTokens = new Set(rewardTokenList.map((token) => token.toLowerCase()));
      // finalize rolls the previous cycle's unclaimed reward balances into this cycle's treasury
      // before applying rewardRatio (GovernanceCycleIncentivizerUpgradeable.finalizeCurrentCycle).
      const prevRewardsByToken = new Map(
        gov.snapshot.rewards.tokens.map((token, index) => [
          token.toLowerCase(),
          gov.snapshot.rewards.amounts[index] ?? 0n,
        ]),
      );
      let pool = 0;
      let complete = true;
      gov.snapshot.treasury.tokens.forEach((token, index) => {
        const key = token.toLowerCase();
        if (!rewardTokens.has(key)) return;
        const balance =
          (gov.snapshot.treasury.balances[index] ?? 0n) + (prevRewardsByToken.get(key) ?? 0n);
        if (balance <= 0n) return;
        const meta = metaOf.get(key);
        const unit = unitUsdOf(token);
        if (!meta || unit == null) {
          complete = false;
          return;
        }
        pool += (Number(balance) / 10 ** meta.decimals) * unit * (rewardRatioBps / 10000);
      });
      currentCycleRewardPoolUsd = complete ? pool : null;
    }
  }
  return {
    cycleNumber: String(gov.snapshot.currentCycleId),
    cycleDurationDays: Number(gov.snapshot.cycleDurationSecs) / 86_400,
    cycleEndsAt: iso(gov.snapshot.current.endTime),
    // Subgraph failure → null (degrade, never fabricate); query-ok-but-unindexed still reads
    // false per the getGovernanceStatus contract
    finalized: status?.finalized ?? null,
    claimWindowEndsAt: iso(gov.snapshot.current.endTime),
    currentCycleRewardPoolUsd,
    governorAddress: governor,
    incentivizerAddress: incentivizer,
    delegates: status?.activeDelegates ?? null,
    totalVotingPower: gov.votingShares != null ? Number(gov.votingShares) / 1e18 : null,
    treasuryUAsset: treasury.usdTotal,
    rewardRatioBps,
    cumulativeIncentivePool: rewards.usdTotal,
    treasuryAssets: treasury.rows,
    currentCycleVotes: { total: totalVotes },
    lastCycle: gov.snapshot.previous
      ? {
          number: String(gov.snapshot.currentCycleId - 1n),
          treasuryUAsset: previousTreasury.usdTotal,
          treasuryAssets: previousTreasury.rows,
          remainingRewards: rewards.usdTotal,
          rewardAssets: rewards.rows,
          totalVotes: Number(gov.snapshot.previous.totalVotes) / 1e18,
        }
      : null,
    // Subgraph failure → null: a fabricated 0 would render as a certain "no proposals" row
    proposalCount: status ? { total: status.proposalTotal, active: status.proposalActive } : null,
  };
}

/** uAsset → USD sample for the ≈$ rows. UUSD is PSM face-value par against its USD reserve
 *  (1:1 — the same contract fact the faucet swap UI shows); UETH/UBNB ride the underlying's
 *  native Chainlink feed on the chain whose NATIVE asset is that family's underlying
 *  (ETH→Ethereum Sepolia; UBNB has no feed in this chain set — no BSC testnet — so its
 *  USD row hides). A stale or failed feed reads as null → the USD rows simply hide. */
export async function getAssetUsdPrice(symbol: string | null): Promise<number | null> {
  if (symbol == null) return null;
  if (symbol === 'UUSD') return 1;
  const feedChain = uAssetUsdFeedChain(symbol);
  if (!feedChain) return null;
  return cachedConfig(`asset-usd-${symbol}`, async () => {
    const resolved = resolveOutrunChain(feedChain);
    const feed = resolved.status === 'ok' ? resolved.config.nativeUsdFeed : null;
    const client = getPublicClient(feedChain);
    if (!feed || !client) return null;
    return readNativeUsdPrice(client, feed as Hex);
  });
}

// --- DAO-panel protocol fee settle (redeemAndDistributeFees preview) -----------------------

export type PendingProtocolFees = {
  /** Launcher-held pool fees pending the settle sweep, per token, display units;
   *  null leg = undeployed token (PT exists only after the first POL split) — the USD
   *  fold skips it, never treats it as zero */
  meme: number | null;
  uAsset: number | null;
  pol: number | null;
  pt: number | null;
  /** Native cross-chain distribution fee (wei string, FeePreviewReader.quoteDistributionLzFee);
   *  null = quote failed → the fee row drops (the write path re-quotes at click time) */
  lzFeeNative: string | null;
  /** Executor reward in uAsset display units = MAIN-pool uAsset fee × executorRewardRate bps
   *  (MemeverseLauncherLib.splitExecutorReward bases the reward on the main pool's uAsset leg
   *  only — aux-pool uAsset fees route elsewhere); null = rate or leg read failed */
  executorRewardUAsset: number | null;
  /** Per-destination amounts, contract-routed (MemeverseSettlementImpl
   *  _distributeRedeemedFeesSameChain + MemeverseLauncherLib.splitAuxiliaryGovFees):
   *  main-pool memecoin → yield vault; main-pool uAsset minus the executor reward, plus the
   *  aux gov share (PT-converted), → treasury; the aux normal share → genesis participants
   *  (uAsset + PT legs, claim center); POL fee → burn. Each slot null = its read failed
   *  (null 不渲染); splitUnknown = the gov/participant split could not be derived, so the
   *  treasury slot carries the merged aux total and participants slots stay null. */
  destinations: {
    vaultMeme: number | null;
    treasuryUAsset: number | null;
    treasuryPt: number | null;
    participantsUAsset: number | null;
    participantsPt: number | null;
    burnPol: number | null;
    splitUnknown: boolean;
  };
};

/** Four-pool pending fees on the LAUNCHER's LP positions (the genesis-deployed liquidity —
 *  what redeemAndDistributeFees sweeps: treasury / yield vault / genesis participants' share
 *  into the claim pool / POL burn). Read on the rendered page chain, same single-chain scope
 *  as the claim center; fee-tuple currency order comes from the local pure pool key
 *  (pool-quote.hookPoolKey — same math as the contract's pure pair key), so each lane costs
 *  exactly one preview read. */
async function readPendingProtocolFees(
  chainId: number,
  view: VerseSummaryView,
): Promise<PendingProtocolFees | null> {
  const contracts = deployedContracts(chainId);
  const router = contracts.MemeverseSwapRouter;
  const launcher = contracts.MemeverseLauncher;
  const splitter = contracts.POLSplitter;
  const hook = contracts.MemeverseUniswapHook;
  if (!router || !launcher || !splitter || !hook || !view.memecoin || !view.pol || !view.uAsset) {
    return null;
  }
  const pt = (await cachedVersePtAddress(chainId, splitter, view.verseId)) as Hex | null;
  const tokens = {
    memecoin: view.memecoin as Hex,
    pol: view.pol as Hex,
    uAsset: view.uAsset as Hex,
  };
  const metaPromise = rpc().getTokenBalances(chainId, ZERO_ADDRESS, [
    tokens.memecoin,
    tokens.pol,
    tokens.uAsset,
    ...(pt ? [pt] : []),
  ]);
  const pairs: Array<[Hex, Hex]> = [
    [tokens.memecoin, tokens.uAsset],
    [tokens.pol, tokens.uAsset],
    ...(pt
      ? ([
          [pt, tokens.uAsset],
          [pt, tokens.pol],
        ] as Array<[Hex, Hex]>)
      : []),
  ];
  // Direct public-client multicall (getAssetUsdPrice's client precedent — the repository
  // port exposes no generic multicall): allowFailure:false keeps the row atomic — a failed
  // lane is an environment failure, not a degradeable slot (the row drops entirely).
  const client = getPublicClient(chainId);
  if (!client) return null;
  const feeReader = contracts.MemeverseFeePreviewReader;
  const polend = contracts.POLend;
  // Metadata, the four fee previews and the independent sweep-cost/split inputs all depend
  // only on the PT address: issue them in one round; the PT->uAsset preview remains the one
  // dependent tail after the fee split is known.
  const [metaRaw, feesRaw, lzFeeRaw, rateRaw, normalFundsRaw, debtRaw, pendingRaw] =
    await Promise.all([
      metaPromise,
      client.multicall({
        contracts: pairs.map(([a, b]) => ({
          address: router as Hex,
          abi: swapRouterAbi,
          functionName: 'previewClaimableFees',
          args: [a, b, launcher as Hex],
        })),
        allowFailure: false,
      }) as Promise<unknown[]>,
      feeReader
        ? client
            .readContract({
              address: feeReader as Hex,
              abi: feePreviewReaderAbi,
              functionName: 'quoteDistributionLzFee',
              args: [view.verseId],
            })
            .catch(() => null)
        : Promise.resolve(null),
      client
        .getStorageAt({
          address: launcher as Hex,
          slot: toHex(executorRewardRateSlot(), { size: 32 }),
        })
        .then((word) => BigInt(word ?? 0n))
        .catch(() => null),
      client
        .readContract({
          address: launcher as Hex,
          abi: launcherAbi,
          functionName: 'totalNormalFunds',
          args: [view.verseId],
        })
        .then((value) => BigInt(String(value)))
        .catch(() => null),
      polend
        ? client
            .readContract({
              address: polend as Hex,
              abi: polendAbi,
              functionName: 'getTotalLeveragedDebt',
              args: [view.verseId],
            })
            .then((value) => BigInt(String(value)))
            .catch(() => null)
        : Promise.resolve(null),
      client
        .readContract({
          address: launcher as Hex,
          abi: launcherAbi,
          functionName: 'pendingAuxiliaryGovFeeStates',
          args: [view.verseId],
        })
        .then((value) => {
          if (!Array.isArray(value) || value.length < 2) return null;
          return { uAsset: BigInt(String(value[0])), pt: BigInt(String(value[1])) };
        })
        .catch(() => null),
    ]);
  const meta = unwrap(metaRaw);
  if (!meta) return null;
  const decimals = new Map(meta.map((row) => [row.address.toLowerCase(), row.decimals] as const));
  const fees = feesRaw;
  // Sum per token across lanes (currency order from the local pool key, mirroring the
  // contract's pure pair math); a lane's fees are the pair [fee0, fee1] in that order.
  const sums = new Map<string, bigint>();
  // MAIN-pool legs (lane 0): the executor-reward basis (uAsset) and the vault leg (memecoin).
  let mainUAssetBase = 0n;
  let mainMemeBase = 0n;
  pairs.forEach(([a, b], i) => {
    const lane = fees[i];
    if (lane == null) return;
    const pair = Array.isArray(lane) ? lane : Object.values(lane as Record<string, unknown>);
    if (pair.length < 2) return;
    const key = hookPoolKey(a, b, hook as Hex);
    for (const [token, side] of [
      [a, key.currency0 === a ? 0 : 1],
      [b, key.currency0 === b ? 0 : 1],
    ] as Array<[Hex, number]>) {
      const tokenKey = token.toLowerCase();
      const amount = BigInt(String(pair[side]));
      sums.set(tokenKey, (sums.get(tokenKey) ?? 0n) + amount);
      if (i === 0 && tokenKey === tokens.uAsset.toLowerCase()) mainUAssetBase += amount;
      if (i === 0 && tokenKey === tokens.memecoin.toLowerCase()) mainMemeBase += amount;
    }
  });
  const display = (token: Hex): number | null => {
    const dec = decimals.get(token.toLowerCase());
    return dec != null ? Number(formatUnits(sums.get(token.toLowerCase()) ?? 0n, dec)) : null;
  };
  // ── Per-destination split (the dialog's data face) ────────────────────────────────
  // Aux legs = totals minus the main lane; PT and POL exist only on aux pools.
  const pendingUAssetBase = pendingRaw?.uAsset ?? null;
  const pendingPtBase = pendingRaw?.pt ?? null;
  const uAssetTotalBase = sums.get(tokens.uAsset.toLowerCase()) ?? 0n;
  const auxUAssetBase = uAssetTotalBase - mainUAssetBase;
  const auxPtBase = pt ? (sums.get(pt.toLowerCase()) ?? 0n) : 0n;
  const polBase = sums.get(tokens.pol.toLowerCase()) ?? 0n;
  const uAssetDec = decimals.get(tokens.uAsset.toLowerCase());
  const ptDec = pt ? decimals.get(pt.toLowerCase()) : undefined;
  const memeDec = decimals.get(tokens.memecoin.toLowerCase());
  const polDec = decimals.get(tokens.pol.toLowerCase());
  // Split inputs: total genesis funds (launcher view) + leveraged debt (POLend). The aux
  // fee splits gov = fee × leveragedDebt ÷ totalGenesisFunds (MemeverseLauncherLib
  // .splitAuxiliaryGovFees); after unlock preserveNormalShare is false and gov takes all.
  const rewardBase = rateRaw != null ? (mainUAssetBase * rateRaw) / 10_000n : null;
  const mainGovBase = rewardBase != null ? mainUAssetBase - rewardBase : null;
  const locked = view.stage === 'locked';
  const totalFunds = normalFundsRaw != null && debtRaw != null ? normalFundsRaw + debtRaw : null;
  // Contract edge: totalFunds == 0 routes the whole aux fee to gov, and so does unlock.
  // The pending aux gov fee state (captured at unlock, merged by
  // MemeverseSettlementImpl._mergePendingAuxiliaryGovFees) is gov-only and additive; an
  // unreadable pending state leaves the split unknown instead of treating it as zero.
  let auxGovUBase: bigint | null = null;
  let auxGovPtBase: bigint | null = null;
  if (totalFunds == null || pendingUAssetBase == null || pendingPtBase == null) {
    auxGovUBase = null;
  } else if (!locked || totalFunds === 0n) {
    auxGovUBase = auxUAssetBase;
    auxGovPtBase = auxPtBase;
  } else {
    auxGovUBase = (auxUAssetBase * (debtRaw as bigint)) / totalFunds;
    auxGovPtBase = (auxPtBase * (debtRaw as bigint)) / totalFunds;
  }
  const totalAuxGovUBase =
    auxGovUBase != null && pendingUAssetBase != null ? auxGovUBase + pendingUAssetBase : null;
  const totalAuxGovPtBase =
    auxGovPtBase != null && pendingPtBase != null ? auxGovPtBase + pendingPtBase : null;
  // Treasury PT share is redeemed to uAsset on the way out; the preview is the same
  // conversion the contract runs (pending + current aux PT combined before conversion).
  // A failed preview keeps the PT denomination visible.
  let govPtAsUAsset: bigint | null =
    totalAuxGovPtBase != null && totalAuxGovPtBase === 0n ? 0n : null;
  if (totalAuxGovPtBase != null && totalAuxGovPtBase > 0n) {
    govPtAsUAsset = await client
      .readContract({
        address: splitter as Hex,
        abi: splitterAbi,
        functionName: 'previewPTToUAsset',
        args: [view.verseId, totalAuxGovPtBase],
      })
      .then((value) => BigInt(String(value)))
      .catch(() => null);
  }
  const toNum = (base: bigint | null, dec: number | undefined): number | null =>
    base != null && dec != null ? Number(formatUnits(base, dec)) : null;
  const splitKnown =
    auxGovUBase != null &&
    auxGovPtBase != null &&
    totalAuxGovUBase != null &&
    totalAuxGovPtBase != null &&
    govPtAsUAsset != null &&
    mainGovBase != null &&
    pendingUAssetBase != null &&
    pendingPtBase != null;
  const treasuryUBase =
    mainGovBase == null || pendingUAssetBase == null || pendingPtBase == null
      ? null
      : splitKnown && totalAuxGovUBase != null && govPtAsUAsset != null
        ? mainGovBase + totalAuxGovUBase + govPtAsUAsset
        : // Split unknown: carry the merged aux total (main gov + all aux uAsset + any known
          // pending uAsset) so the row stays informative; the component labels it
          // "treasury & participants".
          mainGovBase + auxUAssetBase + pendingUAssetBase;
  const participantsUBase = splitKnown && auxGovUBase != null ? auxUAssetBase - auxGovUBase : null;
  const participantsPtBase = splitKnown && auxGovPtBase != null ? auxPtBase - auxGovPtBase : null;
  const totalAuxPtBase = pendingPtBase != null ? auxPtBase + pendingPtBase : null;
  // Swept totals include the pending aux gov fee: an unreadable pending state leaves the
  // affected token totals unknown (null), never a partial current-only number.
  const uAssetSweptBase = pendingUAssetBase != null ? uAssetTotalBase + pendingUAssetBase : null;
  const ptSweptBase =
    pt && pendingPtBase != null ? (sums.get(pt.toLowerCase()) ?? 0n) + pendingPtBase : null;
  return {
    meme: display(tokens.memecoin),
    uAsset: toNum(uAssetSweptBase, uAssetDec),
    pol: display(tokens.pol),
    pt: pt ? toNum(ptSweptBase, ptDec) : null,
    lzFeeNative: lzFeeRaw != null ? lzFeeRaw.toString() : null,
    executorRewardUAsset: toNum(rewardBase, uAssetDec),
    destinations: {
      vaultMeme: toNum(mainMemeBase, memeDec),
      // Split unknown: the treasury slot carries the merged aux uAsset (honest total) and
      // the PT leg stays in its own slot so nothing is silently dropped.
      treasuryUAsset: toNum(treasuryUBase, uAssetDec),
      treasuryPt:
        !splitKnown && totalAuxPtBase != null && totalAuxPtBase > 0n
          ? toNum(totalAuxPtBase, ptDec)
          : null,
      participantsUAsset: toNum(participantsUBase, uAssetDec),
      participantsPt: toNum(participantsPtBase, ptDec),
      burnPol: toNum(polBase, polDec),
      splitUnknown: !splitKnown,
    },
  };
}

/** DAO-panel settle row input: page-render snapshot of the launcher-held pending fees
 *  (null = environment failure or a genesis/refund verse — pools do not exist). */
export async function getPendingProtocolFees(
  verseId: string,
  chainId?: number,
  resolvedVerse?: Verse,
): Promise<PendingProtocolFees | null> {
  const verse = resolvedVerse ?? (await getVerse(verseId, chainId));
  if (!verse) return null;
  if (verse.stage === 'genesis' || verse.stage === 'refund') return null;
  const view = readSnapshotView(snapshotKey(verse.id, verse.chainId));
  if (!view?.memecoin || !view.pol || !view.uAsset) return null;
  return cachedConfig(`verse-pending-protocol-fees-${view.chainId}-${verse.id}`, () =>
    readPendingProtocolFees(view.chainId, view),
  );
}

// --- portfolio sections (aggregates; empty until per-account wiring lands) ------------

export async function getWalletAssets(): Promise<WalletAsset[]> {
  return [];
}

// Personal values never ride the server path: the verse participation panel reads pay-asset
// balances client-side through the wallet provider, so the server-side shape stays empty.
export async function getWalletBalances(): Promise<Record<string, number>> {
  return {};
}

export async function getPsmPair(_uAssetSymbol: string): Promise<PsmPair | null> {
  return null;
}

export async function getCdpPositions(): Promise<never[]> {
  return [];
}

export async function getUsrSavings(): Promise<UsrSavings[]> {
  return [];
}

export async function getVaultRows(): Promise<VaultRow[]> {
  return [];
}

export async function getPortfolioActions(): Promise<PortfolioAction[]> {
  return [];
}

export async function getParticipationRows(): Promise<ParticipationRow[]> {
  return [];
}

export async function getPortfolioSignals() {
  return { actionCount: 0, claimableVerses: 0 };
}

export async function getParticipations(): Promise<Participation[]> {
  return [];
}
