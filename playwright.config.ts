import { defineConfig } from '@playwright/test';

// Testnet smoke + axe suite. The site has one data source (live RPC/subgraph), so there is no
// deterministic sample build to screenshot: this config drives a running onchain server and
// asserts structure + accessibility, never pixels.
//
//   E2E_BASE_URL=http://localhost:3000 pnpm test:e2e
//
// The server is not managed here (same contract as playwright.wallet.config.ts); start it with
// `pnpm dev` or `pnpm build && pnpm start` and point E2E_BASE_URL at it. Under `pnpm dev` the
// origin must be localhost exactly: next dev blocks its runtime resources for other origins, so
// a 127.0.0.1 page never hydrates. Fail closed when the variable is missing instead of silently
// driving whatever occupies a default port.
if (!process.env.E2E_BASE_URL) {
  throw new Error(
    'E2E_BASE_URL must point at a running onchain server (e.g. http://localhost:3000)',
  );
}
const BASE = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: 'e2e',
  // The wallet fork suite needs a forked chain + an onchain server (playwright.wallet.config.ts).
  // Collected here it can only ever skip, or — with WALLET_E2E left in the shell — drive fork
  // cases against the smoke server. Excluded at the config layer.
  testIgnore: 'wallet-*.spec.ts',
  timeout: 60_000,
  fullyParallel: true,
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 3,
  retries: process.env.CI ? 2 : 1,
  reporter: [['list']],
  use: {
    baseURL: BASE,
    colorScheme: 'dark',
  },
  projects: [
    { name: 'desktop-1280', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'tablet-860', use: { viewport: { width: 860, height: 900 } } },
    {
      name: 'mobile-390',
      use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    },
  ],
});
