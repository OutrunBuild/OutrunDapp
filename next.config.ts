import type { NextConfig } from 'next';

const API_FALLBACK_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox";

// One data source: the onchain adapter. Pages import `@/lib/data/site-data`, which re-exports
// the RPC/subgraph reads directly — no alias and no build-mode switch to flip.
const nextConfig: NextConfig = {
  // Optional isolated build directory: no repo script sets NEXT_DIST_DIR — set it explicitly on
  // BOTH `next build` and the server process (font-preload.tsx reads it at runtime) to keep a
  // throwaway build away from the running .next — rebuilding .next while a server serves from it
  // mixes old and new chunks. pnpm test:e2e builds nothing and drives an external server (playwright.config.ts).
  // `next build` also repoints two files at this directory: it adds <distDir>/types/**/*.ts to the
  // include of tsconfig.json (tracked) and rewrites next-env.d.ts to import its route types. Prefer
  // building in a throwaway copy of the tree; after an in-tree build, restore both files before
  // deleting the directory — a dangling next-env.d.ts raises no error under skipLibCheck.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // Next writes `X-Powered-By: Next.js` at its render exit, after headers() rules are applied — a
  // header rule would be overwritten, so this switch is the only removal path for the fingerprint.
  poweredByHeader: false,
  // next build must invoke the project's .bin/tsc (TS 7.1.2) for a real type check; type errors must not be ignored.
  experimental: {
    useTypeScriptCli: true,
    // Client router cache for dynamic segments (default 0 = never cached). Chain switches and
    // back/forward within 30s then render from the client cache instead of paying another
    // server render; the window matches the data layer's 30s config cache, so this introduces
    // no new staleness tier. Writes invalidate it via router.refresh() (the write pipeline).
    staleTimes: { dynamic: 30 },
  },
  images: {
    // Brand images are local static assets, kept out of the image optimization pipeline (avoids the sharp dependency)
    unoptimized: true,
  },
  async headers() {
    // Page CSP is built per request in proxy.ts. API and collector paths bypass the proxy, so a
    // static fail-closed policy is attached below: JSON responses ignore it, while an accidental
    // HTML response cannot execute scripts or load subresources.
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=63036000; includeSubDomains' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          // Fallback paired with proxy.ts's frame-ancestors 'none': only clients without
          // frame-ancestors support act on it, and no page here is meant to be framed.
          { key: 'X-Frame-Options', value: 'DENY' },
          // Keeps another site's opener from holding a reference to this window (XS-Leaks via
          // window.length, cross-window navigation). It must not be `same-origin`: the Coinbase
          // Wallet SDK reads this header and refuses to work when it is exactly that value;
          // `same-origin-allow-popups` keeps the site's own wallet popups working.
          // Verified against real MetaMask 13.60.0 — connected account, account cookie and the
          // single Privy iframe are all unchanged with the header set.
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
          // Refuses other origins' no-cors loads of this site's responses (existence probing through
          // load/error events, hotlinked fonts and images). `same-origin` needs no per-path exception:
          // every resource is consumed same-origin, and navigations are not governed by this header.
          { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
        ],
      },
      {
        // CJK font subset artifacts: filenames carry a content hash, safe to serve immutable
        source: '/fonts/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        // The coverage manifest URL carries no hash and changes on each re-cut, so it must not be immutable (only the
        // reconciliation gate reads the file; this header just prevents a future HTTP consumer from caching a year-old version)
        source: '/fonts/noto-sc-subset-chars.json',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' }],
      },
      ...['/brand/:path*', '/tokens/:path*', '/chains/:path*', '/nav/:path*', '/login/:path*'].map(
        (source) => ({
          source,
          headers: [
            {
              key: 'Cache-Control',
              value: 'public, max-age=86400, stale-while-revalidate=604800',
            },
          ],
        }),
      ),
      ...['/api/:path*', '/csp-report'].map((source) => ({
        source,
        headers: [{ key: 'Content-Security-Policy', value: API_FALLBACK_CSP }],
      })),
    ];
  },
};

export default nextConfig;
