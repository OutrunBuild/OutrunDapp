// List ordering for the discovery page. One comparator serves the server (page assembly) and
// any client-side use, so the two can never disagree. Nullable keys sink to the end in both
// directions; an unrepresentable date is treated exactly like a missing value.
import type { Verse } from './domain';

export type VerseSortOrder = 'asc' | 'desc';

/** progress sort key takes the larger of the two thresholds (reaching either one counts).
 *  An unknown leg contributes nothing to the max; both unknown = a missing key, which sinks
 *  like every other nullable numeric key instead of ranking as 0. */
function progressValue(verse: Verse) {
  const normal = verse.normalProgress;
  const leverage = verse.leverageProgress;
  if (normal == null && leverage == null) return null;
  return Math.max(normal ?? 0, leverage ?? 0);
}

/** Nullable numeric field sort: null always sinks, never flipping with asc/desc */
function nullableNumberOrder(direction: 1 | -1, a: number | null, b: number | null) {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return direction * (a - b);
}

/** Date key: absent/out-of-range timestamps sink like the nullable numeric keys */
function dateValue(value: string | null) {
  if (value == null) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** Comparator for the ten list sort keys. `size` ranks the raise's USD value
 * (`participationSizeUsd` — same axis as the rank table's cross-asset merge); unknown keys
 * share raw participationSize. */
export function compareVerses(a: Verse, b: Verse, sort: string, order: VerseSortOrder) {
  const direction = order === 'asc' ? 1 : -1;
  if (sort === 'endtime')
    return nullableNumberOrder(direction, dateValue(a.endsAt), dateValue(b.endsAt));
  if (sort === 'unlocktime')
    return nullableNumberOrder(direction, dateValue(a.unlockTimeAt), dateValue(b.unlockTimeAt));
  if (sort === 'volume') return nullableNumberOrder(direction, a.volume24h, b.volume24h);
  if (sort === 'marketcap') return nullableNumberOrder(direction, a.marketCapUsd, b.marketCapUsd);
  if (sort === 'stakingapr') return nullableNumberOrder(direction, a.stakingApr, b.stakingApr);
  if (sort === 'treasury')
    return nullableNumberOrder(direction, a.treasuryFundUsd, b.treasuryFundUsd);
  if (sort === 'participants') return direction * (a.participantCount - b.participantCount);
  if (sort === 'progress')
    return nullableNumberOrder(direction, progressValue(a), progressValue(b));
  if (sort === 'createtime')
    return nullableNumberOrder(direction, dateValue(a.createdAt), dateValue(b.createdAt));
  if (sort === 'size') {
    // Both unpriced (price feed down): fall back to the raw sum so the order never collapses
    // to input order; a single unpriced row still sinks — it is genuinely incomparable.
    if (a.participationSizeUsd == null && b.participationSizeUsd == null)
      return nullableNumberOrder(direction, a.participationSize, b.participationSize);
    return nullableNumberOrder(direction, a.participationSizeUsd, b.participationSizeUsd);
  }
  return nullableNumberOrder(direction, a.participationSize, b.participationSize);
}

export function sortVerses(verses: Verse[], sort: string, order: VerseSortOrder) {
  return verses.toSorted((a, b) => compareVerses(a, b, sort, order));
}
