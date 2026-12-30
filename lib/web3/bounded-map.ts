/** Evict the oldest entry when a Map exceeds its cap (insertion-order FIFO), never evicting
 *  `keepKey`. Call right after `map.set(keepKey, ...)`. */
export function evictOldestIfOver<K, V>(map: Map<K, V>, max: number, keepKey: K): void {
  if (map.size <= max) return;
  const oldest = map.keys().next();
  if (!oldest.done && oldest.value !== keepKey) map.delete(oldest.value);
}
