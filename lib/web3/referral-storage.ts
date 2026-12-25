import { getAddress, isAddress, zeroAddress, type Hex } from 'viem';

export const REFERRAL_STORAGE_KEY = 'outrun:referrer:v1';

/** Parse and validate a candidate EVM referrer address. Rejects invalid syntax and zero address. */
export function parseReferrerParam(raw: string | null | undefined): Hex | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!isAddress(trimmed)) return null;
  const normalized = getAddress(trimmed);
  if (normalized.toLowerCase() === zeroAddress) return null;
  return normalized;
}

/** Extract a referrer address from `?ref=0x...` or `/ref/0x...` URL parts. */
export function extractReferrerFromLocation(search: string, pathname = ''): Hex | null {
  if (search) {
    const params = new URLSearchParams(search);
    const fromQuery = parseReferrerParam(params.get('ref'));
    if (fromQuery) return fromQuery;
  }
  const match = pathname.match(/\/ref\/(0x[0-9a-fA-F]{40})(?:\/|$)/);
  if (match?.[1]) {
    return parseReferrerParam(match[1]);
  }
  return null;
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

/**
 * Capture `?ref=0x...` or `/ref/0x...` from the current browser URL into localStorage.
 * First-touch by default: an already-stored valid referrer is preserved unless `overwrite: true`
 * is passed, preventing drive-by referral links from hijacking attribution.
 */
export function captureReferrerFromUrl(
  search = typeof window !== 'undefined' ? window.location.search : '',
  pathname = typeof window !== 'undefined' ? window.location.pathname : '',
  options?: { overwrite?: boolean },
): Hex | null {
  const found = extractReferrerFromLocation(search, pathname);
  if (!found) return null;
  const existing = getStoredReferrer();
  if (existing && !options?.overwrite) return existing;
  storeReferrer(found);
  return found;
}

/** Build a shareable referral URL preserving existing query params if present. */
export function buildReferralUrl(baseUrl: string, referrer: string): string {
  const valid = parseReferrerParam(referrer);
  if (!valid || !baseUrl) return baseUrl;
  try {
    const url = new URL(baseUrl);
    url.searchParams.set('ref', valid);
    return url.toString();
  } catch {
    return baseUrl;
  }
}
