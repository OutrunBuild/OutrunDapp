// Static response-header lock.
//
// `next.config.ts`'s headers are not exercised by any other test: the CSP suite covers what
// proxy.ts builds per request, and nothing asserts the static set. These headers are the
// browser-facing security posture for every path, so a silent removal is a regression that no
// page render would catch.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

import configForPhase from '../../next.config';

type HeaderRule = { source: string; headers: { key: string; value: string }[] };

const nextConfig = configForPhase(PHASE_DEVELOPMENT_SERVER);
const rules = (await nextConfig.headers?.()) as HeaderRule[] | undefined;
const require = createRequire(import.meta.url);
const { getPathMatch } = require('next/dist/shared/lib/router/utils/path-match') as {
  getPathMatch: (source: string, options?: { strict?: boolean }) => (path: string) => boolean;
};

function resolvedHeader(path: string, key: string): string | undefined {
  let value: string | undefined;
  for (const rule of rules ?? []) {
    if (!getPathMatch(rule.source, { strict: false })(path)) continue;
    for (const header of rule.headers) {
      if (header.key.toLowerCase() === key.toLowerCase()) value = header.value;
    }
  }
  return value;
}

function headerOf(key: string): string | undefined {
  const rule = rules?.find((entry) => entry.source === '/(.*)');
  return rule?.headers.find((header) => header.key.toLowerCase() === key.toLowerCase())?.value;
}

function headerFor(source: string, key: string): string | undefined {
  const rule = rules?.find((entry) => entry.source === source);
  return rule?.headers.find((header) => header.key.toLowerCase() === key.toLowerCase())?.value;
}

describe('static response headers', () => {
  it('applies one rule to every path', () => {
    expect(rules?.[0]?.source).toBe('/(.*)');
  });

  it('pins the browser security headers', () => {
    expect(headerOf('X-Content-Type-Options')).toBe('nosniff');
    expect(headerOf('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(headerOf('Strict-Transport-Security')).toContain('includeSubDomains');
    expect(headerOf('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
    expect(headerOf('X-Frame-Options')).toBe('DENY');
    expect(headerOf('Cross-Origin-Resource-Policy')).toBe('same-origin');
  });

  // `same-origin` breaks the Coinbase Wallet SDK (it refuses to run when this header is exactly
  // that value), so the value is not a free choice: `same-origin-allow-popups` is the strongest
  // setting the wallet connectors tolerate. Verified against real MetaMask 13.60.0.
  it('sets COOP to the value wallet connectors tolerate', () => {
    expect(headerOf('Cross-Origin-Opener-Policy')).toBe('same-origin-allow-popups');
  });

  // Next writes `X-Powered-By` at its render exit, after these rules are applied, so a header rule
  // here would be overwritten instead of removing it. The config switch is the only removal path;
  // both halves are pinned so neither a silent revert nor an ineffective rule reappears.
  it('keeps the framework fingerprint off', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(headerOf('X-Powered-By')).toBeUndefined();
  });

  it('does not set a second, conflicting COOP', () => {
    const coopHeaders = rules?.flatMap((rule) =>
      rule.headers.filter((header) => header.key.toLowerCase() === 'cross-origin-opener-policy'),
    );
    expect(coopHeaders).toHaveLength(1);
  });

  it('sets Cache-Control headers for static public asset folders', () => {
    const expected = 'public, max-age=86400, stale-while-revalidate=604800';
    for (const source of [
      '/brand/:path*',
      '/tokens/:path*',
      '/chains/:path*',
      '/nav/:path*',
      '/login/:path*',
    ]) {
      expect(headerFor(source, 'Cache-Control')).toBe(expected);
    }
  });

  it('preserves font Cache-Control headers and manifest override ordering', () => {
    expect(headerFor('/fonts/:path*', 'Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(headerFor('/fonts/noto-sc-subset-chars.json', 'Cache-Control')).toBe(
      'public, max-age=0, must-revalidate',
    );
    const fontIndex = rules?.findIndex((entry) => entry.source === '/fonts/:path*') ?? -1;
    const manifestIndex =
      rules?.findIndex((entry) => entry.source === '/fonts/noto-sc-subset-chars.json') ?? -1;
    expect(fontIndex).toBeGreaterThan(-1);
    expect(manifestIndex).toBeGreaterThan(fontIndex);
  });

  it('fails closed if an API or collector route ever returns a document', () => {
    const expected =
      "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox";
    for (const path of ['/api', '/api/', '/api/airdrop/config', '/csp-report', '/csp-report/']) {
      expect(resolvedHeader(path, 'Content-Security-Policy'), path).toBe(expected);
    }
    expect(resolvedHeader('/apiary', 'Content-Security-Policy')).toBeUndefined();
  });
});
