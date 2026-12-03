import type { NextConfig } from 'next';

// One data source: the onchain adapter. Pages import `@/lib/data/site-data`, which re-exports
// the RPC/subgraph reads directly — no alias and no build-mode switch to flip.
const nextConfig: NextConfig = {
  // Optional isolated build directory: no repo script sets NEXT_DIST_DIR — set it explicitly on
  // BOTH `next build` and the server process (font-preload.tsx reads it at runtime) to keep a
  // throwaway build away from the running .next — rebuilding .next while a server serves from it
  // mixes old and new chunks. pnpm test:e2e builds nothing and drives an external server (playwright.config.ts).
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // next build must invoke the project's .bin/tsc (TS 7.0.2) for a real type check; type errors must not be ignored.
  experimental: {
    useTypeScriptCli: true,
    // Client router cache for dynamic segments (default 0 = never cached). Chain switches and
    // back/forward within 30s then render from the client cache instead of paying another
    // server render; the window matches the data layer's 30s config cache, so this introduces
    // no new staleness tier. Writes invalidate it via router.refresh() (the write pipeline).
    staleTimes: { dynamic: 30 },
  },
  typescript: {
    // ignoreBuildErrors: true must never appear
  },
  images: {
    // Brand images are local static assets, kept out of the image optimization pipeline (avoids the sharp dependency)
    unoptimized: true,
  },
  async headers() {
    // CSP is not configured here: proxy.ts builds it per request and ships it on every rewritten response
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=63036000; includeSubDomains' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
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
    ];
  },
};

export default nextConfig;
