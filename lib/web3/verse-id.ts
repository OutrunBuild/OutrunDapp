/** Preserve decimal spelling for routes. Bound the work before any bigint conversion. */
export function parseVerseIdParam(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 78 || !/^\d+$/.test(raw)) return null;
  return raw.length < 78 || BigInt(raw) < 2n ** 256n ? raw : null;
}

/** Server detail reads also accept the legacy verse-prefixed spelling. */
export function verseIdFromDetail(raw: unknown): bigint | null {
  if (typeof raw !== 'string') return null;
  const digits = parseVerseIdParam(raw.replace(/^verse-/i, ''));
  return digits == null ? null : BigInt(digits);
}
