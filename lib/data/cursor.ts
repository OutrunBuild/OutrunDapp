// Discovery list cursor: a base64url JSON envelope with one keyset boundary per asset segment
// (or a single `*` segment for single-index sorts). Every field is a string — verse ids are
// uint256 and go far past Number precision, so nothing here is ever parsed as a number.
//
// The fingerprint pins the cursor to the query axes (chain/stage/mode/query/sort/order). A
// cursor from a different axis combination is treated as a first page by the repository
// instead of being rejected, so shared/stale links degrade to page one.
import { createHash } from 'node:crypto';

export const CURSOR_VERSION = 5;

export type VerseCursorSegment = {
  /** Raw database sort value: numeric as a decimal string, timestamps as ISO-8601 UTC */
  v: string;
  /** verse_id decimal string (uint256-safe) */
  id: string;
};

export type VerseCursor = {
  v: number;
  fp: string;
  seg: Record<string, VerseCursorSegment | null>;
};

export type FingerprintFields = {
  chainId: number;
  stage: string;
  mode: string;
  query: string;
  sort: string;
  order: string;
};

/** `sha1(chainId|stage|mode|query|sort|order)` truncated to 8 hex chars (spec §7). */
export function verseListFingerprint(fields: FingerprintFields): string {
  return createHash('sha1')
    .update(
      [fields.chainId, fields.stage, fields.mode, fields.query, fields.sort, fields.order].join(
        '|',
      ),
    )
    .digest('hex')
    .slice(0, 8);
}

export function encodeCursor(cursor: VerseCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSegment(value: unknown): value is VerseCursorSegment {
  return (
    isRecord(value) &&
    typeof value.v === 'string' &&
    value.v.length > 0 &&
    typeof value.id === 'string' &&
    /^\d+$/.test(value.id)
  );
}

/** Parse a cursor envelope. Anything malformed — bad base64, wrong version, non-decimal id,
 *  oversized payload — is null, which callers treat as a first page. */
export function decodeCursor(raw: string | null | undefined): VerseCursor | null {
  if (raw == null || raw.length === 0 || raw.length > 4096) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.v !== CURSOR_VERSION) return null;
  if (typeof parsed.fp !== 'string' || parsed.fp.length === 0) return null;
  if (!isRecord(parsed.seg)) return null;
  const seg: Record<string, VerseCursorSegment | null> = {};
  for (const [key, value] of Object.entries(parsed.seg)) {
    if (value === null) {
      seg[key] = null;
      continue;
    }
    if (!isSegment(value)) return null;
    seg[key] = { v: value.v, id: value.id };
  }
  return { v: CURSOR_VERSION, fp: parsed.fp, seg };
}
