import { getAddress, isAddress, zeroAddress, type Hex } from 'viem';

export const REFERRAL_STORAGE_KEY = 'outrun:referrer:v1';

/** Strict 8-character Crockford Base32 short code (excludes I, L, O, U). */
export const REFERRAL_SHORT_CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/**
 * Parse and validate an EVM referrer address (stored attribution and server payloads only —
 * shared links never carry addresses). Rejects invalid syntax and the zero address.
 */
export function parseReferrerParam(raw: string | null | undefined): Hex | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!isAddress(trimmed)) return null;
  const normalized = getAddress(trimmed);
  if (normalized.toLowerCase() === zeroAddress) return null;
  return normalized;
}

/**
 * Parse and normalize an 8-character Crockford Base32 referral short code.
 * Disjoint from 42-character `0x...` EVM addresses.
 */
export function parseReferralShortCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const candidate = raw.trim().toUpperCase();
  if (!REFERRAL_SHORT_CODE_PATTERN.test(candidate)) return null;
  return candidate;
}

/** Extract an 8-character referral short code from the `?ref=<CODE>` query. */
export function extractReferralShortCodeFromLocation(search: string): string | null {
  if (!search) return null;
  return parseReferralShortCode(new URLSearchParams(search).get('ref'));
}

/** Read the stored referrer address from browser localStorage, excluding self-referral. */
export function getStoredReferrer(selfAddress?: string | null): Hex | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(REFERRAL_STORAGE_KEY);
    const parsed = parseReferrerParam(raw);
    if (!parsed) return null;
    if (selfAddress && parsed.toLowerCase() === selfAddress.toLowerCase()) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Persist a valid referrer address to browser localStorage. */
export function storeReferrer(referrer: Hex): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(REFERRAL_STORAGE_KEY, referrer);
  } catch {
    // Storage unavailable (private mode / quota) — ignore cleanly.
  }
}

/** Remove any stored referrer address from browser localStorage. */
export function clearStoredReferrer(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(REFERRAL_STORAGE_KEY);
  } catch {
    // Storage unavailable — ignore cleanly.
  }
}

/** Build a canonical short referral entry URL (`<origin>/ref/<CODE>`). */
export function buildReferralShortUrl(origin: string, code: string): string {
  const normalized = parseReferralShortCode(code);
  if (!normalized || !origin) return '';
  return `${origin.replace(/\/+$/, '')}/ref/${normalized}`;
}

/**
 * Build a shareable page URL carrying `?ref=<CODE>`. Without a short code the URL carries no
 * referral parameter (an inherited `ref` is dropped so a visitor's own share never re-shares
 * someone else's code).
 */
export function buildVerseReferralUrl(
  baseUrl: string,
  shortCode: string | null | undefined,
): string {
  if (!baseUrl) return baseUrl;
  try {
    const url = new URL(baseUrl);
    const normalizedCode = parseReferralShortCode(shortCode);
    if (normalizedCode) url.searchParams.set('ref', normalizedCode);
    else url.searchParams.delete('ref');
    return url.toString();
  } catch {
    // Unparsable base: strip `ref` at string level so an inherited address can never leak.
    let stripped = baseUrl;
    while (/([?&])ref=[^&#]*/i.test(stripped)) {
      stripped = stripped.replace(/([?&])ref=[^&#]*/i, '$1');
    }
    return stripped
      .replace(/\?&/g, '?')
      .replace(/&{2,}/g, '&')
      .replace(/[?&](?=$|#)/, '');
  }
}
