// Next.js 16 proxy: generate a base64 nonce per request;
// the same nonce is written into the request x-nonce, the request CSP and the response CSP;
// site-wide dynamic rendering; ISR/PPR/static export are forbidden — cached output would replay a stale
// per-request nonce and break the CSP.
import { NextResponse, type NextRequest } from 'next/server';

import cspOrigins from './docs/security/csp-origins.json';
import { browserGraphOrigins, browserRpcOrigins } from './lib/web3/environment';
import {
  CSP_COLLECTOR_PATH,
  cspCollectorUrl,
  publicOrigin,
  sentryIngestOrigin,
  serverDsn,
} from './lib/monitoring/csp-report';

function buildNonce(): string {
  return Buffer.from(crypto.randomUUID()).toString('base64');
}

// The browser policy is assembled here; docs/security/csp-origins.json (the §14 registry) owns
// exactly three directive groups: connect-src / frame-src / child-src. Everything else
// (default/script/style/img/font/object/base-uri/form-action/frame-ancestors) is declared only in this
// function — never mirror it into the JSON, and register any new browser origin there first.
// Six-chain RPC/Graph exact origins stay server-side (the wallet provider serves browser calls);
// the RPC origins connect-src does carry are the public browser read channel
// (lib/web3/browser-rpc.ts). A chain leaving the chain set takes its origins out of the
// registry in the same change; csp-registry.test.ts locks connect-src to the browser endpoint
// table plus the named wallet/graph infrastructure, so a leftover origin fails there.
//
// Violation reporting: browsers post to this origin's own collector (`/csp-report`), which strips
// the URL query before forwarding — a CSP report carries the full document URL, and the Privy
// OAuth code or a search query lives there. `report-to` (Reporting API) and `report-uri` (the
// older form, still what most browsers implement) name the same group; Reporting-Endpoints and
// Report-To declare where the group points. The SDK's own direct uploads need the project origin
// in connect-src: it is parsed from the DSN at runtime and never written into the registry.
function collectorOrigin(request: NextRequest): string {
  // Behind a proxy or the platform router `request.nextUrl.origin` is the container host, which the
  // browser cannot reach; the configured public origin is what it must post to. Falling back to the
  // request origin keeps local development and a self-hosted single-origin deployment working.
  return publicOrigin() ?? request.nextUrl.origin;
}

function cspHeader(nonce: string, dev: boolean, origin: string): string {
  const scriptSrc = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    'https://challenges.cloudflare.com',
    ...(dev ? ["'unsafe-eval'"] : []), // development only
  ].join(' ');

  const directives = cspOrigins.directives as Record<string, string[]>;
  // Deduplicated: a runtime origin (the project ingest host from the DSN) may already be registered.
  const environmentOrigins = [...browserRpcOrigins(), ...browserGraphOrigins()];
  const join = (key: string, extra: string[] = []): string =>
    [
      ...new Set([
        ...directives[key],
        ...(key === 'connect-src' ? environmentOrigins : []),
        ...extra,
      ]),
    ].join(' ');
  const ingest = sentryIngestOrigin(serverDsn());
  const collector = cspCollectorUrl(origin);
  return [
    // Catch-all for every fetch directive not named below (manifest, media, prefetch): same-origin
    // instead of unconstrained. worker-src still resolves to the explicit child-src.
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${join('connect-src', ingest ? [ingest] : [])}`,
    `frame-src ${join('frame-src')}`,
    `child-src ${join('child-src')}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
    `report-to csp-endpoint; report-uri ${collector}`,
  ].join('; ');
}

// locale routing:
// language state still lives in the URL — en is prefix-less (internally rewritten to /en/**), zh carries the /zh prefix;
// the cookie only stores the returning-visitor preference, used for the '/' redirect
// (Googlebot has no cookie, so the canonical English content at '/' is unaffected).
const LOCALE_COOKIE = 'OUTRUN_LOCALE';

function localeRouting(request: NextRequest, requestHeaders: Headers, csp: string): NextResponse {
  const { pathname, search } = request.nextUrl;

  // Route handlers are not pages: they must reach their routes untouched, never be
  // rewritten into the locale tree. The collector has its own path; the data routes
  // (verse-tab, verse-write-refresh) share the /api prefix pass-through.
  if (
    pathname === CSP_COLLECTOR_PATH ||
    pathname === `${CSP_COLLECTOR_PATH}/` ||
    pathname === '/api' ||
    pathname.startsWith('/api/')
  ) {
    const passed = NextResponse.next({ request: { headers: requestHeaders } });
    // Same rule as every other branch: no proxy-issued response ships without a policy, even
    // though this route answers with no document for a policy to constrain.
    passed.headers.set('Content-Security-Policy', csp);
    reportingHeaders(passed, request);
    return passed;
  }

  // zh prefix: internally also rewritten to /en/**,
  // sharing the same route tree as the prefix-less shape — cross-language soft navigation hits the same-key client
  // cache and the page tree does not remount (form/chart/dialog component state is fully preserved). The display
  // language does not use a route segment; it is passed down via the x-locale request header
  // (the URL prefix remains the sole source of truth for language).
  if (pathname === '/zh' || pathname.startsWith('/zh/')) {
    requestHeaders.set('x-locale', 'zh');
    const target = new URL(
      `/en${pathname === '/zh' ? '' : pathname.slice(3)}${search}`,
      request.url,
    );
    // Request headers are not forwarded as response headers, so every rewrite response must set
    // the CSP explicitly — without this the rewritten page ships with no browser-facing CSP.
    const rewritten = NextResponse.rewrite(target, { request: { headers: requestHeaders } });
    rewritten.headers.set('Content-Security-Policy', csp);
    reportingHeaders(rewritten, request);
    return rewritten;
  }

  // /en/** addresses converge to the canonical prefix-less form.
  // Internal rewrites never re-enter the proxy, so this branch only sees external direct requests.
  // 307 so browsers do not cache the redirect (flip to 301 once URLs freeze at launch);
  // redirecting /en/** away also removes the URL surface a client-forged x-locale could pair with.
  // Both redirect branches set the CSP like the rewrites do (request headers are not forwarded):
  // a 307 renders no document, so this only keeps the proxy from ever issuing a site response
  // without a policy.
  if (pathname === '/en' || pathname.startsWith('/en/')) {
    const rest = pathname === '/en' ? '/' : pathname.slice(3);
    const redirected = NextResponse.redirect(new URL(`${rest}${search}`, request.url), 307);
    redirected.headers.set('Content-Security-Policy', csp);
    reportingHeaders(redirected, request);
    return redirected;
  }

  if (pathname === '/' && request.cookies.get(LOCALE_COOKIE)?.value === 'zh') {
    const redirected = NextResponse.redirect(new URL(`/zh${search}`, request.url));
    redirected.headers.set('Content-Security-Policy', csp);
    reportingHeaders(redirected, request);
    return redirected;
  }

  // All other page paths = English content: internally rewritten to /en/**, the URL bar stays prefix-less.
  // Unconditional overwrite: a client-preset x-locale must not impersonate the internal first-hop signal (internal
  // rewrite targets are always /en/** and never re-enter this branch; first-hop zh protection is the /en branch guard above).
  requestHeaders.set('x-locale', 'en');
  const target = new URL(`/en${pathname === '/' ? '' : pathname}${search}`, request.url);
  // Same as the /zh branch: request headers are not forwarded as response headers, so the rewrite
  // response must set the CSP explicitly or the prefix-less pages (the canonical entry) ship with none.
  const rewritten = NextResponse.rewrite(target, { request: { headers: requestHeaders } });
  rewritten.headers.set('Content-Security-Policy', csp);
  reportingHeaders(rewritten, request);
  return rewritten;
}

// The reporting group every response advertises. Both headers name the same group and the same
// URL; Reporting-Endpoints is the current form, Report-To the older one browsers still read. A 307
// carries them too — the next request needs a working endpoint as much as a 200 does.
function reportingHeaders(response: NextResponse, request: NextRequest): void {
  const endpoint = cspCollectorUrl(collectorOrigin(request));
  response.headers.set('Reporting-Endpoints', `csp-endpoint="${endpoint}"`);
  response.headers.set(
    'Report-To',
    JSON.stringify({
      group: 'csp-endpoint',
      max_age: 10886400,
      endpoints: [{ url: endpoint }],
    }),
  );
}

export function proxy(request: NextRequest) {
  const nonce = buildNonce();
  const dev = process.env.NODE_ENV === 'development';
  const csp = cspHeader(nonce, dev, collectorOrigin(request));

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  return localeRouting(request, requestHeaders, csp);
}

export const config = {
  // fonts/ = CJK font subset artifacts (public/**, must load via their exact URLs, no locale
  // rewrite). API handlers return JSON or empty responses and never need a document nonce; the
  // collector answers 204/405. They stay out of the proxy so page CSP/nonce assembly is not paid
  // per API call. next.config.ts attaches a static fail-closed CSP to these paths, so a future
  // HTML route cannot execute scripts without an explicit policy change.
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.png$|.*\\.webp$|.*\\.ico$|.*\\.svg$|fonts/|api/|api$|csp-report/|csp-report$).*)',
  ],
};
