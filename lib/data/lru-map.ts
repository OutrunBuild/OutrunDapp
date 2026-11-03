// Bounded LRU map for the in-process caches. Plain Maps grow with every distinct key a
// long-lived server process ever sees (millions of verses), so each cache declares its own
// bound and evicts the least-recently-used entry on insert. Reads refresh recency: a hot entry
// survives a scan of cold keys. Iteration order is insertion/recency order (oldest first), which
// the invalidation passes rely on only for full traversal, not ordering.
export class LruMap<K, V> extends Map<K, V> {
  constructor(private readonly limit: number) {
    super();
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`LruMap limit must be a positive integer, got ${limit}`);
    }
  }

  override get(key: K): V | undefined {
    if (!this.has(key)) return undefined;
    const value = super.get(key) as V;
    // Re-insert at the newest position: deletion keeps Map iteration order, insertion appends.
    super.delete(key);
    super.set(key, value);
    return value;
  }

  override set(key: K, value: V): this {
    if (this.has(key)) super.delete(key);
    super.set(key, value);
    while (this.size > this.limit) {
      const oldest = this.keys().next();
      if (oldest.done) break;
      super.delete(oldest.value);
    }
    return this;
  }
}
