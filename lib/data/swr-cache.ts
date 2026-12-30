// Shared disk-seeded stale-while-revalidate cache state machine: cold seed, in-flight dedup,
// detach-on-invalidate settle guard, stale/failed gate and bounded stale wait. Callers own the
// cache instance, TTL, seed namespace/persistence, result adapter and failure mapping. The
// ordering here is load-bearing: both the graph tier and the config tier pin it.

export type SwrEntryBase = {
  /** when the settled value landed (0 = nothing fresh yet); TTL window starts here */
  at: number;
  /** in-flight fetch; null when idle. Non-null also dedups concurrent readers */
  inflight: Promise<unknown> | null;
  /** last failed attempt: while it is recent, a warm entry serves immediately instead of
   *  making every render wait out the bounded stale window during an outage */
  lastFailedAt: number | null;
};

export type SwrCache<E extends SwrEntryBase> = {
  get(key: string): E | undefined;
  set(key: string, entry: E): void;
};

export type SwrCacheOptions<E extends SwrEntryBase, R> = {
  cache: SwrCache<E>;
  key: string;
  ttlMs: number;
  staleWaitMaxMs: number;
  now: () => number;
  create: () => E;
  /** Seed a newly created cold entry from disk (only called on cold lookup). */
  loadSeed?: (entry: E) => void;
  /** True when the entry currently holds a settled value (`null`/`undefined` differs per caller). */
  hasValue: (entry: E) => boolean;
  /** Adapt the settled slot to the caller's returned result type. */
  valueOf: (entry: E) => R;
  run: () => Promise<R>;
  /** Apply one settled result (success or a mapped failure result) to the entry. */
  onValue: (entry: E, result: R) => void;
  /** Optional rejection path that bypasses the detach guard (config tier maps reject to null). */
  onReject?: (entry: E, error: unknown) => R;
  /** Which value wins while waiting past the stale window: refreshed result or settled fallback. */
  preferRefreshed: (result: R, settled: R) => R;
};

export function cachedSwr<E extends SwrEntryBase, R>(opts: SwrCacheOptions<E, R>): Promise<R> {
  const { cache, key, ttlMs, staleWaitMaxMs, now } = opts;
  let created = cache.get(key);
  if (created === undefined) {
    created = opts.create();
    opts.loadSeed?.(created);
    cache.set(key, created);
  }
  const entry = created;
  const fresh = entry.at !== 0 && now() - entry.at < ttlMs;
  if (!fresh && entry.inflight === null) {
    const refreshing: Promise<R> = opts.run().then(
      (value) => {
        // A post-write invalidation detaches this entry (Map delete + seed sweep); a detached
        // settle must not re-publish pre-write data into the disk seed.
        if (cache.get(key) !== entry) return value;
        opts.onValue(entry, value);
        return value;
      },
      (error: unknown) => {
        if (!opts.onReject) throw error;
        return opts.onReject(entry, error);
      },
    );
    entry.inflight = refreshing;
    if (!opts.hasValue(entry)) return refreshing; // cold key: the first fetch blocks
  }
  if (opts.hasValue(entry)) {
    // Stale-while-revalidate is bounded: the last ok value returns without blocking only while
    // it is at most two TTL windows old. Past that the request waits for the refresh instead.
    const age = entry.at === 0 ? Infinity : now() - entry.at;
    const staleOk = entry.at !== 0 && age <= ttlMs * 2;
    const failedRecently = entry.lastFailedAt != null && now() - entry.lastFailedAt < ttlMs;
    if (staleOk || failedRecently || entry.inflight === null) {
      return Promise.resolve(opts.valueOf(entry));
    }
    const settled = opts.valueOf(entry);
    const wait = (entry.inflight as Promise<R>).then((value) =>
      opts.preferRefreshed(value, settled),
    );
    return new Promise<R>((resolve) => {
      const timer = setTimeout(() => resolve(settled), staleWaitMaxMs);
      void wait.then((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  }
  return entry.inflight as Promise<R>;
}
