import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, type NextResponse } from 'next/server';

import cspOrigins from '../../docs/security/csp-origins.json';
import { browserRpcOrigins } from '../../lib/web3/browser-rpc';
import { proxy } from '../../proxy';

// Registry scope lock: docs/security/csp-origins.json carries only the directive groups
// proxy.ts joins. Every other directive lives in proxy.ts alone, so a group mirrored back into
// the JSON would silently do nothing (font-src had already diverged this way) — fail here instead.
const CONSUMED = ['child-src', 'connect-src', 'frame-src'];

const directives = cspOrigins.directives as Record<string, string[]>;

// name → source-list tokens for every directive of an emitted policy. The per-request nonce is a
// placeholder, so script-src is comparable like any other directive.
function policy(csp: string): Record<string, string[]> {
  const entries = csp
    .split(';')
    .map((part) => part.trim().replace(/'nonce-[^']*'/, "'nonce-NONCE'"))
    .filter(Boolean)
    .map((part) => part.split(/\s+/))
    .map(([name = '', ...tokens]) => [name, tokens]);
  return Object.fromEntries(entries);
}

// Every directive proxy.ts owns, as emitted for a plain request; connect/frame/child come from the
// registry (the lock below).
const OWNED_DIRECTIVES: Record<string, string[]> = {
  // the catch-all for every fetch directive the header does not name (manifest, media, prefetch):
  // 'self' keeps an unlisted resource class same-origin instead of unconstrained
  'default-src': ["'self'"],
  // the challenge host is script-src's twin of the registry's frame-src/child-src entry
  'script-src': [
    "'self'",
    "'nonce-NONCE'",
    "'strict-dynamic'",
    'https://challenges.cloudflare.com',
  ],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:'],
  'font-src': ["'self'", 'data:'],
  'frame-ancestors': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'self'"],
  'object-src': ["'none'"],
  // violation reports go to the site's own collector and nowhere else: a report carries the full
  // document URL, which only this collector strips before forwarding
  'report-to': ['csp-endpoint'],
  'report-uri': ['http://localhost/csp-report'],
};

// the proxy-owned directives of an emitted policy, keyed by the snapshot's names (a missing one is [])
function ownedDirectives(csp: string): Record<string, string[]> {
  const emitted = policy(csp);
  return Object.fromEntries(
    Object.keys(OWNED_DIRECTIVES).map((name): [string, string[]] => [name, emitted[name] ?? []]),
  );
}

// The response for a plain http://localhost request with the deployment variables cleared, so no
// runtime origin (the DSN) and no public origin (APP_ORIGIN, the Vercel variables) is mixed in.
function plainResponse(): NextResponse {
  const names = [
    'SENTRY_DSN',
    'NEXT_PUBLIC_SENTRY_DSN',
    'APP_ORIGIN',
    'VERCEL_PROJECT_PRODUCTION_URL',
    'VERCEL_URL',
  ];
  const saved = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  try {
    return proxy(new NextRequest(new URL('http://localhost/')));
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const plainPolicy = (): string => plainResponse().headers.get('content-security-policy') ?? '';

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
  // NODE_ENV is pinned as in proxy-locale.test.ts: the development profile adds 'unsafe-eval' to
  // script-src, and vitest only defaults NODE_ENV to 'test' when the shell has not exported it.
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('declares exactly the directive groups proxy.ts consumes', () => {
    expect(Object.keys(directives).sort()).toEqual([...CONSUMED].sort());
  });

  // The registry groups reach the response as written, and nothing joins them on the way out: an
  // origin appended in proxy.ts would widen frame-src/child-src/connect-src while the registry
  // stays clean. The Sentry cases below lock the one runtime addition, connect-src's ingest origin.
  it('emits every registered group verbatim in the response CSP', () => {
    const emitted = policy(plainPolicy());
    for (const key of CONSUMED) {
      expect(emitted[key]).toEqual(directives[key]);
    }
  });

  // Header directive-set pin (reverse of the registry lock): the emitted directive list is the
  // registered security posture. worker-src/manifest-src are deliberately absent (registered gap
  // — filling in is tied to the first consuming feature landing in the same round). A class the
  // header does not name already resolves to default-src (workers to the explicit child-src), so
  // adding a directive moves a class onto its own list and dropping one loosens the policy — both
  // without a review of what it governs. Fail here instead.
  it('emits exactly the pinned directive set (no silent tightening or loosening)', () => {
    const csp = plainPolicy();
    expect(csp).not.toBe('');
    const names = csp.split(';').map((part) => part.trim().split(/\s+/)[0]);
    expect(names.sort()).toEqual(
      [
        'default-src',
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

  // Value pin for every directive proxy.ts owns. The names lock above cannot see a loosened value,
  // and loosening is the direction no violation report ever surfaces. 'unsafe-inline' on style-src
  // is load-bearing on both surfaces it covers — pages render inline style attributes (meters,
  // split bars, gauge fills) and react-easy-crop injects a nonce-less <style> into the launch crop
  // dialog. A style nonce is unreachable: nonces are assembled only into script-src and the
  // response CSP carries exactly one (architecture §14). Widening or tightening any value here
  // must land in the same change.
  it('pins the value of every proxy-owned directive', () => {
    const res = plainResponse();
    expect(ownedDirectives(res.headers.get('content-security-policy') ?? '')).toEqual(
      OWNED_DIRECTIVES,
    );
    // the report group names that one collector in both header forms
    expect(res.headers.get('reporting-endpoints')).toBe(
      'csp-endpoint="http://localhost/csp-report"',
    );
    expect(JSON.parse(res.headers.get('report-to') ?? 'null') as Record<string, unknown>).toEqual({
      group: 'csp-endpoint',
      max_age: 10886400,
      endpoints: [{ url: 'http://localhost/csp-report' }],
    });
  });

  it('sees a loosened or dropped directive', () => {
    const csp = plainPolicy();
    for (const loosened of [
      csp.replace("object-src 'none'", 'object-src *'),
      csp.replace("form-action 'self'; ", ''),
      csp.replace(' https://challenges.cloudflare.com', ''),
      csp.replace(
        'report-uri http://localhost/csp-report',
        'report-uri http://localhost/csp-report https://unregistered.example',
      ),
    ]) {
      expect(ownedDirectives(loosened)).not.toEqual(OWNED_DIRECTIVES);
    }
    expect(
      policy(csp.replace('frame-src ', 'frame-src https://unregistered.example '))['frame-src'],
    ).not.toEqual(directives['frame-src']);
  });

  // §14's single-nonce contract at unit speed: check-csp-policy proves it against a production
  // preview, but a second nonce (a style nonce is the tempting one) must fail before the build.
  it('emits exactly one nonce in the response CSP', () => {
    const res = proxy(new NextRequest(new URL('http://localhost/')));
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp.match(/'nonce-[^']*'/g) ?? []).toHaveLength(1);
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
