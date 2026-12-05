// Contract gate unit tests: the contract-gate checkers wrapped in vitest, so a single
// `pnpm test` covers every gate and pre-push/CI reuse this suite. All
// checkers are read-only and exit non-zero on failure.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// stdio must be piped explicitly: execFileSync's sync-exec default forwards the child's
// stderr to this process's terminal, so every negative-path FAIL report would leak into
// the vitest output even though failureStderr() reads it off the thrown error
const run = (script: string) =>
  execFileSync(process.execPath, [join(repo, 'scripts', script)], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
const runIn = (cwd: string, script: string) =>
  execFileSync(process.execPath, [join(repo, 'scripts', script)], {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
const failureStderr = (cwd: string, script: string) => {
  try {
    runIn(cwd, script);
    return '';
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    return typeof stderr === 'string' ? stderr : String(stderr ?? error);
  }
};
// throwaway tree for check-css-class-usage: one consumed class in source plus whatever the stylesheet adds
const classTree = (dir: string, css: string, pattern: string) => {
  mkdirSync(join(dir, 'app'), { recursive: true });
  mkdirSync(join(dir, 'components'), { recursive: true });
  mkdirSync(join(dir, 'lib'), { recursive: true });
  mkdirSync(join(dir, 'tests', 'support'), { recursive: true });
  writeFileSync(join(dir, 'app', 'globals.css'), css);
  writeFileSync(
    join(dir, 'components', 'x.tsx'),
    'export const X = () => <span className="live-class" />;\n',
  );
  writeFileSync(
    join(dir, 'tests', 'support', 'css-class-allowlist.json'),
    JSON.stringify({ dynamic: [{ pattern, reason: 'fixture' }], external: [] }),
  );
};

describe('contract gates (design bare values / contrast / design docs / architecture compliance / CJK font subset / CJK copy literals / copy punctuation / subgraph test coverage / subgraph network mapping / CSS class usage / IDREF targets)', () => {
  it('check-design-bare-values: zero bare values in product code', () => {
    expect(run('check-design-bare-values.mjs')).toContain('0 hits');
  });
  it('check-design-contrast: all tokens.css contrast pairs pass', () => {
    expect(run('check-design-contrast.mjs')).toContain('all pairs pass');
  });
  it('check-design-docs: docs carry no duplicate rows, overlong lines, narrative dates, numbered decision references, or misshapen table rows', () => {
    // components.md §6 updated by appending a row instead of rewriting the
    // existing one → the registry keeps two versions of the same pattern
    // a content pipe (`a|b` in backticks) or a skipped middle column → cells are
    // dropped or shifted one column left when the table renders
    expect(run('check-design-docs.mjs')).toContain('all checks passed');
  });
  it('check-design-docs: every predicate passes its positive and negative self-test cases', () => {
    const selfTest = execFileSync(
      process.execPath,
      [join(repo, 'scripts', 'check-design-docs.mjs'), '--self-test'],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    expect(selfTest).not.toContain('FAIL');
    expect(selfTest.match(/^PASS /gm)?.length).toBe(34);
  });
  it('check-architecture-compliance: architecture compliance OK', () => {
    expect(run('check-architecture-compliance.mjs')).toContain('compliance OK');
  });
  it('check-architecture-compliance: superset and range pins fail the exact-equality version gate', () => {
    // The gate compares pinned versions by equality. A substring regression (matching with
    // `includes` again) would accept `1.62.10` for `1.62.1` while every real pin stays exact,
    // so only a failure-path assertion on the problem line itself can catch it. A bare tmpdir
    // also fails on the missing workspace files, which is why the assertion targets the
    // version-gate message, not the exit code.
    const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    const dir = mkdtempSync(join(tmpdir(), 'version-gate-'));
    try {
      for (const pinned of ['1.62.10', '^1.62.1']) {
        writeFileSync(
          join(dir, 'package.json'),
          JSON.stringify({
            ...pkg,
            devDependencies: { ...pkg.devDependencies, '@playwright/test': pinned },
          }),
        );
        expect(failureStderr(dir, 'check-architecture-compliance.mjs')).toContain(
          `the version allowlist: devDependencies.@playwright/test=${pinned} not pinned to 1.62.1`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-cjk-subset: all site copy characters covered by the font subset', () => {
    // Copy edited without re-running `pnpm build:cjk-font` to re-cut the
    // subset → new Han chars fall back to system fonts → this gate goes red
    expect(run('check-cjk-subset.mjs')).toContain('reconciliation passed');
  });
  it('check-cjk-copy: no hardcoded CJK literals outside the copy dictionary', () => {
    // Component-level hardcoded Chinese is invisible to the font-subset corpus
    // (copy.ts + samples) → an uncovered glyph falls back to system fonts with
    // every other gate green → this gate owns the dictionary contract
    expect(run('check-cjk-copy.mjs')).toContain('0 hits');
  });
  it('check-copy-punctuation: no semicolons in user-visible copy', () => {
    // copy-and-i18n.md §2 bans semicolons in en and zh copy; the gate scans the
    // dictionary and the showcase label table so the rule cannot drift back through a
    // new string. The scanned-count floor keeps a broken walk from passing vacuously.
    const output = run('check-copy-punctuation.mjs');
    expect(output).toContain('0 hits');
    const scanned = /scanned (\d+) files \/ (\d+) string literals/.exec(output);
    expect(scanned).not.toBeNull();
    expect(Number(scanned?.[1])).toBe(2);
    expect(Number(scanned?.[2])).toBeGreaterThan(1000);
  });
  it('check-subgraph-test-coverage: every manifest-wired handler module is imported by a matchstick test', () => {
    const output = run('check-subgraph-test-coverage.mjs');
    expect(output).toContain('subgraph test coverage OK');
    // The wired-module floor keeps a broken manifest walk from passing vacuously — nothing
    // parsed means nothing to require, which would read as a silent OK.
    const wired = /(\d+) handler modules wired/.exec(output);
    expect(wired).not.toBeNull();
    expect(Number(wired?.[1])).toBeGreaterThanOrEqual(12);
  });
  it('check-subgraph-test-coverage: a wired module no test imports fails the gate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'subgraph-coverage-'));
    try {
      mkdirSync(join(dir, 'subgraph', 'src'), { recursive: true });
      mkdirSync(join(dir, 'subgraph', 'tests'), { recursive: true });
      writeFileSync(
        join(dir, 'subgraph', 'subgraph.fixture.yaml'),
        'dataSources:\n  - kind: ethereum\n    mapping:\n      file: src/orphan.ts\n',
      );
      writeFileSync(
        join(dir, 'subgraph', 'src', 'orphan.ts'),
        'export function handleOrphan(): void {}\n',
      );
      // a test importing some other module must not satisfy the gate for `orphan`
      writeFileSync(
        join(dir, 'subgraph', 'tests', 'other.test.ts'),
        "import { handleOther } from '../src/other';\n",
      );
      expect(failureStderr(dir, 'check-subgraph-test-coverage.mjs')).toContain(
        'subgraph module without a test import: orphan',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-subgraph-network-mapping: NETWORKS and the utils.ts branches name the same networks', () => {
    const output = run('check-subgraph-network-mapping.mjs');
    expect(output).toContain('subgraph network mapping OK');
    // The network floor keeps an unreadable table from passing vacuously — nothing parsed means
    // nothing to compare, which would read as a silent OK.
    const networks = /(\d+) networks/.exec(output);
    expect(networks).not.toBeNull();
    expect(Number(networks?.[1])).toBeGreaterThanOrEqual(3);
  });
  it('check-subgraph-network-mapping: a network on one side only, an undeclared manifest network, or an unreadable table, fails the gate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'subgraph-networks-'));
    try {
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dir, 'subgraph', 'src'), { recursive: true });
      writeFileSync(
        join(dir, 'scripts', 'gen-subgraph-config.mjs'),
        [
          'const NETWORKS = [',
          "  { key: 'sepolia', chainId: '11155111', file: 'ethereum-sepolia' },",
          // key order inside an entry must not decide whether the gate sees the entry
          "  { chainId: '84532', key: 'base-sepolia', file: 'base-sepolia' },",
          '];',
          '',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'subgraph', 'src', 'utils.ts'),
        [
          'export function chainId(): string {',
          '  const network = dataSource.network();',
          "  if (network == 'sepolia') return '11155111';",
          "  if (network == 'chapel') return '97';",
          '  return network;',
          '}',
          '',
          'export function chainIdInt(): i32 {',
          '  const network = dataSource.network();',
          "  if (network == 'sepolia') return 11155111;",
          "  if (network == 'chapel') return 97;",
          '  return 0;',
          '}',
          '',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'subgraph', 'subgraph.base-sepolia.yaml'),
        '    network: base-sepolia\n',
      );
      // quoted or commented the value may be — a network line the gate skips is a network it
      // never checks
      writeFileSync(
        join(dir, 'subgraph', 'subgraph.bnb-testnet.yaml'),
        '    network: "chapel" # retired\n',
      );
      const stderr = failureStderr(dir, 'check-subgraph-network-mapping.mjs');
      // declared in NETWORKS, missing from the mapping
      expect(stderr).toContain(
        'subgraph/src/utils.ts: no chainId() branch for network "base-sepolia"',
      );
      expect(stderr).toContain(
        'subgraph/src/utils.ts: no chainIdInt() branch for network "base-sepolia"',
      );
      // mapped, but no longer declared
      expect(stderr).toContain(
        'subgraph/src/utils.ts: chainId() maps "chapel", which NETWORKS does not declare',
      );
      expect(stderr).toContain(
        'subgraph/src/utils.ts: chainIdInt() maps "chapel", which NETWORKS does not declare',
      );
      // a manifest left behind by a retired network
      expect(stderr).toContain(
        'subgraph/subgraph.bnb-testnet.yaml: network "chapel" is not declared in NETWORKS',
      );

      // an entry without both fields makes the whole table unreadable rather than smaller
      writeFileSync(
        join(dir, 'scripts', 'gen-subgraph-config.mjs'),
        [
          'const NETWORKS = [',
          "  { key: 'sepolia', chainId: '11155111', file: 'ethereum-sepolia' },",
          "  { key: 'base-sepolia', file: 'base-sepolia' },",
          '];',
          '',
        ].join('\n'),
      );
      expect(failureStderr(dir, 'check-subgraph-network-mapping.mjs')).toContain(
        'cannot read NETWORKS',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-css-class-usage: every class in globals.css has a product consumer or an allowlist registration', () => {
    // A refactor that drops a component's last consumer used to leave its rules in the global
    // stylesheet — shipped on every page and still reading as an available pattern in the registry.
    // The token floor keeps a broken walk from passing vacuously: an unreadable stylesheet would
    // otherwise read as a silent OK.
    const output = run('check-css-class-usage.mjs');
    expect(output).toContain('css class usage OK');
    const tokens = /(\d+) class tokens/.exec(output);
    expect(tokens).not.toBeNull();
    expect(Number(tokens?.[1])).toBeGreaterThanOrEqual(800);
  });
  it('check-css-class-usage: a registered runtime-composed class passes; keyframe steps and quoted attribute values are not classes', () => {
    // composed--1 has no literal in source and only passes through its registration
    const dir = mkdtempSync(join(tmpdir(), 'css-class-usage-'));
    try {
      classTree(
        dir,
        [
          '.live-class {',
          '  color: red;',
          '}',
          '',
          ".live-class[data-x='a.dot'] {",
          '  color: blue;',
          '}',
          '',
          '.composed--1 {',
          '  color: red;',
          '}',
          '',
          '@media (max-width: 30rem) {',
          '  .composed--1 {',
          '    color: blue;',
          '  }',
          '}',
          '',
          '@keyframes pulse {',
          '  from {',
          '    opacity: 0;',
          '  }',
          '}',
          '',
        ].join('\n'),
        '^composed--\\d$',
      );
      expect(runIn(dir, 'check-css-class-usage.mjs')).toContain(
        'css class usage OK: 2 class tokens, 1 live, 1 dynamic, 0 external (1 source files scanned)',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-css-class-usage: an unconsumed class and a stale registration both fail the gate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'css-class-usage-'));
    try {
      // .dead-class is referenced twice (base + media) and reported once, at its first line
      classTree(
        dir,
        [
          '.live-class {',
          '  color: red;',
          '}',
          '',
          '.dead-class {',
          '  color: red;',
          '}',
          '',
          '@media (max-width: 30rem) {',
          '  .dead-class {',
          '    color: blue;',
          '  }',
          '}',
          '',
          '@keyframes pulse {',
          '  from {',
          '    opacity: 0;',
          '  }',
          '}',
          '',
        ].join('\n'),
        '^stale-',
      );
      const stderr = failureStderr(dir, 'check-css-class-usage.mjs');
      expect(stderr).toContain(
        'app/globals.css:5 .dead-class: no consumer under app/, components/, lib/ — delete the rule, or register the token in tests/support/css-class-allowlist.json',
      );
      expect(stderr).toContain(
        'tests/support/css-class-allowlist.json: dynamic[0] /^stale-/ matches no class in app/globals.css — remove the registration',
      );
      expect(stderr).toContain(
        'css class usage failed: 1 class token(s) without a consumer, 1 other problem(s)',
      );
      expect(stderr).not.toContain('live-class');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-idref-targets: every literal ARIA/label id reference resolves to a literal id', () => {
    // A dangling aria-labelledby / aria-describedby / htmlFor silently drops the association and
    // axe reports it as `incomplete`, not a violation — e2e/a11y.spec.ts diffs violations only,
    // so this class of defect has no other gate. The reference floor keeps a broken walk from
    // passing vacuously.
    const output = run('check-idref-targets.mjs');
    expect(output).toContain('idref targets OK');
    const refs = /(\d+) literal reference\(s\)/.exec(output);
    expect(refs).not.toBeNull();
    expect(Number(refs?.[1])).toBeGreaterThanOrEqual(30);
  });
  it('check-idref-targets: a dangling label/description target and a dangling htmlFor both fail the gate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idref-targets-'));
    try {
      mkdirSync(join(dir, 'app'), { recursive: true });
      mkdirSync(join(dir, 'components'), { recursive: true });
      mkdirSync(join(dir, 'lib'), { recursive: true });
      writeFileSync(
        join(dir, 'components', 'probe.tsx'),
        [
          'export const Probe = ({ flag }: { flag: boolean }) => (',
          '  <section aria-labelledby="missing-title">',
          '    <h2 id="present-title">x</h2>',
          '    <label htmlFor="ghost-input">L</label>',
          '    <input id="real-input" aria-describedby={flag ? \'help-one\' : undefined} />',
          '    <span id="help-one" />',
          '    <div aria-controls={`row-${1}`} />',
          '  </section>',
          ');',
          '',
        ].join('\n'),
      );
      const stderr = failureStderr(dir, 'check-idref-targets.mjs');
      expect(stderr).toContain(
        'components/probe.tsx:2: aria-labelledby="missing-title" names an id no element',
      );
      expect(stderr).toContain(
        'components/probe.tsx:4: htmlFor="ghost-input" names an id no element',
      );
      // resolved ids and the ternary literal stay clean; the composed template is skipped whole
      expect(stderr).not.toContain('help-one');
      expect(stderr).not.toContain('present-title');
      expect(stderr).not.toContain('real-input');
      expect(stderr).toContain('idref targets failed: 2 dangling reference(s)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-idref-targets: a plain `const id = "x"` assignment is not an id definition', () => {
    // The scan is scoped to opening-tag spans for exactly this case: a file-wide regex would let
    // a string assignment named `id` register as a target and mask the dangling reference.
    const dir = mkdtempSync(join(tmpdir(), 'idref-assign-'));
    try {
      mkdirSync(join(dir, 'app'), { recursive: true });
      mkdirSync(join(dir, 'components'), { recursive: true });
      mkdirSync(join(dir, 'lib'), { recursive: true });
      writeFileSync(
        join(dir, 'components', 'assign.tsx'),
        [
          'export function pick() {',
          "  const id = 'fake-id';",
          '  return id;',
          '}',
          'export const Bad = () => <div aria-labelledby="fake-id" />;',
          '',
        ].join('\n'),
      );
      const stderr = failureStderr(dir, 'check-idref-targets.mjs');
      expect(stderr).toContain(
        'components/assign.tsx:5: aria-labelledby="fake-id" names an id no element',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-architecture-compliance: direct Privy wallet hook imports outside the seam fail the gate', () => {
    // The no-App-ID tree renders write hosts unconditionally; a direct useWallets /
    // useSign7702Authorization import brings the provider-less SDK warning back on every
    // render. The seam module and the three mount-gated components are allowlisted; a new
    // direct import must fail here, not in review. `above.tsx` pins the statement anchor: a
    // lazy match that starts at an earlier import swallows the hook name and misses it.
    const dir = mkdtempSync(join(tmpdir(), 'privy-seam-'));
    try {
      mkdirSync(join(dir, 'components', 'global'), { recursive: true });
      writeFileSync(
        join(dir, 'components', 'global', 'above.tsx'),
        [
          "import { useState } from 'react';",
          "import { useWallets } from '@privy-io/react-auth';",
          'export const useAbove = () => [useState(0), useWallets()];',
          '',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'components', 'global', 'alias.tsx'),
        "import { useWallets as uw } from '@privy-io/react-auth';\nexport const useAlias = () => uw();\n",
      );
      writeFileSync(
        join(dir, 'components', 'global', 'authz.tsx'),
        "import { useSign7702Authorization } from '@privy-io/react-auth';\nexport const useAuthz = () => useSign7702Authorization();\n",
      );
      writeFileSync(
        join(dir, 'components', 'global', 'reexport.ts'),
        "export { useWallets } from '@privy-io/react-auth';\n",
      );
      writeFileSync(
        join(dir, 'components', 'global', 'namespace.tsx'),
        "import * as privy from '@privy-io/react-auth';\nexport const useNs = () => privy.useWallets();\n",
      );
      // Both comment forms must not count as imports (stripComments, line count preserved).
      writeFileSync(
        join(dir, 'components', 'global', 'commented.tsx'),
        [
          "// import { useWallets } from '@privy-io/react-auth';",
          '/*',
          "import { useSign7702Authorization } from '@privy-io/react-auth';",
          '*/',
          'export const useCommented = () => null;',
          '',
        ].join('\n'),
      );
      const stderr = failureStderr(dir, 'check-architecture-compliance.mjs');
      expect(stderr).toContain(
        'components/global/above.tsx: imports useWallets directly from @privy-io/react-auth',
      );
      expect(stderr).toContain(
        'components/global/alias.tsx: imports useWallets directly from @privy-io/react-auth',
      );
      expect(stderr).toContain(
        'components/global/authz.tsx: imports useSign7702Authorization directly from @privy-io/react-auth',
      );
      expect(stderr).toContain(
        'components/global/reexport.ts: re-exports useWallets directly from @privy-io/react-auth',
      );
      expect(stderr).toContain('components/global/namespace.tsx: namespaces @privy-io/react-auth');
      expect(stderr).not.toContain('commented.tsx');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
