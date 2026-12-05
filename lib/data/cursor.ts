// Discovery list cursor: a base64url JSON envelope with one keyset boundary per asset segment
// (or a single `*` segment for single-index sorts). Every field is a string — verse ids are
// uint256 and go far past Number precision, so nothing here is ever parsed as a number.
//
// The fingerprint pins the cursor to the query axes (chain/stage/mode/query/sort/order). A
// cursor from a different axis combination is treated as a first page by the repository
// instead of being rejected, so shared/stale links degrade to page one.
//
// With a signing key the envelope also carries `sig`, an HMAC over the decoded position. A
// boundary this deployment did not issue is page one, which is what keeps a forged far boundary
// from becoming a scan start point on the ranked tables.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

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

/** Base64url characters of a 128-bit HMAC tag. */
const SIGNATURE_CHARS = 22;

/** Canonical body under the signature: segment keys sorted, values as decoded, so JSON key
 *  order and whitespace never change it. */
function signatureBody(cursor: VerseCursor): string {
  const segments = Object.keys(cursor.seg)
    .sort()
    .map((key) => {
      const segment = cursor.seg[key];
      return segment ? [key, segment.v, segment.id] : [key, null];
    });
  return JSON.stringify([cursor.v, cursor.fp, segments]);
}

function sign(body: string, key: string): string {
  return createHmac('sha256', key).update(body).digest('base64url').slice(0, SIGNATURE_CHARS);
}

function signatureMatches(actual: string, expected: string): boolean {
  const left = Buffer.from(actual, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The key that makes a cursor unforgeable. `DATABASE_URL` is the fallback so a deployment needs
 *  no new secret: the derived tier cannot exist without it, and neither value leaves the server.
 *  `CURSOR_SECRET` exists only to rotate the cursor key independently of the database; an empty
 *  value counts as unset (the same reading every other env reader here gives it), so a copied
 *  `.env.example` placeholder falls through. Null (unit tests) keeps the pre-signing behaviour; a
 *  production pool cannot exist without a key. */
export function cursorSigningKey(): string | null {
  return process.env.CURSOR_SECRET || process.env.DATABASE_URL || null;
}

export function encodeCursor(cursor: VerseCursor, key?: string | null): string {
  const envelope = key == null ? cursor : { ...cursor, sig: sign(signatureBody(cursor), key) };
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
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
 *  oversized payload — is null, which callers treat as a first page. With a `key` the envelope
 *  must also carry a signature this deployment produced: a boundary nobody here issued is
 *  page one, so a forged far boundary never becomes a scan start point. */
export function decodeCursor(
  raw: string | null | undefined,
  key?: string | null,
): VerseCursor | null {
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
  const body: VerseCursor = { v: CURSOR_VERSION, fp: parsed.fp, seg };
  if (key != null) {
    if (typeof parsed.sig !== 'string') return null;
    if (!signatureMatches(parsed.sig, sign(signatureBody(body), key))) return null;
  }
  return body;
}
