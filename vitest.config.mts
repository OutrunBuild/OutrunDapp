import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';
import type { Reporter } from 'vitest/node';
import { declaredRequirements } from './scripts/check-spec.mjs';

let filtered = false;
const requirementReporter: Reporter = {
  onInit(context) {
    filtered = Boolean(context.config.testNamePattern || context.config.tagsFilter);
  },
  onTestRunEnd(modules) {
    if (filtered) return;
    const incomplete: string[] = [];
    for (const module of modules) {
      const missing = declaredRequirements(module.moduleId);
      for (const suite of module.children.allSuites()) {
        if (!suite.name.startsWith('req.')) continue;
        missing.delete(suite.name);
        const tests = [...suite.children.allTests()];
        if (tests.length === 0) incomplete.push(suite.name + ' (empty)');
        for (const test of tests) {
          const state = test.result().state;
          if (state === 'skipped' || state === 'pending')
            incomplete.push(test.fullName + ' (' + state + ')');
        }
      }
      for (const id of missing) incomplete.push(id + ' (not collected)');
    }
    if (incomplete.length) {
      console.error('Incomplete requirement checks:\n' + incomplete.join('\n'));
      process.exitCode = 1;
    }
  },
};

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
    // Integration suites live beside unit tests but self-gate: the fork suites skip without
    // ANVIL_URL, the Postgres suite skips without DATABASE_URL_TEST, so a plain `pnpm test` needs
    // neither a local fork nor a database (architecture.md §11.3 runs them explicitly).
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    reporters: ['default', requirementReporter],
    setupFiles: ['./tests/setup.ts'],
  },
});
