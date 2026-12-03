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
