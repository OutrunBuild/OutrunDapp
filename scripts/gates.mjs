// Delivery gate catalog — the single machine source for "what must pass".
//
// AGENTS.md carries no command table: it points here. `pnpm gates` runs the listed
// levels in order, `pnpm gates --list` prints them with the one-line reason. Gates that
// are already wrapped by vitest (`tests/unit/contract-gates.test.ts` plus the per-area
// suites) are covered by `daily.test` and deliberately not repeated.
//
// Adding a gate: append an entry, wire the negative-path case into
// `tests/unit/contract-gates.test.ts` (or `agent-text.test.ts`), and delete any prose
// that said the same thing.

/** @typedef {{ id: string, argv: string[], why: string }} Gate */

/** @type {Gate[]} */
export const DAILY = [
  { id: 'typecheck', argv: ['pnpm', 'typecheck'], why: 'TS 7.1.2 CLI is the type authority' },
  { id: 'lint', argv: ['pnpm', 'lint'], why: 'import allowlist, unused args, repo-wide style' },
  {
    id: 'test',
    argv: ['pnpm', 'test'],
    why: 'unit + component + every contract gate wrapped in vitest',
  },
];

/** @type {Gate[]} */
export const DELIVERY = [
  { id: 'format', argv: ['pnpm', 'exec', 'prettier', '--check', '.'], why: 'formatting drift' },
  {
    id: 'runtime',
    argv: ['node', 'scripts/check-runtime.mjs', '--strict'],
    why: 'Node/pnpm exact pins',
  },
  {
    id: 'manifest',
    argv: ['node', 'scripts/check-environment-manifests.mjs'],
    why: 'environment topology/deployments/network.json consistency + cross-env rejection',
  },
  {
    id: 'abi',
    argv: ['node', 'scripts/check-abi-manifest.mjs'],
    why: 'ABI manifest schema/SHA256/EIP-55 cross-consistency, offline',
  },
  {
    id: 'csp-static',
    argv: ['node', 'scripts/check-csp-policy.mjs', '--self-test'],
    why: 'the nonce policy checker itself still rejects each bad shape',
  },
  {
    id: 'commit-msg',
    argv: ['node', 'scripts/check-commit-message.mjs', '--last'],
    why: 'HEAD subject is type(scope): summary',
  },
  {
    id: 'subgraph',
    argv: ['pnpm', 'test:subgraph'],
    why: 'matchstick mapping suite after codegen',
  },
  {
    id: 'build',
    argv: ['pnpm', 'build'],
    why: 'production build; also required before the bundle-leak scan has effect',
  },
  {
    id: 'architecture',
    argv: ['node', 'scripts/check-architecture-compliance.mjs'],
    why: 'version pins, compiler bridge, click-path session, Privy boundary, client bundle leak (live only after build)',
  },
  {
    id: 'deps',
    argv: ['pnpm', 'node', 'scripts/check-dependency-audit.mjs'],
    why: 'production advisories unregistered/expired (network: npm audit endpoint)',
  },
];

/** @type {Gate[]} */
const MANUAL = [
  {
    id: 'spec',
    argv: ['pnpm', 'check:spec', '--base', '<revision>'],
    why: 'compare requirement removals against the review base',
  },
  {
    id: 'source-drift',
    argv: ['pnpm', 'check:source-drift', '--upstream'],
    why: 'verify pinned sources and review local upstream changes with sibling repositories',
  },
  {
    id: 'e2e',
    argv: ['pnpm', 'test:e2e'],
    why: 'smoke + axe against a running on-chain server (E2E_BASE_URL); no pixel baseline',
  },
  {
    id: 'csp-live',
    argv: ['node', 'scripts/check-csp-policy.mjs', '--base-url', '<url>'],
    why: 'three nonce criteria against a served production build',
  },
];

const LEVELS = { daily: DAILY, delivery: DELIVERY, manual: MANUAL };

/** Print the catalog; the agent-facing replacement for the old §7.2 prose table. */
export function formatCatalog() {
  const lines = [];
  for (const [level, gates] of Object.entries(LEVELS)) {
    lines.push(`${level}:`);
    for (const gate of gates) {
      lines.push(`  ${gate.id.padEnd(13)} ${gate.argv.join(' ').padEnd(58)} ${gate.why}`);
    }
  }
  return lines.join('\n');
}
