import { LEGAL_PATHS } from './legal-config';

export const DEFAULT_BLOCKED_COUNTRIES: readonly string[] = [
  'CU',
  'IR',
  'KP',
  'SY',
  'RU',
  'BY',
  'T1',
];

export const DEFAULT_BLOCKED_UA_REGIONS: readonly string[] = ['9', '14', '23', '40', '43', '65'];

export const GEO_HEADER_SOURCES = ['cloudflare', 'vercel'] as const;
export type GeoHeaderSource = (typeof GEO_HEADER_SOURCES)[number];

export const COMPLIANCE_RESTRICTED_HEADER = 'x-compliance-restricted';

// Matches next.config.ts API_FALLBACK_CSP so blocked/misconfigured API responses carry the same
// fail-closed policy when short-circuited in proxy.ts.
export const API_GEO_FALLBACK_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox";

export type GeoAccessResult =
  | { decision: 'allow' }
  | {
      decision: 'block';
      reason: 'country' | 'tor' | 'ua-region' | 'unknown-fail-closed';
      country: string | null;
      region: string | null;
    }
  | { decision: 'misconfigured'; reason: 'missing-or-invalid-header-source' };

const LEGAL_WHITELIST_PATHS = new Set<string>([
  LEGAL_PATHS.terms,
  LEGAL_PATHS.privacy,
  LEGAL_PATHS.risk,
  LEGAL_PATHS.restricted,
]);

const HEADER_NAMES_BY_SOURCE: Record<
  GeoHeaderSource,
  { country: string; region: string; tor?: string }
> = {
  cloudflare: {
    country: 'cf-ipcountry',
    region: 'cf-region-code',
  },
  vercel: {
    country: 'x-vercel-ip-country',
    region: 'x-vercel-ip-country-region',
    // Vercel reports Tor exits via the WAF source header rather than Cloudflare's T1 country code.
    tor: 'x-vercel-waf-source',
  },
};

export function normalizeRegionCode(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim().toUpperCase() ?? '';
  if (!trimmed) return null;
  // Cloudflare emits full ISO 3166-2 subdivisions (UA-43), while Vercel emits bare region codes (43).
  const withoutCountryPrefix = trimmed.replace(/^[A-Z]{2}-/, '');
  return withoutCountryPrefix.replace(/^0+(?=\S)/, '');
}

function isTorWafSource(raw: string | null): boolean {
  if (!raw) return false;
  return raw
    .toLowerCase()
    .split(/[\s,]+/)
    .some((token) => token === 'tor');
}

export function parseCodeSet(raw: string | undefined): Set<string> {
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const code = part.trim().toUpperCase();
    if (code) set.add(code);
  }
  return set;
}

function stripLocalePrefix(pathname: string): string {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
  if (clean === '/zh' || clean === '/en') return '/';
  if (clean.startsWith('/zh/') || clean.startsWith('/en/')) return clean.slice(3);
  return clean;
}

export function isLegalWhitelistPath(pathname: string): boolean {
  return LEGAL_WHITELIST_PATHS.has(stripLocalePrefix(pathname));
}

export function isRestrictedPagePath(pathname: string): boolean {
  return stripLocalePrefix(pathname) === LEGAL_PATHS.restricted;
}

function resolveHeaderSource(raw: string | undefined): GeoHeaderSource | null {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'cloudflare' || normalized === 'vercel') {
    return normalized;
  }
  return null;
}

export function evaluateGeoAccess(input: {
  headers: Headers;
  pathname: string;
  isApi: boolean;
  env?: Record<string, string | undefined>;
}): GeoAccessResult {
  const env = input.env ?? process.env;
  if (env.COMPLIANCE_GEO_BLOCK_ENABLED?.trim().toLowerCase() !== 'true') {
    return { decision: 'allow' };
  }

  if (!input.isApi && isLegalWhitelistPath(input.pathname)) {
    return { decision: 'allow' };
  }

  const source = resolveHeaderSource(env.COMPLIANCE_GEO_HEADER_SOURCE);
  if (!source) {
    return { decision: 'misconfigured', reason: 'missing-or-invalid-header-source' };
  }

  const headerNames = HEADER_NAMES_BY_SOURCE[source];
  const country = input.headers.get(headerNames.country)?.trim().toUpperCase() || null;
  const region = normalizeRegionCode(input.headers.get(headerNames.region));

  if (headerNames.tor && isTorWafSource(input.headers.get(headerNames.tor))) {
    return {
      decision: 'block',
      reason: 'tor',
      country,
      region,
    };
  }

  if (!country || country === 'XX') {
    if (env.COMPLIANCE_GEO_FAIL_CLOSED?.trim().toLowerCase() === 'true') {
      return {
        decision: 'block',
        reason: 'unknown-fail-closed',
        country,
        region,
      };
    }
    return { decision: 'allow' };
  }

  const overrideCountries = parseCodeSet(env.COMPLIANCE_BLOCKED_COUNTRIES);
  const blockedCountries =
    overrideCountries.size > 0 ? overrideCountries : new Set(DEFAULT_BLOCKED_COUNTRIES);
  for (const extra of parseCodeSet(env.COMPLIANCE_EXTRA_BLOCKED_COUNTRIES)) {
    blockedCountries.add(extra);
  }

  if (blockedCountries.has(country)) {
    return {
      decision: 'block',
      reason: 'country',
      country,
      region,
    };
  }

  if (country === 'UA' && region !== null) {
    const overrideUaRegions = new Set<string>();
    for (const rawRegion of parseCodeSet(env.COMPLIANCE_BLOCKED_UA_REGIONS)) {
      const normalized = normalizeRegionCode(rawRegion);
      if (normalized) overrideUaRegions.add(normalized);
    }
    const blockedUaRegions =
      overrideUaRegions.size > 0 ? overrideUaRegions : new Set(DEFAULT_BLOCKED_UA_REGIONS);

    if (blockedUaRegions.has(region)) {
      return {
        decision: 'block',
        reason: 'ua-region',
        country,
        region,
      };
    }
  }

  return { decision: 'allow' };
}
