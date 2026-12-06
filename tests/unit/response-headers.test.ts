// Static response-header lock.
//
// `next.config.ts`'s headers are not exercised by any other test: the CSP suite covers what
// proxy.ts builds per request, and nothing asserts the static set. These headers are the
// browser-facing security posture for every path, so a silent removal is a regression that no
// page render would catch.
import { describe, expect, it } from 'vitest';

import nextConfig from '../../next.config';

type HeaderRule = { source: string; headers: { key: string; value: string }[] };

const rules = (await nextConfig.headers?.()) as HeaderRule[] | undefined;

function headerOf(key: string): string | undefined {
  const rule = rules?.find((entry) => entry.source === '/(.*)');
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
});
