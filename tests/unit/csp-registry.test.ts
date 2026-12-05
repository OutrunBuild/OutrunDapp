import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';

import cspOrigins from '../../docs/security/csp-origins.json';
import { browserRpcOrigins } from '../../lib/web3/browser-rpc';
import { proxy } from '../../proxy';

// Registry scope lock: docs/security/csp-origins.json carries only the directive groups
// proxy.ts joins. Every other directive lives in proxy.ts alone, so a group mirrored back into
// the JSON would silently do nothing (font-src had already diverged this way) — fail here instead.
const CONSUMED = ['child-src', 'connect-src', 'frame-src'];

const directives = cspOrigins.directives as Record<string, string[]>;

// The connect-src entries that are not browser RPC endpoints: wallet, auth and graph infrastructure.
const INFRA_ORIGINS = new Set([
  "'self'",
  'https://auth.privy.io',
  'wss://relay.walletconnect.com',
  'wss://relay.walletconnect.org',
  'wss://www.walletlink.org',
  'https://*.rpc.privy.systems',
  'https://explorer-api.walletconnect.com',
  'https://api.studio.thegraph.com',
]);

describe('CSP origin registry scope', () => {
  it('declares exactly the directive groups proxy.ts consumes', () => {
    expect(Object.keys(directives).sort()).toEqual([...CONSUMED].sort());
  });

  it('emits every registered group verbatim in the response CSP', () => {
    const res = proxy(new NextRequest(new URL('http://localhost/')));
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).not.toBe('');
    for (const key of CONSUMED) {
      expect(csp).toContain(`${key} ${directives[key].join(' ')}`);
    }
  });

  // Header directive-set pin (reverse of the registry lock): the emitted directive list is the
  // registered security posture. default-src/worker-src/manifest-src are deliberately absent
  // (registered gap — filling in is tied to the first consuming feature landing in the same
  // round). Silently adding one would suddenly constrain previously-unconstrained resource
  // classes (media/manifest); silently dropping one would loosen the policy — fail here instead.
  it('emits exactly the pinned directive set (no silent tightening or loosening)', () => {
    const res = proxy(new NextRequest(new URL('http://localhost/')));
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).not.toBe('');
    const names = csp.split(';').map((part) => part.trim().split(/\s+/)[0]);
    expect(names.sort()).toEqual(
      [
        'script-src',
        'style-src',
        'img-src',
        'font-src',
        'connect-src',
        'frame-src',
        'child-src',
        'frame-ancestors',
        'base-uri',
        'form-action',
        'object-src',
        'report-to',
        'report-uri',
      ].sort(),
    );
  });

  // Browser read-channel origins (the cross-chain balance prefilter and the Bridge dialog fetch
  // these from the page origin; an unregistered origin silently fails under the production
  // header). Derived from the endpoint table, never hand copied: a copied list once covered
  // four of six endpoints.
  it('registers every browser read-channel endpoint origin', () => {
    const registered = new Set(directives['connect-src']);
    const origins = browserRpcOrigins();
    expect(origins.length).toBeGreaterThan(0);
    for (const origin of origins) {
      expect(registered.has(origin), `${origin} is missing from connect-src`).toBe(true);
    }
  });

  // The other direction: a registry RPC origin no endpoint dials is a dead allowlist entry —
  // what a chain retirement leaves behind when it does not reach the registry.
  it('carries no RPC origin outside the endpoint table', () => {
    const endpoints = new Set(browserRpcOrigins());
    for (const entry of directives['connect-src']) {
      expect(
        endpoints.has(entry) || INFRA_ORIGINS.has(entry),
        `${entry} is neither a browser RPC endpoint nor named infrastructure`,
      ).toBe(true);
    }
  });

  // The project ingest origin is parsed from the DSN at request time, so it is appended to
  // connect-src outside the registry — which the reverse-direction lock above reads as foreign.
  // The response is the surface that matters: it must allow the project when a DSN is set.
  it('allows the monitoring project origin in connect-src when a DSN is configured', () => {
    const dsn = 'https://abc123@o42.ingest.sentry.io/7';
    const previous = process.env.NEXT_PUBLIC_SENTRY_DSN;
    const previousServer = process.env.SENTRY_DSN;
    delete process.env.SENTRY_DSN;
    process.env.NEXT_PUBLIC_SENTRY_DSN = dsn;
    try {
      const csp =
        proxy(new NextRequest(new URL('http://localhost/'))).headers.get(
          'content-security-policy',
        ) ?? '';
      expect(csp).toContain('connect-src');
      expect(csp.split(';').find((part) => part.trim().startsWith('connect-src'))).toContain(
        'https://o42.ingest.sentry.io',
      );
    } finally {
      if (previousServer === undefined) delete process.env.SENTRY_DSN;
      else process.env.SENTRY_DSN = previousServer;
      if (previous === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
      else process.env.NEXT_PUBLIC_SENTRY_DSN = previous;
    }
  });

  // Violation reports are the regression visibility the CSP otherwise lacks. Both directives name
  // the site's own collector (`/csp-report`), which strips URL queries before forwarding; the
  // Reporting-Endpoints header declares where that group is.
  it('reports violations to the site collector, not to a third party', () => {
    const request = new NextRequest(new URL('http://localhost/memeverse/explore'));
    const res = proxy(request);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain('report-uri http://localhost/csp-report');
    expect(csp).toContain('report-to csp-endpoint');
    const groups = res.headers.get('reporting-endpoints') ?? '';
    expect(groups).toContain('csp-endpoint="http://localhost/csp-report"');
    const legacy = JSON.parse(res.headers.get('report-to') ?? '{}') as {
      group?: string;
      endpoints?: { url?: string }[];
    };
    expect(legacy.group).toBe('csp-endpoint');
    expect(legacy.endpoints?.[0]?.url).toBe('http://localhost/csp-report');
  });

  it('lists a runtime origin once even when the registry already names it', () => {
    const previous = process.env.NEXT_PUBLIC_SENTRY_DSN;
    const previousServer = process.env.SENTRY_DSN;
    process.env.SENTRY_DSN = 'https://key@auth.privy.io/7';
    delete process.env.NEXT_PUBLIC_SENTRY_DSN;
    try {
      const csp =
        proxy(new NextRequest(new URL('http://localhost/'))).headers.get(
          'content-security-policy',
        ) ?? '';
      const connect =
        csp
          .split(';')
          .map((part) => part.trim())
          .find((part) => part.startsWith('connect-src')) ?? '';
      const counted = connect.split(/\s+/).filter((token) => token === 'https://auth.privy.io');
      expect(counted).toHaveLength(1);
    } finally {
      if (previousServer === undefined) delete process.env.SENTRY_DSN;
      else process.env.SENTRY_DSN = previousServer;
      if (previous === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
      else process.env.NEXT_PUBLIC_SENTRY_DSN = previous;
    }
  });

  // The collector URL is what the browser posts to. `request.nextUrl.origin` is the container host
  // behind a proxy (verified: sending `x-forwarded-host` only changes the scheme), so a deployment
  // that knows its public origin must advertise that one instead.
  it('advertises the configured public origin, not the request host', () => {
    const previous = process.env.APP_ORIGIN;
    process.env.APP_ORIGIN = 'https://outrun.example';
    try {
      const request = new NextRequest(new URL('http://localhost:4199/memeverse/explore'));
      const res = proxy(request);
      const csp = res.headers.get('content-security-policy') ?? '';
      expect(csp).toContain('report-uri https://outrun.example/csp-report');
      expect(res.headers.get('reporting-endpoints')).toContain(
        'csp-endpoint="https://outrun.example/csp-report"',
      );
      const legacy = JSON.parse(res.headers.get('report-to') ?? '{}') as {
        endpoints?: { url?: string }[];
      };
      expect(legacy.endpoints?.[0]?.url).toBe('https://outrun.example/csp-report');
    } finally {
      if (previous === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = previous;
    }
  });

  it('falls back to the request origin when no public origin is configured', () => {
    const previous = process.env.APP_ORIGIN;
    const previousProd = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    const previousVercel = process.env.VERCEL_URL;
    delete process.env.APP_ORIGIN;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    delete process.env.VERCEL_URL;
    try {
      const res = proxy(new NextRequest(new URL('http://localhost:4199/')));
      expect(res.headers.get('reporting-endpoints')).toContain(
        'csp-endpoint="http://localhost:4199/csp-report"',
      );
    } finally {
      if (previous !== undefined) process.env.APP_ORIGIN = previous;
      if (previousProd !== undefined) process.env.VERCEL_PROJECT_PRODUCTION_URL = previousProd;
      if (previousVercel !== undefined) process.env.VERCEL_URL = previousVercel;
    }
  });

  it('never rewrites the collector into the locale tree', () => {
    const res = proxy(new NextRequest(new URL('http://localhost/csp-report')));
    expect(res.headers.get('x-middleware-rewrite')).toBeNull();
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('reporting-endpoints')).toContain('csp-endpoint=');
  });

  // Client-side subgraph origin: the live-portfolio probe's CDP hint discovery (and any page
  // context graph query) fetches the SSR-resolved studio endpoints from the browser — an
  // unregistered origin fails every such fetch with a CSP violation before the network.
  it('carries the client-side subgraph origin', () => {
    const res = proxy(new NextRequest(new URL('http://localhost/')));
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).not.toBe('');
    expect(csp).toContain('https://api.studio.thegraph.com');
  });
});
