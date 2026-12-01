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
// exact); the safe head is only the fallback when the hash/receipt is unreadable, and it can
// overshoot: an index that persistently trails the head by more than the finality lag would
// hold the gate open until its bounded deadline, after which the refresh proceeds anyway
// (back to the pre-existing TTL behaviour instead of blocking the refresh).
//
// STAGE-ONLY WRITES (changeStage): a stage advance moves no subgraph-aggregated value — the
// only stale reads are the launcher's head reads (stage + settlement timestamp), which the
// subgraph entity trails by design. Gating those on the graph index would block the whole
// refresh for seconds on a tier that has nothing to offer, so the gate instead polls the
// SERVED stage itself (direct uncached launcher read): matching the caller's expectation
// proves the read path is past the write, so prime can never re-cache a stale stage, and the
// graph tier is left untouched (nothing there moved). A wrong expectation (deadline-race
// participation flipped the verdict between label and execution) only burns the bounded
// deadline and falls through to the standard tail — the render still shows the true head
// read, so a misprediction costs latency, never correctness.

/** Bounded gate: ~9s worst case. Poll cadence is 500ms, not 1.5s: the server RPC trail
 * behind the wallet's node is seconds (measured: a mined changeStage sat unseen by the
 * stage probe for ~8s), so a coarse interval quantizes the flip latency UP to the cadence —
 * the finer rhythm settles within one interval of the node catching up. */
const GATE_ATTEMPTS = 18;
const GATE_INTERVAL_MS = 500;
/** Attempts to ride out a flapping `_meta` read before concluding the graph tier is
 *  unreadable (not merely lagging) and skipping the remaining polls. */
const GATE_FAIL_ATTEMPTS = 2;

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
  sleep: (ms: number) => Promise<void>;
};

export async function orchestrateVerseRefresh(
  deps: WriteRefreshDeps,
  input: {
    chainId: number;
    verseId: string;
    txHash?: string | null;
    /** Stage-only write: the expected post-write stage (see the header note). */
    stageOnly?: 'locked' | 'refund';
  },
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
    const target = await deps.getWriteBlock(input.chainId, input.txHash ?? null);
    if (target != null) {
      // A poll that never returns a NUMBER is an unreadable graph tier, not a lagging one —
      // the gate's re-cache protection only binds against a tier that serves (stale) rows.
      // Two failed polls ride out transient blips, then the refresh proceeds; the full burn
      // stays reserved for a tier that IS reporting an index head and just hasn't caught up.
      let sawIndexed = false;
      for (let attempt = 0; attempt < GATE_ATTEMPTS; attempt++) {
        const indexed = await deps.getIndexedBlock(input.chainId);
        const deadGate = indexed == null && !sawIndexed && attempt >= GATE_FAIL_ATTEMPTS - 1;
        if (indexed != null) {
          sawIndexed = true;
          if (indexed >= target) break;
        }
        // The short-circuit keeps the per-attempt sleep cadence so its wall-clock matches
        // the poll rhythm (~1s) instead of an extra-early exit.
        await deps.sleep(GATE_INTERVAL_MS);
        if (deadGate) break;
      }
    }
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
}
