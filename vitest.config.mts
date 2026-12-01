import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// Unit tests are pinned to tests/unit: *.spec.ts under e2e/ belongs to Playwright (pnpm test:e2e);
// without pinning, vitest's default include (**/*.spec.ts) would pick them up and they would fail under jsdom
export default defineConfig({
  resolve: {
    // Mirrors tsconfig paths (@/* → ./*): required when component-level tests import product modules containing @/ imports
    alias: {
      '@': fileURLToPath(new URL('./', import.meta.url)),
      // `server-only` throws under its default export condition; Next's server runtime resolves
      // the react-server build (empty.js) instead. Vitest does not set that condition, so point
      // the marker at the same no-op module for unit tests.
      'server-only': fileURLToPath(new URL('./node_modules/server-only/empty.js', import.meta.url)),
    },
  },
  test: {
    // Integration suites live beside unit tests but self-gate: the two fork suites skip without
    // ANVIL_URL, the Postgres suite skips without DATABASE_URL_TEST, so a plain `pnpm test` needs
    // neither a local fork nor a database (architecture.md §11.3 runs them explicitly).
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
  },
});
