import { defineConfig } from '@playwright/test';

// Layer-3 wallet-boundary suite: a REAL built page (onchain dev server) driven through an
// injected spec-shaped wallet, executing against a forked chain. Separate from the smoke + axe
// e2e config on purpose — this suite never boots a build of its own (no webServer) and only
// runs when explicitly gated:
//
//   anvil --fork-url https://sepolia.gateway.tenderly.co --port 8545
//   WALLET_E2E=1 ANVIL_URL=http://127.0.0.1:8545 VERSE_ID=<id> BASE_URL=http://localhost:3000 \
//     pnpm exec playwright test --config playwright.wallet.config.ts
//
// BASE_URL must point at a running onchain server (pnpm dev with the
// onchain env); the suite does not manage server lifecycle.
// The fork upstream must serve archive state for the whole run (a full pass takes a quarter
// of an hour and more): anvil reads account and storage state at its pinned fork block, so a
// recent-only endpoint such as publicnode (eth_getProof within a few dozen blocks of head)
// fails every fresh burner and uncached contract that far in — anvil_setBalance and the action
// leg then error with "Archive requests require a personal token".
// Under `next dev` that origin has to be http://localhost:3000 exactly: Next blocks its dev
// resources for origins outside allowedDevOrigins (a 127.0.0.1 page never hydrates, so the
// header Login stays a disabled placeholder), and Privy only lets its iframe be framed by the
// origins registered for the app. VERSE_ID must name a verse the deployed subgraph indexes
// whose stage is still Genesis on the forked chain: the page is subgraph-only, while the
// contract's genesis()/preorder() check the stage alone (a passed endTime closes nothing
// until changeStage).
// Fail closed on a silent port-3000 fallback: with BASE_URL unset the suite would drive
// whatever occupies 3000 through onchain assertions.
if (!process.env.BASE_URL) {
  throw new Error(
    'BASE_URL must point at a running onchain server (see header comment for the invocation)',
  );
}
const BASE = process.env.BASE_URL;

export default defineConfig({
  testDir: 'e2e',
  testMatch: 'wallet-*.spec.ts',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  retries: 2, // Privy's iframe connect is flaky under automation — wholesale test retries absorb it
  reporter: [['list']],
  use: {
    baseURL: BASE,
    colorScheme: 'dark',
  },
});
