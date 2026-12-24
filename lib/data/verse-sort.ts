// List ordering for the discovery page. One comparator serves the server (page assembly) and
// any client-side use, so the two can never disagree. Nullable keys sink to the end in both
// directions; an unrepresentable date is treated exactly like a missing value.
import type { Verse } from './domain';

export type VerseSortOrder = 'asc' | 'desc';

export const SUBGRAPH_NATIVE_SORTS: ReadonlySet<string> = new Set([
  'createtime',
  'endtime',
  'unlocktime',
]);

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

function isDecimalDigits(value: string): boolean {
  if (value.length === 0) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function stripLeadingZeros(value: string): string {
  let start = 0;
  while (start < value.length - 1 && value.charCodeAt(start) === 48) {
    start += 1;
  }
  return start === 0 ? value : value.slice(start);
}

/** Deterministic tie-breaker matching the rank table's (sort_col, verse_id) ordering. */
function compareVerseIds(a: string, b: string, direction: 1 | -1): number {
  if (a === b) return 0;
  if (isDecimalDigits(a) && isDecimalDigits(b)) {
    const left = stripLeadingZeros(a);
    const right = stripLeadingZeros(b);
    if (left.length !== right.length) {
      return (left.length < right.length ? -1 : 1) * direction;
    }
    return left === right ? 0 : (left < right ? -1 : 1) * direction;
  }
  return a.localeCompare(b) * direction;
}

/** Comparator for the ten list sort keys. `size` ranks the raise's USD value
 * (`participationSizeUsd` — same axis as the rank table's cross-asset merge); unknown keys
 * share raw participationSize. */
export function compareVerses(a: Verse, b: Verse, sort: string, order: VerseSortOrder) {
  const direction = order === 'asc' ? 1 : -1;
  let primary: number;
  if (sort === 'endtime') {
    primary = nullableNumberOrder(direction, dateValue(a.endsAt), dateValue(b.endsAt));
  } else if (sort === 'unlocktime') {
    primary = nullableNumberOrder(direction, dateValue(a.unlockTimeAt), dateValue(b.unlockTimeAt));
  } else if (sort === 'volume') {
    primary = nullableNumberOrder(direction, a.volume24h, b.volume24h);
  } else if (sort === 'marketcap') {
    primary = nullableNumberOrder(direction, a.marketCapUsd, b.marketCapUsd);
  } else if (sort === 'stakingapr') {
    primary = nullableNumberOrder(direction, a.stakingApr, b.stakingApr);
  } else if (sort === 'treasury') {
    primary = nullableNumberOrder(direction, a.treasuryFundUsd, b.treasuryFundUsd);
  } else if (sort === 'participants') {
    primary = nullableNumberOrder(
      direction,
      a.omniParticipantCount ?? a.participantCount,
      b.omniParticipantCount ?? b.participantCount,
    );
  } else if (sort === 'progress') {
    primary = nullableNumberOrder(direction, progressValue(a), progressValue(b));
  } else if (sort === 'createtime') {
    primary = nullableNumberOrder(direction, dateValue(a.createdAt), dateValue(b.createdAt));
  } else if (sort === 'size') {
    // Both unpriced (price feed down): fall back to the raw sum so the order never collapses
    // to input order; a single unpriced row still sinks — it is genuinely incomparable.
    primary =
      a.participationSizeUsd == null && b.participationSizeUsd == null
        ? nullableNumberOrder(direction, a.participationSize, b.participationSize)
        : nullableNumberOrder(direction, a.participationSizeUsd, b.participationSizeUsd);
  } else {
    primary = nullableNumberOrder(direction, a.participationSize, b.participationSize);
  }
  return primary !== 0 ? primary : compareVerseIds(a.id, b.id, direction);
}

export function sortVerses(verses: Verse[], sort: string, order: VerseSortOrder) {
  return verses.toSorted((a, b) => compareVerses(a, b, sort, order));
}
