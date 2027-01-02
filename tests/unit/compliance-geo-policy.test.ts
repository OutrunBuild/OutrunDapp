import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import {
  API_GEO_FALLBACK_CSP,
  COMPLIANCE_RESTRICTED_HEADER,
  DEFAULT_BLOCKED_COUNTRIES,
  DEFAULT_BLOCKED_UA_REGIONS,
  evaluateGeoAccess,
  GEO_HEADER_SOURCES,
  isLegalWhitelistPath,
  isRestrictedPagePath,
} from '../../lib/compliance/geo-policy';
import { proxy } from '../../proxy';

function requestFor(path: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(new URL(`http://localhost${path}`), { headers });
}

describe('req.compliance.geo-block', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('COMPLIANCE_GEO_BLOCK_ENABLED', '');
    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', '');
    vi.stubEnv('COMPLIANCE_GEO_FAIL_CLOSED', '');
    vi.stubEnv('COMPLIANCE_BLOCKED_COUNTRIES', '');
    vi.stubEnv('COMPLIANCE_EXTRA_BLOCKED_COUNTRIES', '');
    vi.stubEnv('COMPLIANCE_BLOCKED_UA_REGIONS', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('exports the expected baseline constants', () => {
    expect(DEFAULT_BLOCKED_COUNTRIES).toEqual(['CU', 'IR', 'KP', 'SY', 'RU', 'BY', 'T1']);
    expect(DEFAULT_BLOCKED_UA_REGIONS).toEqual(['9', '14', '23', '40', '43', '65']);
    expect(GEO_HEADER_SOURCES).toEqual(['cloudflare', 'vercel']);
    expect(COMPLIANCE_RESTRICTED_HEADER).toBe('x-compliance-restricted');
    expect(API_GEO_FALLBACK_CSP).toBe(
      "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox",
    );
  });

  it('is disabled by default and allows sanctioned regions and APIs without header source', () => {
    for (const env of [{}, { COMPLIANCE_GEO_BLOCK_ENABLED: 'false' }]) {
      expect(
        evaluateGeoAccess({
          headers: new Headers({ 'cf-ipcountry': 'IR' }),
          pathname: '/memeverse/explore',
          isApi: false,
          env,
        }),
      ).toEqual({ decision: 'allow' });

      expect(
        evaluateGeoAccess({
          headers: new Headers({ 'cf-ipcountry': 'T1' }),
          pathname: '/portfolio',
          isApi: false,
          env,
        }),
      ).toEqual({ decision: 'allow' });

      expect(
        evaluateGeoAccess({
          headers: new Headers({ 'cf-ipcountry': 'UA', 'cf-region-code': '43' }),
          pathname: '/api/airdrop/config',
          isApi: true,
          env,
        }),
      ).toEqual({ decision: 'allow' });
    }
  });

  it('fails closed with misconfigured (HTTP 503) when enabled without a valid header source', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    for (const source of [undefined, '', 'fastly', 'akamai']) {
      const env = {
        COMPLIANCE_GEO_BLOCK_ENABLED: 'true',
        ...(source !== undefined ? { COMPLIANCE_GEO_HEADER_SOURCE: source } : {}),
      };
      expect(
        evaluateGeoAccess({
          headers: new Headers({ 'cf-ipcountry': 'US' }),
          pathname: '/memeverse/explore',
          isApi: false,
          env,
        }),
      ).toEqual({
        decision: 'misconfigured',
        reason: 'missing-or-invalid-header-source',
      });
      expect(
        evaluateGeoAccess({
          headers: new Headers({ 'cf-ipcountry': 'US' }),
          pathname: '/api/upload/logo',
          isApi: true,
          env,
        }),
      ).toEqual({
        decision: 'misconfigured',
        reason: 'missing-or-invalid-header-source',
      });
    }

    vi.stubEnv('COMPLIANCE_GEO_BLOCK_ENABLED', 'true');
    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', 'invalid-cdn');

    const pageRes = proxy(requestFor('/memeverse/explore', { 'cf-ipcountry': 'US' }));
    expect(pageRes.status).toBe(503);
    expect(pageRes.headers.get('cache-control')).toBe('no-store');
    expect(pageRes.headers.get('content-security-policy')).toContain("'nonce-");
    expect(pageRes.headers.get('reporting-endpoints')).toContain('csp-endpoint=');

    const apiRes = proxy(requestFor('/api/upload/logo', { 'cf-ipcountry': 'US' }));
    expect(apiRes.status).toBe(503);
    expect(apiRes.headers.get('cache-control')).toBe('no-store');
    expect(apiRes.headers.get('content-security-policy')).toBe(API_GEO_FALLBACK_CSP);
    expect(await apiRes.json()).toEqual({ error: 'compliance_config_error' });

    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  it('enforces single trusted header source anti-spoofing across Cloudflare and Vercel', () => {
    // Vercel configured: x-vercel-ip-country=IR + forged cf-ipcountry=US -> blocked (451)
    vi.stubEnv('COMPLIANCE_GEO_BLOCK_ENABLED', 'true');
    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', 'vercel');

    const vercelBlocked = proxy(
      requestFor('/memeverse/explore', {
        'x-vercel-ip-country': 'IR',
        'cf-ipcountry': 'US',
      }),
    );
    expect(vercelBlocked.status).toBe(451);

    const vercelUaBlocked = evaluateGeoAccess({
      headers: new Headers({
        'x-vercel-ip-country': 'UA',
        'x-vercel-ip-country-region': '43',
        'cf-ipcountry': 'UA',
        'cf-region-code': '30',
      }),
      pathname: '/portfolio',
      isApi: false,
    });
    expect(vercelUaBlocked).toEqual({
      decision: 'block',
      reason: 'ua-region',
      country: 'UA',
      region: '43',
    });

    // Cloudflare configured: cf-ipcountry=IR + forged x-vercel-ip-country=US -> blocked (451)
    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', 'cloudflare');

    const cfBlocked = proxy(
      requestFor('/memeverse/explore', {
        'cf-ipcountry': 'IR',
        'x-vercel-ip-country': 'US',
      }),
    );
    expect(cfBlocked.status).toBe(451);

    // Cloudflare configured: cf-ipcountry=US + x-vercel-ip-country=IR -> allowed (200)
    const cfAllowed = proxy(
      requestFor('/memeverse/explore', {
        'cf-ipcountry': 'US',
        'x-vercel-ip-country': 'IR',
      }),
    );
    expect(cfAllowed.status).toBe(200);
    expect(cfAllowed.headers.get('x-middleware-rewrite')).toContain('/en/memeverse/explore');
  });

  it('blocks OFAC default countries, Tor T1, and Ukraine sanctioned regions while allowing others', () => {
    const env = {
      COMPLIANCE_GEO_BLOCK_ENABLED: 'true',
      COMPLIANCE_GEO_HEADER_SOURCE: 'cloudflare',
    };

    for (const country of ['CU', 'IR', 'KP', 'SY', 'RU', 'BY', 'T1']) {
      expect(
        evaluateGeoAccess({
          headers: new Headers({ 'cf-ipcountry': country }),
          pathname: '/memeverse/explore',
          isApi: false,
          env,
        }),
        country,
      ).toEqual({
        decision: 'block',
        reason: 'country',
        country,
        region: null,
      });
    }

    for (const region of ['09', '9', '14', '23', '40', '43', '65']) {
      const normalized = region.replace(/^0+/, '');
      expect(
        evaluateGeoAccess({
          headers: new Headers({ 'cf-ipcountry': 'UA', 'cf-region-code': region }),
          pathname: '/memeverse/explore',
          isApi: false,
          env,
        }),
        `UA/${region}`,
      ).toEqual({
        decision: 'block',
        reason: 'ua-region',
        country: 'UA',
        region: normalized,
      });
    }

    for (const [country, region] of [
      ['UA', '30'],
      ['UA', ''],
      ['US', 'CA'],
      ['GB', 'ENG'],
      ['CN', 'BJ'],
    ] as const) {
      const headers = new Headers({ 'cf-ipcountry': country });
      if (region) headers.set('cf-region-code', region);
      expect(
        evaluateGeoAccess({
          headers,
          pathname: '/memeverse/explore',
          isApi: false,
          env,
        }),
        `${country}/${region}`,
      ).toEqual({ decision: 'allow' });
    }
  });

  it('allows missing or XX country headers by default and blocks when COMPLIANCE_GEO_FAIL_CLOSED=true', () => {
    const baseEnv = {
      COMPLIANCE_GEO_BLOCK_ENABLED: 'true',
      COMPLIANCE_GEO_HEADER_SOURCE: 'cloudflare',
    };

    for (const headers of [new Headers(), new Headers({ 'cf-ipcountry': 'XX' })]) {
      expect(
        evaluateGeoAccess({
          headers,
          pathname: '/memeverse/explore',
          isApi: false,
          env: baseEnv,
        }),
      ).toEqual({ decision: 'allow' });

      expect(
        evaluateGeoAccess({
          headers,
          pathname: '/memeverse/explore',
          isApi: false,
          env: { ...baseEnv, COMPLIANCE_GEO_FAIL_CLOSED: 'true' },
        }),
      ).toEqual({
        decision: 'block',
        reason: 'unknown-fail-closed',
        country: headers.get('cf-ipcountry') ?? null,
        region: null,
      });
    }
  });

  it('supports COMPLIANCE_EXTRA_BLOCKED_COUNTRIES, COMPLIANCE_BLOCKED_COUNTRIES, and COMPLIANCE_BLOCKED_UA_REGIONS overrides', () => {
    const extraEnv = {
      COMPLIANCE_GEO_BLOCK_ENABLED: 'true',
      COMPLIANCE_GEO_HEADER_SOURCE: 'cloudflare',
      COMPLIANCE_EXTRA_BLOCKED_COUNTRIES: 'GB, US',
    };
    expect(
      evaluateGeoAccess({
        headers: new Headers({ 'cf-ipcountry': 'IR' }),
        pathname: '/',
        isApi: false,
        env: extraEnv,
      }),
    ).toMatchObject({ decision: 'block', reason: 'country', country: 'IR' });
    expect(
      evaluateGeoAccess({
        headers: new Headers({ 'cf-ipcountry': 'GB' }),
        pathname: '/',
        isApi: false,
        env: extraEnv,
      }),
    ).toMatchObject({ decision: 'block', reason: 'country', country: 'GB' });
    expect(
      evaluateGeoAccess({
        headers: new Headers({ 'cf-ipcountry': 'US' }),
        pathname: '/',
        isApi: false,
        env: extraEnv,
      }),
    ).toMatchObject({ decision: 'block', reason: 'country', country: 'US' });

    const overrideCountriesEnv = {
      COMPLIANCE_GEO_BLOCK_ENABLED: 'true',
      COMPLIANCE_GEO_HEADER_SOURCE: 'cloudflare',
      COMPLIANCE_BLOCKED_COUNTRIES: 'KP',
    };
    expect(
      evaluateGeoAccess({
        headers: new Headers({ 'cf-ipcountry': 'KP' }),
        pathname: '/',
        isApi: false,
        env: overrideCountriesEnv,
      }),
    ).toMatchObject({ decision: 'block', reason: 'country', country: 'KP' });
    expect(
      evaluateGeoAccess({
        headers: new Headers({ 'cf-ipcountry': 'IR' }),
        pathname: '/',
        isApi: false,
        env: overrideCountriesEnv,
      }),
    ).toEqual({ decision: 'allow' });

    const overrideUaEnv = {
      COMPLIANCE_GEO_BLOCK_ENABLED: 'true',
      COMPLIANCE_GEO_HEADER_SOURCE: 'cloudflare',
      COMPLIANCE_BLOCKED_UA_REGIONS: '43',
    };
    expect(
      evaluateGeoAccess({
        headers: new Headers({ 'cf-ipcountry': 'UA', 'cf-region-code': '43' }),
        pathname: '/',
        isApi: false,
        env: overrideUaEnv,
      }),
    ).toMatchObject({ decision: 'block', reason: 'ua-region', country: 'UA', region: '43' });
    expect(
      evaluateGeoAccess({
        headers: new Headers({ 'cf-ipcountry': 'UA', 'cf-region-code': '14' }),
        pathname: '/',
        isApi: false,
        env: overrideUaEnv,
      }),
    ).toEqual({ decision: 'allow' });
  });

  it('whitelists bilingual legal & restricted page routes when blocked and preserves /en/terms 307 redirect', () => {
    vi.stubEnv('COMPLIANCE_GEO_BLOCK_ENABLED', 'true');
    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', 'cloudflare');

    const whitelisted = [
      ['/terms', '/en/terms', 'en'],
      ['/privacy', '/en/privacy', 'en'],
      ['/risk', '/en/risk', 'en'],
      ['/restricted', '/en/restricted', 'en'],
      ['/zh/terms', '/en/terms', 'zh'],
      ['/zh/privacy', '/en/privacy', 'zh'],
      ['/zh/risk', '/en/risk', 'zh'],
      ['/zh/restricted', '/en/restricted', 'zh'],
    ] as const;

    for (const [path, rewriteSuffix, locale] of whitelisted) {
      expect(isLegalWhitelistPath(path), path).toBe(true);
      const res = proxy(requestFor(path, { 'cf-ipcountry': 'IR' }));
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-middleware-rewrite'), path).toContain(rewriteSuffix);
      expect(res.headers.get('x-middleware-request-x-locale'), path).toBe(locale);
    }

    expect(isLegalWhitelistPath('/terms-other')).toBe(false);
    expect(isRestrictedPagePath('/restricted')).toBe(true);
    expect(isRestrictedPagePath('/zh/restricted')).toBe(true);
    expect(isRestrictedPagePath('/terms')).toBe(false);

    const canonicalRedirect = proxy(requestFor('/en/terms', { 'cf-ipcountry': 'IR' }));
    expect(canonicalRedirect.status).toBe(307);
    expect(canonicalRedirect.headers.get('location')).toBe('http://localhost/terms');
  });

  it('isolates restricted pages with HTTP 451, x-compliance-restricted, no-store, and nonce CSP while stripping forged headers', () => {
    vi.stubEnv('COMPLIANCE_GEO_BLOCK_ENABLED', 'true');
    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', 'cloudflare');

    const enBlocked = proxy(requestFor('/memeverse/explore', { 'cf-ipcountry': 'IR' }));
    expect(enBlocked.status).toBe(451);
    expect(enBlocked.headers.get('x-middleware-rewrite')).toMatch(/\/en\/restricted$/);
    expect(enBlocked.headers.get('x-middleware-request-x-locale')).toBe('en');
    expect(enBlocked.headers.get(`x-middleware-request-${COMPLIANCE_RESTRICTED_HEADER}`)).toBe('1');
    expect(enBlocked.headers.get('cache-control')).toBe('no-store');
    const enNonce = enBlocked.headers.get('x-middleware-request-x-nonce');
    expect(enNonce).toBeTruthy();
    expect(enBlocked.headers.get('content-security-policy')).toContain(`'nonce-${enNonce}'`);
    expect(enBlocked.headers.get('reporting-endpoints')).toContain('csp-endpoint=');

    const zhBlocked = proxy(requestFor('/zh/portfolio', { 'cf-ipcountry': 'IR' }));
    expect(zhBlocked.status).toBe(451);
    expect(zhBlocked.headers.get('x-middleware-rewrite')).toMatch(/\/en\/restricted$/);
    expect(zhBlocked.headers.get('x-middleware-request-x-locale')).toBe('zh');
    expect(zhBlocked.headers.get(`x-middleware-request-${COMPLIANCE_RESTRICTED_HEADER}`)).toBe('1');
    expect(zhBlocked.headers.get('cache-control')).toBe('no-store');

    // Blocked visitor on / with zh cookie must receive 451 directly (not 307 redirect to /zh)
    const rootZhCookieBlocked = proxy(
      requestFor('/', { 'cf-ipcountry': 'IR', cookie: 'OUTRUN_LOCALE=zh' }),
    );
    expect(rootZhCookieBlocked.status).toBe(451);
    expect(rootZhCookieBlocked.headers.get('x-middleware-rewrite')).toMatch(/\/en\/restricted$/);
    expect(rootZhCookieBlocked.headers.get('x-middleware-request-x-locale')).toBe('zh');
    expect(
      rootZhCookieBlocked.headers.get(`x-middleware-request-${COMPLIANCE_RESTRICTED_HEADER}`),
    ).toBe('1');
    expect(rootZhCookieBlocked.headers.get('cache-control')).toBe('no-store');

    // Direct whitelisted /restricted and /zh/restricted always carry x-compliance-restricted=1
    for (const restrictedPath of ['/restricted', '/zh/restricted']) {
      const directAllowed = proxy(requestFor(restrictedPath, { 'cf-ipcountry': 'US' }));
      expect(directAllowed.status, restrictedPath).toBe(200);
      expect(
        directAllowed.headers.get(`x-middleware-request-${COMPLIANCE_RESTRICTED_HEADER}`),
        restrictedPath,
      ).toBe('1');
    }

    // Non-restricted page strips client-forged x-compliance-restricted header
    const forgedAllowed = proxy(
      requestFor('/portfolio', {
        'cf-ipcountry': 'US',
        [COMPLIANCE_RESTRICTED_HEADER]: '1',
      }),
    );
    expect(forgedAllowed.status).toBe(200);
    expect(forgedAllowed.headers.get(`x-middleware-request-${COMPLIANCE_RESTRICTED_HEADER}`)).toBe(
      null,
    );
  });

  it('fast-paths /api/* before nonce/CSP assembly for allow, block (451 JSON), and misconfigured (503 JSON)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.stubEnv('COMPLIANCE_GEO_BLOCK_ENABLED', 'true');
    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', 'cloudflare');

    const allowedApi = proxy(requestFor('/api/airdrop/config', { 'cf-ipcountry': 'US' }));
    expect(allowedApi.status).toBe(200);
    expect(allowedApi.headers.get('x-middleware-request-x-nonce')).toBeNull();
    expect(allowedApi.headers.get('content-security-policy')).toBeNull();

    const blockedApi = proxy(requestFor('/api/airdrop/config', { 'cf-ipcountry': 'IR' }));
    expect(blockedApi.status).toBe(451);
    expect(blockedApi.headers.get('cache-control')).toBe('no-store');
    expect(blockedApi.headers.get('content-security-policy')).toBe(API_GEO_FALLBACK_CSP);
    expect(blockedApi.headers.get('x-middleware-request-x-nonce')).toBeNull();
    expect(await blockedApi.json()).toEqual({ error: 'restricted_jurisdiction' });

    // API paths never bypass geo-blocking via the page legal whitelist
    const blockedLegalNameApi = proxy(requestFor('/api/terms', { 'cf-ipcountry': 'IR' }));
    expect(blockedLegalNameApi.status).toBe(451);

    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', '');
    const misconfiguredApi = proxy(requestFor('/api/upload/logo', { 'cf-ipcountry': 'US' }));
    expect(misconfiguredApi.status).toBe(503);
    expect(misconfiguredApi.headers.get('cache-control')).toBe('no-store');
    expect(misconfiguredApi.headers.get('content-security-policy')).toBe(API_GEO_FALLBACK_CSP);
    expect(await misconfiguredApi.json()).toEqual({ error: 'compliance_config_error' });
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
