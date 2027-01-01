// ESLint 10 flat config; typed lint uses the `typescript` package, which package.json aliases (link:) to
// vendor/typescript-bridge — the dual-compiler bridge: bin/tsc is the TS 7.1.2 CLI, the programmatic API is
// TS 6.0.3. Type checking is owned separately by the TS 7 CLI.
// ignores aligns with the .gitignore surface (ESLint does not read .gitignore): build artifacts (all .next* variants),
// test artifacts (coverage, playwright-report, test-results), evidence binaries/frozen snapshots, local tooling
// dot-directories, the vendor frozen bridge — the lint surface narrows to source code and in-repo scripts.
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // Global excludes must live in their own object (sharing an object with rules changes the semantics to "these rules
  // apply only to these files" — the original single-object form never took effect; node_modules was covered only by
  // ESLint's built-in default ignores)
  {
    ignores: [
      'node_modules/**',
      '.next*/**',
      'out/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      '.agents/**',
      '.claude/**',
      '.codebuddy/**',
      '.dsh/**',
      '.pi/**',
      '.pi-glla/**',
      '.zcode/**',
      '.impeccable/**',
      '.worktrees/**',
      // local review-workflow state (fully gitignored — findings/tools/logs never ship)
      'docs/review/**',
      'vendor/**',
      // AssemblyScript mapping sources + graph codegen output: compiled by @graphprotocol/graph-cli,
      // outside the TS 7 / eslint toolchain (graph build is the gate for these)
      'subgraph/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      // Function parameters starting with `_` are intentional placeholders (e.g. signal-ui's empty SourceRef/LayoutNotes implementations)
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // spec §13 data-boundary lint, narrowed to the documented design (AGENTS.md: components take
    // data only via the site-data facade): value-imports of the raw @/lib/data server modules are
    // forbidden. The allowlist is the sanctioned surface — the facade, client-safe pure modules
    // (types / verse-sort / graph/graph-port) and the 'use server' action modules (their value
    // imports become action references; the module body never ships). Everything else under
    // @/lib/data is the server read path and would drag server-only modules into the client
    // bundle. `import type` stays free everywhere (allowTypeImports).
    files: ['components/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex:
                '^@/lib/data(/(?!site-data([./]|$)|types([./]|$)|verse-sort([./]|$)|graph/graph-port([./]|$)|registration-spread([./]|$)|verse-reads([./]|$)|hub-registration-reads([./]|$)).+)?$',
              message:
                'value-importing raw @/lib/data server modules is forbidden in components: use the site-data facade, a "use server" action module, or import type only (AGENTS.md data boundary, spec §13)',
              allowTypeImports: true,
            },
            {
              regex: '^(?:@/lib/web3/chains|(?:/[^/]+)*/lib/web3/chains)\\.server$',
              message:
                'client components must not import the server-only chain config resolver; use @/lib/web3/chains or @/lib/web3/environment',
              allowTypeImports: true,
            },
          ],
        },
      ],
    },
  },
);
