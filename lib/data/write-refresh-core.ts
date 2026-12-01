// Post-write server refresh — orchestration core (dependency-injected, unit-testable).
//
// WHY THIS EXISTS: the server data path is stale-while-revalidate by design (§9 — a lagging
// graph never blocks a render). That contract is wrong exactly once: right after a write this
// user confirmed, the page's numbers must converge NOW. The post-write router.refresh() alone
// replays pre-write values off the warm caches, and the background revalidation that follows
// never triggers another render. This core closes that loop: wait until the subgraph index has
// passed the write, drop the verse-scoped caches, then prime them with fresh reads so the
// caller's router.refresh() renders post-write numbers in one pass.
//
// FRESHNESS GATE: invalidating before the index catches up would let the cold re-fetch
// re-cache the PRE-write aggregates under a fresh timestamp — the refresh would not only be a
// no-op, it would reset the TTL clock on the stale value. So the gate (indexed block ≥ target)
// runs BEFORE the invalidation. Target = the write's OWN block (receipt lookup by hash —
// exact); the safe head is only the fallback when the hash/receipt is unreadable, and it
// mis-sets the target in BOTH directions: an index that persistently trails the head by more
// than the finality lag holds the gate open until its bounded deadline, while a lag that
// reaches below the write's own age puts the target BEFORE the write and opens the gate early.
// The inline path lives with either (the refresh proceeds anyway, back to the pre-existing TTL
// behaviour); the deferred stage-only track refuses the fallback outright — its whole contract
// is "invalidate only once the index really serves the write".
//
// STAGE-ONLY WRITES (changeStage): a stage advance moves no subgraph-AGGREGATED value — the
// verse's raised sums, legs and participant counts are untouched — so gating the page refresh
// on the graph index would block it for seconds on a tier with nothing to offer. The gate
// therefore polls the SERVED stage itself (direct uncached launcher read): matching the
// caller's expectation proves the read path is past the write, so prime can never re-cache a
// stale stage, and the graph aggregate tier is left untouched. A wrong expectation
// (deadline-race participation flipped the verdict between label and execution) only burns
// the bounded deadline and falls through to the standard tail — the render still shows the
// true head read, so a misprediction costs latency, never correctness.
//
// It DOES move one derived-index column: `verse_metrics.stage`, which is the discovery tab's
// row filter and the card's stage badge. That column is written only by the worker's
// structure lane, from the subgraph entity — so a stage write that skips the graph tier
// leaves the verse in its OLD tab until the lane's next pass (5 min, plus index lag). The
// launcher's head read cannot shortcut it: /recompute reads the same subgraph row, so
// recomputing before the index passes the write would only rewrite the old stage. The derived
// row therefore converges on a DEFERRED track (`deferAfterResponse`): once the response is
// sent, wait for the index to pass the write's block, then drop the list caches and ask the
// worker to materialise the row. The caller's own render stays a single round trip, and the
// tab is right as soon as the index catches up instead of on the lane's cadence.

/** Bounded gate: ~9s worst case. Poll cadence is 500ms, not 1.5s: the server RPC trail
 * behind the wallet's node is seconds (measured: a mined changeStage sat unseen by the
 * stage probe for ~8s), so a coarse interval quantizes the flip latency UP to the cadence —
 * the finer rhythm settles within one interval of the node catching up. */
const GATE_ATTEMPTS = 18;
const GATE_INTERVAL_MS = 500;
/** Attempts to ride out a flapping `_meta` read before concluding the graph tier is
 *  unreadable (not merely lagging) and skipping the remaining polls. */
const GATE_FAIL_ATTEMPTS = 2;
/** The deferred stage-only convergence is off the caller's round trip, so it can ride out a
 *  longer index trail than the inline gate (~30s across 20 coarser polls): converging the
 *  derived row the moment the index passes is worth the wait, and the structure lane's own
 *  5-minute pass is the fallback beyond it. The cadence is coarser than the inline probe —
 *  nobody is watching this one, and every attempt is an uncached `_meta` POST. */
const SETTLE_GATE_ATTEMPTS = 20;
const SETTLE_GATE_INTERVAL_MS = 1500;

export type WriteRefreshDeps = {
  /** Block the write landed in (receipt by hash); null when the hash is absent or the
   *  receipt is unreadable. */
  getWriteBlock: (chainId: number, txHash: string | null) => Promise<number | null>;
  /** Live subgraph index head of the chain (uncached `_meta`); null when unreadable. */
  getIndexedBlock: (chainId: number) => Promise<number | null>;
  /** The launcher's served stage for the verse — direct uncached head read (the probe the
   *  stage-only gate polls); null when the read fails (the gate keeps polling). */
  getStageHead: (
    chainId: number,
    verseId: bigint,
  ) => Promise<'genesis' | 'refund' | 'locked' | 'unlocked' | null>;
  /** Drop the graph-tier verse-scoped cache entries (all chains). */
  invalidateVerse: (verseId: bigint) => void;
  /** Drop the chain's list/aggregate entries (paged rows, totals, sidecars) so the writer's own
   *  discovery list reads post-write state instead of sitting out the list TTL. */
  invalidateLists: (chainId: number) => void;
  /** Drop the config-tier per-verse entries (fin/trade/split/gov/vault groups + supply sum). */
  invalidateVerseConfig: (verseId: string) => void;
  /** Re-read the verse detail so the fresh values are warm in every cache the page reads. */
  primeVerse: (verseId: string) => Promise<unknown>;
  /** Ask the worker to materialise this verse's derived row now (POST /recompute). Failures are
   *  expected and silent: the lanes converge on their own cadence. */
  recompute: (chainId: number, verseId: string) => Promise<boolean>;
  /** Drop the ranked discovery pages once the derived row is materialised (see the tail of
   *  `orchestrateVerseRefresh`); the pre-write drop in `invalidateLists` is not enough. */
  invalidateRanked: () => void;
  /** The write's own block, receipt only — no safe-head stand-in. The deferred stage-only
   *  track may not invalidate on a guess: `getWriteBlock`'s fallback is `head - safeBlockLag`,
   *  which sits BEFORE a just-mined write, so using it there would drop the caches while the
   *  index still trails the write (exactly what the gate exists to prevent). Null = cannot
   *  confirm, so the row is left to the structure lane. */
  getReceiptBlock: (chainId: number, txHash: string | null) => Promise<number | null>;
  /** Run a task after the caller's response was sent (server action: `after()`). The
   *  stage-only track converges the derived row through this, so the write's own refresh
   *  never waits on the subgraph index. A host with no request scope to defer into simply
   *  drops the task — the structure lane still converges the row on its own cadence. */
  deferAfterResponse: (task: () => Promise<void>) => void;
  sleep: (ms: number) => Promise<void>;
};

/** One post-write refresh request. */
export type VerseRefreshInput = {
  chainId: number;
  verseId: string;
  /** The write's tx hash — gates subgraph freshness on the receipt's own block. */
  txHash?: string | null;
  /** Stage-only write: the expected post-write stage (see the header note). */
  stageOnly?: 'locked' | 'refund';
};

/** Poll the subgraph index until it has passed `target`. `true` means the tier is known to
 *  serve the write; `false` covers every unknown (unreadable tier, deadline). */
async function pollIndexPast(
  deps: WriteRefreshDeps,
  chainId: number,
  target: number,
  attempts: number,
  intervalMs: number,
): Promise<boolean> {
  // A poll that never returns a NUMBER is an unreadable graph tier, not a lagging one — the
  // gate's re-cache protection only binds against a tier that serves (stale) rows. Two failed
  // polls ride out transient blips, then give up; the full burn stays reserved for a tier that
  // IS reporting an index head and just hasn't caught up.
  let sawIndexed = false;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const indexed = await deps.getIndexedBlock(chainId);
    const deadGate = indexed == null && !sawIndexed && attempt >= GATE_FAIL_ATTEMPTS - 1;
    if (indexed != null) {
      sawIndexed = true;
      if (indexed >= target) return true;
    }
    // The short-circuit keeps the per-attempt sleep cadence so its wall-clock matches
    // the poll rhythm instead of an extra-early exit.
    await deps.sleep(intervalMs);
    if (deadGate) return false;
  }
  return false;
}

/** The inline gate: best effort, because the page refresh proceeds either way. */
async function awaitIndexPast(
  deps: WriteRefreshDeps,
  input: VerseRefreshInput,
  attempts: number,
): Promise<boolean> {
  const target = await deps.getWriteBlock(input.chainId, input.txHash ?? null);
  if (target == null) return false;
  return pollIndexPast(deps, input.chainId, target, attempts, GATE_INTERVAL_MS);
}

/** The deferred half of a stage-only write: converge the derived row the graph tier's skip
 *  leaves behind (`verse_metrics.stage` — the discovery tab's filter key). */
async function convergeStageOnlyWrite(
  deps: WriteRefreshDeps,
  input: VerseRefreshInput,
): Promise<void> {
  try {
    // Receipt block only: here an unconfirmable target must give up, not fall back to the
    // safe head (see `getReceiptBlock`).
    const target = await deps.getReceiptBlock(input.chainId, input.txHash ?? null);
    if (target == null) return;
    if (
      !(await pollIndexPast(
        deps,
        input.chainId,
        target,
        SETTLE_GATE_ATTEMPTS,
        SETTLE_GATE_INTERVAL_MS,
      ))
    ) {
      // Off the user's path but not off the record: an index that never caught up is left to
      // the structure lane, and ops needs to know the deferred track stopped helping.
      console.warn(
        `[write-refresh] stage-only settle gave up chain=${input.chainId} verse=${input.verseId}`,
      );
      return;
    }
    // The worker materialises the row from a subgraph snapshot, so the drop must come after
    // the index passed the write — and it must not be conditional on the recompute returning
    // true: a refused endpoint is routine, and the stage probe cache (60s) would otherwise
    // keep serving the old tab on its own.
    deps.invalidateLists(input.chainId);
    let recomputed = false;
    try {
      recomputed = await deps.recompute(input.chainId, input.verseId);
    } catch {
      recomputed = false;
    }
    // Reads that landed while the worker was writing pinned the pre-recompute row: drop the
    // ranked pages once the row exists (same reason as the inline tail).
    if (recomputed) deps.invalidateRanked();
  } catch {
    // A failed convergence is not a failed write: the structure lane's cadence still covers it.
  }
}

export async function orchestrateVerseRefresh(
  deps: WriteRefreshDeps,
  input: VerseRefreshInput,
): Promise<void> {
  let stageSettled = false;
  if (input.stageOnly != null) {
    for (let attempt = 0; attempt < GATE_ATTEMPTS; attempt++) {
      const stage = await deps.getStageHead(input.chainId, BigInt(input.verseId));
      if (stage === input.stageOnly) {
        stageSettled = true;
        break;
      }
      await deps.sleep(GATE_INTERVAL_MS);
    }
  } else {
    // Best effort: the refresh proceeds whether or not the tier confirmed (see the header).
    await awaitIndexPast(deps, input, GATE_ATTEMPTS);
  }
  // The graph tier is only touched when it actually moved (or the stage gate timed out with
  // the outcome unknown): dropping its caches before the index catches up would re-cache the
  // pre-write rows under a fresh timestamp — pointless for a write that changes none of them.
  const graphMoved = input.stageOnly == null || !stageSettled;
  if (graphMoved) {
    deps.invalidateVerse(BigInt(input.verseId));
    deps.invalidateLists(input.chainId);
  }
  deps.invalidateVerseConfig(input.verseId);
  // Recompute runs beside the prime: the index is known to hold the row, so the worker's lanes
  // can materialise it while the page caches warm. A dead endpoint or a throwing dependency is
  // folded to false — the refresh itself must complete either way.
  const recompute = (async () => {
    if (!graphMoved) return false;
    try {
      return await deps.recompute(input.chainId, input.verseId);
    } catch {
      return false;
    }
  })();
  try {
    await deps.primeVerse(input.verseId);
  } catch {
    // A failed prime leaves the caches cold — the next render's own blocking read fetches
    // fresh data, so the refresh still lands, one render later.
  }
  // The first drop ran before the derived row existed; a read landing in that window pinned the
  // pre-recompute row under a fresh timestamp. Once the row is materialised, drop the ranked
  // pages again so no reader sits out the full page TTL on the old ordering.
  if (await recompute) deps.invalidateRanked();
  // A stage write always converges its derived row off this round trip: `verse_metrics.stage`
  // — the discovery tab's filter key — moves on EVERY stage write, and only the worker's
  // structure lane can move it. This covers the gate-timeout path too, which is where the
  // inline tail above had to invalidate before the index caught up: the deferred pass retries
  // that convergence once the index really serves the write.
  if (input.stageOnly != null) deps.deferAfterResponse(() => convergeStageOnlyWrite(deps, input));
}
