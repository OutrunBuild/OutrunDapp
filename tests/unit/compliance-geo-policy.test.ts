import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { checkApiGeoBlock } from '../../lib/compliance/api-geo-guard';
import LocaleLayout from '../../app/[locale]/layout';
import {
  API_GEO_FALLBACK_CSP,
  COMPLIANCE_RESTRICTED_HEADER,
  DEFAULT_BLOCKED_COUNTRIES,
  DEFAULT_BLOCKED_UA_REGIONS,
  evaluateGeoAccess,
  GEO_HEADER_SOURCES,
  isLegalWhitelistPath,
  isRestrictedPagePath,
  normalizeRegionCode,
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

    // Legal whitelist stays readable even when geo header source is misconfigured.
    for (const legalPath of ['/terms', '/privacy', '/risk', '/restricted', '/zh/restricted']) {
      const legalRes = proxy(requestFor(legalPath, { 'cf-ipcountry': 'IR' }));
      expect(legalRes.status, legalPath).toBe(200);
      expect(legalRes.headers.get('x-middleware-rewrite'), legalPath).toContain('/en/');
    }

    const apiRes = checkApiGeoBlock(
      new Request('http://localhost/api/upload/logo', { headers: { 'cf-ipcountry': 'US' } }),
    );
    expect(apiRes?.status).toBe(503);
    expect(apiRes?.headers.get('cache-control')).toBe('no-store');
    expect(apiRes?.headers.get('content-security-policy')).toBe(API_GEO_FALLBACK_CSP);
    expect(await apiRes?.json()).toEqual({ error: 'compliance_config_error' });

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

  it('normalizes ISO 3166-2 region codes and blocks Vercel Tor WAF sources', () => {
    expect(normalizeRegionCode('UA-43')).toBe('43');
    expect(normalizeRegionCode('ua-09')).toBe('9');
    expect(normalizeRegionCode('43')).toBe('43');
    expect(normalizeRegionCode('09')).toBe('9');

    const cloudflareEnv = {
      COMPLIANCE_GEO_BLOCK_ENABLED: 'true',
      COMPLIANCE_GEO_HEADER_SOURCE: 'cloudflare',
    };
    for (const [regionCode, expectedRegion] of [
      ['UA-43', '43'],
      ['UA-09', '9'],
      ['UA-14', '14'],
      ['UA-23', '23'],
      ['UA-40', '40'],
      ['UA-65', '65'],
    ] as const) {
      expect(
        evaluateGeoAccess({
          headers: new Headers({ 'cf-ipcountry': 'UA', 'cf-region-code': regionCode }),
          pathname: '/portfolio',
          isApi: false,
          env: cloudflareEnv,
        }),
        regionCode,
      ).toEqual({
        decision: 'block',
        reason: 'ua-region',
        country: 'UA',
        region: expectedRegion,
      });
    }
    expect(
      evaluateGeoAccess({
        headers: new Headers({ 'cf-ipcountry': 'UA', 'cf-region-code': 'UA-30' }),
        pathname: '/portfolio',
        isApi: false,
        env: cloudflareEnv,
      }),
    ).toEqual({ decision: 'allow' });

    // ISO-form override matches bare Vercel region headers too.
    expect(
      evaluateGeoAccess({
        headers: new Headers({ 'x-vercel-ip-country': 'UA', 'x-vercel-ip-country-region': '43' }),
        pathname: '/portfolio',
        isApi: false,
        env: {
          COMPLIANCE_GEO_BLOCK_ENABLED: 'true',
          COMPLIANCE_GEO_HEADER_SOURCE: 'vercel',
          COMPLIANCE_BLOCKED_UA_REGIONS: 'UA-43',
        },
      }),
    ).toEqual({
      decision: 'block',
      reason: 'ua-region',
      country: 'UA',
      region: '43',
    });

    // Vercel reports Tor exits via x-vercel-waf-source rather than Cloudflare's T1 country code.
    const vercelEnv = {
      COMPLIANCE_GEO_BLOCK_ENABLED: 'true',
      COMPLIANCE_GEO_HEADER_SOURCE: 'vercel',
    };
    expect(
      evaluateGeoAccess({
        headers: new Headers({
          'x-vercel-ip-country': 'NL',
          'x-vercel-waf-source': 'tor',
        }),
        pathname: '/memeverse/explore',
        isApi: false,
        env: vercelEnv,
      }),
    ).toEqual({ decision: 'block', reason: 'tor', country: 'NL', region: null });
    expect(
      evaluateGeoAccess({
        headers: new Headers({
          'x-vercel-ip-country': 'NL',
          'x-vercel-waf-source': 'bot, tor',
        }),
        pathname: '/memeverse/explore',
        isApi: false,
        env: vercelEnv,
      }),
    ).toMatchObject({ decision: 'block', reason: 'tor', country: 'NL' });
    expect(
      evaluateGeoAccess({
        headers: new Headers({
          'x-vercel-ip-country': 'NL',
          'x-vercel-waf-source': 'bot',
        }),
        pathname: '/memeverse/explore',
        isApi: false,
        env: vercelEnv,
      }),
    ).toEqual({ decision: 'allow' });
  });

  it('guards API requests through checkApiGeoBlock with 451/503 JSON and fail-closed CSP headers', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('COMPLIANCE_GEO_BLOCK_ENABLED', 'true');
    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', 'cloudflare');

    expect(
      checkApiGeoBlock(
        new Request('http://localhost/api/airdrop/config', {
          headers: { 'cf-ipcountry': 'US' },
        }),
      ),
    ).toBeNull();

    const blocked = checkApiGeoBlock(
      new Request('http://localhost/api/airdrop/config', {
        headers: { 'cf-ipcountry': 'IR' },
      }),
    );
    expect(blocked?.status).toBe(451);
    expect(blocked?.headers.get('cache-control')).toBe('no-store');
    expect(blocked?.headers.get('content-security-policy')).toBe(API_GEO_FALLBACK_CSP);
    expect(await blocked?.json()).toEqual({ error: 'restricted_jurisdiction' });

    // API paths never bypass geo-blocking via the page legal whitelist.
    const blockedLegalName = checkApiGeoBlock(
      new Request('http://localhost/api/terms', { headers: { 'cf-ipcountry': 'IR' } }),
    );
    expect(blockedLegalName?.status).toBe(451);

    vi.stubEnv('COMPLIANCE_GEO_HEADER_SOURCE', '');
    const misconfigured = checkApiGeoBlock(
      new Request('http://localhost/api/upload/logo', { headers: { 'cf-ipcountry': 'US' } }),
    );
    expect(misconfigured?.status).toBe(503);
    expect(misconfigured?.headers.get('cache-control')).toBe('no-store');
    expect(misconfigured?.headers.get('content-security-policy')).toBe(API_GEO_FALLBACK_CSP);
    expect(await misconfigured?.json()).toEqual({ error: 'compliance_config_error' });
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('requires every exported app/api route handler to call checkApiGeoBlock(request)', () => {
    const apiDir = join(process.cwd(), 'app', 'api');
    const routeFiles: string[] = [];
    const stack = [apiDir];
    while (stack.length > 0) {
      const dir = stack.pop()!;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(fullPath);
        else if (entry.isFile() && entry.name === 'route.ts') routeFiles.push(fullPath);
      }
    }
    expect(routeFiles.length).toBeGreaterThanOrEqual(17);
    for (const file of routeFiles) {
      const code = readFileSync(file, 'utf8');
      const exportedHandlers = code.match(
        /export\s+async\s+function\s+(?:GET|POST|PUT|PATCH|DELETE)\b/g,
      );
      const guards = code.match(/checkApiGeoBlock\(request\)/g);
      expect(exportedHandlers, file).not.toBeNull();
      expect(guards?.length ?? 0, file).toBe(exportedHandlers?.length ?? 0);
    }
  });

  it('rejects non-locale first path segments in the shared LocaleLayout', async () => {
    await expect(
      LocaleLayout({
        children: 'ok' as never,
        params: Promise.resolve({ locale: 'en' }),
      }),
    ).resolves.toBe('ok');
    await expect(
      LocaleLayout({
        children: 'ok' as never,
        params: Promise.resolve({ locale: 'zh' }),
      }),
    ).resolves.toBe('ok');
    await expect(
      LocaleLayout({
        children: 'ok' as never,
        params: Promise.resolve({ locale: 'fonts' }),
      }),
    ).rejects.toThrow();
  });
});
