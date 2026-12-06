/**
 * Bounded interning for Intl formatters: constructing one costs tens of microseconds
 * (options parsing + locale resolution), formatting with a reused instance costs a few.
 * Every keystroke in a controlled input re-runs the formatter calls of a whole panel or
 * card grid, so the same locale+options shape is built once per process instead.
 *
 * The key is the resolved locale tag plus the serialized options, so callers cannot hand
 * in a mismatched pair. Option keys are sorted first: Intl reads options by name, so two
 * call sites that write the same options in a different order are one shape, not two.
 * Both tables are capped: a shape derived from data falls back to a freshly built
 * formatter rather than growing the cache without bound.
 */
const FORMAT_CACHE_LIMIT = 32;

const numberFormats = new Map<string, Intl.NumberFormat>();
const dateTimeFormats = new Map<string, Intl.DateTimeFormat>();

function intern<T>(table: Map<string, T>, key: string, build: () => T): T {
  const cached = table.get(key);
  if (cached != null) return cached;
  const created = build();
  if (table.size < FORMAT_CACHE_LIMIT) table.set(key, created);
  return created;
}

function optionsKey(options: object): string {
  const entries = Object.entries(options).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(entries);
}

export function numberFormat(localeTag: string, options: Intl.NumberFormatOptions) {
  return intern(
    numberFormats,
    `${localeTag}|${optionsKey(options)}`,
    () => new Intl.NumberFormat(localeTag, options),
  );
}

export function dateTimeFormat(localeTag: string, options: Intl.DateTimeFormatOptions) {
  return intern(
    dateTimeFormats,
    `${localeTag}|${optionsKey(options)}`,
    () => new Intl.DateTimeFormat(localeTag, options),
  );
}
