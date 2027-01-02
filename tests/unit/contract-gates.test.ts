// Contract gate unit tests: the contract-gate checkers wrapped in vitest, so a single
// `pnpm test` covers every gate and pre-push/CI reuse this suite. All
// checkers are read-only and exit non-zero on failure.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
// Status and streams from one run: an exit-code assertion re-executes nothing and
// cannot drift from the message assertion it ships with.
const runCapture = (cwd: string, script: string, args: string[]) => {
  try {
    const stdout = execFileSync(process.execPath, [join(repo, 'scripts', script), ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const failed = error as { status?: number; stdout?: unknown; stderr?: unknown };
    return {
      status: failed.status ?? -1,
      stdout: String(failed.stdout ?? ''),
      stderr: String(failed.stderr ?? ''),
    };
  }
};
// throwaway tree for check-abi-manifest: the artifact files the gate reads (manifest, ABIs,
// deployments, subgraph manifests/src/abis) are copied so each case can mutate one input
// without touching the real repo; node_modules is symlinked for viem/zod resolution.
const subgraphFreshnessFixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'subgraph-fresh-'));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  for (const file of [
    'check-abi-manifest.mjs',
    'deployment-schema.mjs',
    'gen-subgraph-config.mjs',
    'check-subgraph-network-mapping.mjs',
  ])
    copyFileSync(join(repo, 'scripts', file), join(root, 'scripts', file));
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
  cpSync(join(repo, 'deployments'), join(root, 'deployments'), { recursive: true });
  mkdirSync(join(root, 'contracts', 'abi'), { recursive: true });
  cpSync(join(repo, 'contracts', 'abi', 'v1-rc9'), join(root, 'contracts', 'abi', 'v1-rc9'), {
    recursive: true,
  });
  mkdirSync(join(root, 'subgraph'), { recursive: true });
  cpSync(join(repo, 'subgraph', 'src'), join(root, 'subgraph', 'src'), { recursive: true });
  cpSync(join(repo, 'subgraph', 'abis'), join(root, 'subgraph', 'abis'), { recursive: true });
  for (const file of readdirSync(join(repo, 'subgraph')).filter(
    (f) => f === 'subgraph.yaml' || /^subgraph\..+\.yaml$/.test(f),
  ))
    copyFileSync(join(repo, 'subgraph', file), join(root, 'subgraph', file));
  return root;
};
const runScriptFrom = (root: string, script: string) => {
  try {
    const stdout = execFileSync(process.execPath, [join(root, 'scripts', script)], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const failed = error as { status?: number; stdout?: unknown; stderr?: unknown };
    return {
      status: failed.status ?? -1,
      stdout: String(failed.stdout ?? ''),
      stderr: String(failed.stderr ?? ''),
    };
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

function sourceMap(memeverse: string, outstake = memeverse, book = memeverse) {
  return [
    '| Memeverse | `' + memeverse + '` |',
    '| OutStake | `' + outstake + '` |',
    '| OutrunBook | `' + book + '` |',
    '| source.memeverse.swap | `swap.md` | swap |',
    '| source.outstake.psm | `psm.md` | psm |',
  ].join('\n');
}

describe('contract gates (design bare values / contrast / design docs / architecture compliance / CJK font subset / CJK copy literals / copy punctuation / subgraph test coverage / subgraph network mapping / CSS class usage / IDREF targets / numeric input contract / lock hash / comment narrative)', () => {
  it('links surfaces, sources, states and requirement suites', () => {
    expect(run('check-spec.mjs')).toContain('spec OK');
  });

  it('rejects misbound specs, incomplete coverage and invalid references', () => {
    const root = mkdtempSync(join(tmpdir(), 'spec-'));
    const briefs = join(root, 'docs/page-briefs');
    try {
      mkdirSync(join(root, 'tests/unit'), { recursive: true });
      mkdirSync(join(root, 'components/design-system'), { recursive: true });
      mkdirSync(briefs, { recursive: true });
      const write = (file: string, text: string) =>
        writeFileSync(join(briefs, file), text.replaceAll('\n', '\r\n'));
      write('source-map.md', sourceMap('a'.repeat(40)));
      write('outrunbook-hashes.txt', 'b'.repeat(64) + '  vision.md');
      write('state-catalog.md', '| state.data.error | error |');
      writeFileSync(
        join(root, 'components/design-system/state-matrix.md'),
        '| state.data.error | retry |',
      );
      write(
        'state-coverage-matrix.md',
        '| 状态 | / | GS |\n|---|---|---|\n| state.data.error | ● | – |',
      );
      const home = {
        id: 'surface.home',
        kind: 'route',
        path: '/',
        spec: 'home.md',
        sources: ['source.memeverse.swap'],
      };
      const flow = {
        id: 'surface.swap',
        kind: 'embedded-flow',
        path: null,
        spec: 'flows.md#2',
        mountPoints: ['surface.home'],
        sources: ['source.outstake.psm'],
      };
      const index = (entries: unknown[]) => write('surfaces.json', JSON.stringify({ entries }));
      index([home, flow]);
      write(
        'flows.md',
        '## 1. Other\n- surfaces.json ID：surface.home\n## 2. Swap\n- surfaces.json ID：surface.swap',
      );
      const requirement = '### req.page.retry\nRetry once. A4 纸张 [proof](#retry)';
      write('home.md', '- surfaces.json ID：surface.home\n' + requirement);
      const test = join(root, 'tests/unit/home.test.ts');
      writeFileSync(test, "describe('req.page.retry', function () { it('retries', run); });");
      expect(runIn(root, 'check-spec.mjs')).toContain('spec OK');
      expect(failureStderr(root, 'check-source-drift.mjs')).toContain('Unverified');
      write(
        'home.md',
        [
          requirement,
          requirement,
          'state.data.typo',
          'source.memeverse.missing',
          'surface.absent',
          '| R-04 | legacy |',
        ].join('\n'),
      );
      write('state-coverage-matrix.md', '');
      writeFileSync(
        join(root, 'components/source.tsx'),
        'docs/page-briefs/source-map.md#state.data.error',
      );
      writeFileSync(test, "describe.skip('req.page.retry', () => {});");
      index([
        { ...home, sources: [] },
        { ...flow, spec: 'flows.md#1', mountPoints: ['surface.swap'] },
        { ...home, id: 'surface.other', spec: 'missing.md', sources: ['source.'] },
        { ...flow, id: 'surface.orphan', mountPoints: [] },
      ]);
      const errors = failureStderr(root, 'check-spec.mjs');
      for (const error of [
        'duplicate req.page.retry',
        'missing suite for req.page.retry',
        'invalid host surface.swap',
        'missing.md',
        'missing host',
        'duplicate route /',
        'missing sources',
        'invalid source source.',
        'owner mismatch',
        'state.data.typo',
        'source.memeverse.missing',
        'surface.absent',
        'legacy R-04',
        'missing coverage state.data.error',
        'invalid source state.data.error',
      ]) {
        expect(errors).toContain(error);
      }
      writeFileSync(join(root, 'components/design-system/state-matrix.md'), '| T2 | legacy |');
      write(
        'state-coverage-matrix.md',
        '| 状态 | /other | GS |\n|---|---|---|\n| state.data.error | – | – |\n| state.data.error | ○ | – |',
      );
      const matrix = failureStderr(root, 'check-spec.mjs');
      for (const error of ['route columns', 'duplicate coverage', 'no rendering', 'legacy T2'])
        expect(matrix).toContain(error);
      write('outrunbook-hashes.txt', 'invalid');
      expect(failureStderr(root, 'check-spec.mjs')).toContain('Invalid book hash');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects skipped and assertion-free requirement cases at runtime', () => {
    const root = mkdtempSync(join(tmpdir(), 'spec-run-'));
    try {
      mkdirSync(join(root, 'tests/unit'), { recursive: true });
      writeFileSync(join(root, 'tests/setup.ts'), readFileSync(join(repo, 'tests/setup.ts')));
      writeFileSync(
        join(root, 'tests/unit/probe.test.ts'),
        [
          "import {describe, it, expect} from 'vitest';",
          "if (false) describe('req.probe.uncollected', () => {});",
          "describe('req.probe.runtime', function () {",
          "  it('passes', () => expect(true).toBe(true));",
          "  it('empty', () => {});",
          "  it('runtime', ctx => ctx.skip());",
          "  it.skip('disabled', () => {});",
          '});',
        ].join('\n'),
      );
      const result = runCapture(root, '../node_modules/vitest/vitest.mjs', [
        'run',
        '--config',
        join(repo, 'vitest.config.mts'),
        '--no-fsModuleCache',
      ]);
      const output = result.stdout + result.stderr;
      expect(result.status).toBe(1);
      expect(output).toContain('runtime (skipped)');
      expect(output).toContain('req.probe.uncollected (not collected)');
      expect(output).toContain('disabled (skipped)');
      expect(output).toContain('assertion, but got none');
      expect(output).toContain('1 passed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('verifies pinned blobs and reports changed, missing and independently pinned sources', () => {
    const root = mkdtempSync(join(tmpdir(), 'spec-git-'));
    const app = join(root, 'app');
    const briefs = join(app, 'docs/page-briefs');
    try {
      mkdirSync(briefs, { recursive: true });
      const git = (repo: string, ...args: string[]) =>
        execFileSync('git', args, {
          cwd: join(root, repo),
          encoding: 'utf8',
          stdio: 'pipe',
          env: {
            ...process.env,
            GIT_DIR: undefined,
            GIT_WORK_TREE: undefined,
            GIT_INDEX_FILE: undefined,
          },
        }).trim();
      const snapshot = (repo: string) => {
        git(repo, 'add', '.');
        const oid = git(
          repo,
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.invalid',
          'commit-tree',
          git(repo, 'write-tree'),
          '-m',
          'fixture',
        );
        git(repo, 'update-ref', 'HEAD', oid);
        return oid;
      };
      const repos = ['Memeverse', 'OutStake', 'OutrunBook'];
      const pins = repos.map((repo, index) => {
        mkdirSync(join(root, repo));
        git(repo, 'init', '-q');
        writeFileSync(join(root, repo, ['swap.md', 'psm.md', 'vision.md'][index]!), repo);
        return snapshot(repo);
      });
      const hash = createHash('sha256').update('OutrunBook').digest('hex');
      const hashes = join(briefs, 'outrunbook-hashes.txt');
      writeFileSync(hashes, hash + '  vision.md');
      writeFileSync(
        join(briefs, 'surfaces.json'),
        JSON.stringify({
          entries: [{ id: 'surface.home', spec: 'home.md', sources: ['source.memeverse.swap'] }],
        }),
      );
      writeFileSync(join(briefs, 'home.md'), 'source.outstake.psm');
      const map = join(briefs, 'source-map.md');
      const baseline = sourceMap(pins[0]!, pins[1], pins[2]);
      writeFileSync(map, baseline);
      expect(runIn(app, 'check-source-drift.mjs')).toContain('Verified 3');
      writeFileSync(join(root, 'Memeverse/swap.md'), 'changed');
      const next = snapshot('Memeverse');
      rmSync(join(root, 'OutStake/psm.md'));
      snapshot('OutStake');
      writeFileSync(
        map,
        baseline + '\n| source.memeverse.other | `swap.md` @ `' + next + '` | independent |',
      );
      const result = runCapture(app, 'check-source-drift.mjs', ['--upstream']);
      expect(result.stdout).toContain('CHANGED source.memeverse.swap');
      expect(result.stdout).toMatch(/MISSING source.outstake.psm.*surface.home/);
      expect(result.stdout).not.toContain('CHANGED source.memeverse.other');
      writeFileSync(map, baseline.replace(pins[0]!, '0'.repeat(40)));
      expect(failureStderr(app, 'check-source-drift.mjs')).toContain('Unverified');
      writeFileSync(map, baseline.replace('swap.md', 'absent.md'));
      expect(failureStderr(app, 'check-source-drift.mjs')).toContain('missing at baseline');
      writeFileSync(map, baseline);
      writeFileSync(hashes, 'a'.repeat(64) + '  vision.md');
      expect(failureStderr(app, 'check-source-drift.mjs')).toContain('SHA-256 mismatch');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('check-design-bare-values: zero bare values in product code', () => {
    expect(run('check-design-bare-values.mjs')).toContain('0 hits');
  });
  it('check-design-contrast: all tokens.css contrast pairs pass', () => {
    expect(run('check-design-contrast.mjs')).toContain('all pairs pass');
  });
  it('check-design-docs: docs carry no duplicate rows, overlong lines, narrative dates, numbered decision references, historical narration, references to a separate record, or misshapen table rows', () => {
    // components.md §6 updated by appending a row instead of rewriting the
    // existing one → the registry keeps two versions of the same pattern
    // a content pipe (`a|b` in backticks) or a skipped middle column → cells are
    // dropped or shifted one column left when the table renders
    // the repo keeps no separate record: a decision's why lives in the doc it
    // belongs to, so a pointer at a record from any other file ends up dangling
    expect(run('check-design-docs.mjs')).toContain('all checks passed');
  });
  it('check-design-docs: every predicate passes its positive and negative self-test cases', () => {
    const selfTest = execFileSync(
      process.execPath,
      [join(repo, 'scripts', 'check-design-docs.mjs'), '--self-test'],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    expect(selfTest).not.toContain('FAIL');
    expect(selfTest.match(/^PASS /gm)?.length).toBe(45);
  });
  // The gate reads every source file in the repo (about two seconds on its own) and a
  // full-suite run roughly doubles that, inside the five-second default
  it('check-comment-narrative: comments and test titles carry no decision provenance', () => {
    // "who ruled, on what date, in which round" points at a record outside the file (the
    // record is temporary, review findings are local) → it ends up dangling; the
    // comment must state the local reason instead
    expect(run('check-comment-narrative.mjs')).toContain('0 hits');
  }, 30_000);
  it('check-comment-narrative: every predicate passes its positive and negative self-test cases', () => {
    const selfTest = execFileSync(
      process.execPath,
      [join(repo, 'scripts', 'check-comment-narrative.mjs'), '--self-test'],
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
    // `includes` again) would accept `1.66.10` for `1.66.1` while every real pin stays exact,
    // so only a failure-path assertion on the problem line itself can catch it. A bare tmpdir
    // also fails on the missing workspace files, which is why the assertion targets the
    // version-gate message, not the exit code.
    const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    const dir = mkdtempSync(join(tmpdir(), 'version-gate-'));
    try {
      for (const pinned of ['1.66.10', '^1.66.1']) {
        writeFileSync(
          join(dir, 'package.json'),
          JSON.stringify({
            ...pkg,
            devDependencies: { ...pkg.devDependencies, '@playwright/test': pinned },
          }),
        );
        expect(failureStderr(dir, 'check-architecture-compliance.mjs')).toContain(
          `the version allowlist: devDependencies.@playwright/test=${pinned} not pinned to 1.66.1`,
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
  it('check-lock-hash: the recorded digest matches pnpm-lock.yaml', () => {
    // The anchor is read by this gate: a lockfile change without a re-record leaves a
    // stale digest, and the gate fails it.
    const result = runCapture(repo, 'check-lock-hash.mjs', []);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('lock hash OK');
  });
  it('check-lock-hash: drift, a retargeted anchor, and a malformed record all fail the gate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lock-hash-'));
    try {
      const lock = join(dir, 'pnpm-lock.yaml');
      const record = join(dir, 'pnpm-lock.sha256');
      const gate = () => runCapture(dir, 'check-lock-hash.mjs', ['--record', record]);
      writeFileSync(lock, 'lockfile-v1\n');
      const digest = createHash('sha256').update(readFileSync(lock)).digest('hex');
      writeFileSync(record, `${digest}  pnpm-lock.yaml\n`);
      const ok = gate();
      expect(ok.status).toBe(0);
      expect(ok.stdout).toContain('lock hash OK');

      // the lockfile moved on but the record did not -- the silent drift this gate owns
      writeFileSync(lock, 'lockfile-v2\n');
      const drift = gate();
      expect(drift.status).toBe(1);
      expect(drift.stderr).toContain('lock hash drift');

      // an anchor retargeted at another file must fail rather than verify the wrong file
      writeFileSync(record, `${digest}  pnpm-workspace.yaml\n`);
      const retargeted = gate();
      expect(retargeted.status).toBe(1);
      expect(retargeted.stderr).toContain('names pnpm-workspace.yaml');

      // a record cut from an absolute path only verifies on the machine that cut it
      writeFileSync(record, `${digest}  ${lock}\n`);
      expect(gate().stderr).toContain(`names ${lock}`);

      // an unparseable or multi-line record fails closed instead of reading as OK
      writeFileSync(record, 'not-a-digest  pnpm-lock.yaml\n');
      expect(gate().stderr).toContain('is not a sha256sum line');
      writeFileSync(record, `${digest}  pnpm-lock.yaml\n${digest}  pnpm-lock.yaml\n`);
      expect(gate().stderr).toContain('exactly one sha256sum line');

      // a missing lockfile or record is an input error (exit 2), not a drift verdict
      writeFileSync(record, `${digest}  pnpm-lock.yaml\n`);
      rmSync(lock);
      expect(gate().status).toBe(2);
      expect(
        runCapture(dir, 'check-lock-hash.mjs', ['--record', join(dir, 'absent.sha256')]).status,
      ).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-cjk-copy: no hardcoded CJK literals outside the copy dictionary', () => {
    // Component-level hardcoded Chinese is invisible to the font-subset corpus
    // (copy.ts + samples) → an uncovered glyph falls back to system fonts with
    // every other gate green → this gate owns the dictionary contract
    const output = run('check-cjk-copy.mjs');
    expect(output).toContain('0 hits');
    // The scanned-file floor keeps a broken walk from passing vacuously.
    const scanned = /across (\d+) scanned files?/.exec(output);
    expect(scanned).not.toBeNull();
    expect(Number(scanned?.[1])).toBeGreaterThanOrEqual(100);
  });
  it('check-cjk-copy: anchors its scan root to the script and fails closed on zero files', () => {
    const emptyCwd = mkdtempSync(join(tmpdir(), 'cjk-copy-cwd-'));
    const emptyTree = mkdtempSync(join(tmpdir(), 'cjk-copy-empty-tree-'));
    try {
      // Running the absolute script from an unrelated cwd still scans the repo tree.
      const fromElsewhere = runCapture(emptyCwd, 'check-cjk-copy.mjs', []);
      expect(fromElsewhere.status, fromElsewhere.stdout + fromElsewhere.stderr).toBe(0);
      const scanned = /across (\d+) scanned files?/.exec(fromElsewhere.stdout);
      expect(Number(scanned?.[1])).toBeGreaterThanOrEqual(100);

      // A tree with none of the product directories must report zero files, not a green 0 hits.
      mkdirSync(join(emptyTree, 'scripts'), { recursive: true });
      for (const file of ['check-cjk-copy.mjs', 'source-walk.mjs', 'strip-comments.mjs'])
        copyFileSync(join(repo, 'scripts', file), join(emptyTree, 'scripts', file));
      const zero = runScriptFrom(emptyTree, 'check-cjk-copy.mjs');
      expect(zero.status, zero.stdout + zero.stderr).toBe(1);
      expect(zero.stderr).toContain('0 files scanned');
      expect(zero.stdout).not.toContain('0 hits');
    } finally {
      rmSync(emptyCwd, { recursive: true, force: true });
      rmSync(emptyTree, { recursive: true, force: true });
    }
  });
  it('check-copy-punctuation: no semicolons or straight apostrophes in user-visible copy', () => {
    // copy-and-i18n.md §2 bans semicolons in en and zh copy and the straight apostrophe in
    // copy; the gate scans the dictionary, legal documents, and the showcase label table so
    // neither rule can drift back through a new string. The scanned-count floor keeps a broken
    // walk from passing vacuously.
    const output = run('check-copy-punctuation.mjs');
    expect(output).toContain('0 hits');
    const scanned = /scanned (\d+) files \/ (\d+) string literals/.exec(output);
    expect(scanned).not.toBeNull();
    expect(Number(scanned?.[1])).toBe(3);
    expect(Number(scanned?.[2])).toBeGreaterThan(1000);
  });
  it('check-copy-punctuation: the self-test fails every smuggled form and passes the legitimate ones', () => {
    // A predicate that matched nothing, or that matched the typographic apostrophe as well,
    // would leave the gate above vacuous or unusable; the canaries pin both directions (a raw,
    // an escaped and a unicode-escaped straight apostrophe fail, ’ / a comment / a URL / an
    // escaped backslash pass), plus the two fail-closed paths: an unreadable literal and a
    // template inside the showcase label table are reported, one outside it is not.
    const selfTest = execFileSync(
      process.execPath,
      [join(repo, 'scripts', 'check-copy-punctuation.mjs'), '--self-test'],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    expect(selfTest).toContain(
      'canary hits exact ✓ (hits=1,5,6,7,8,12,14, unreadable=ok, mask=ok)',
    );
  });
  it('check-subgraph-test-coverage: every manifest-wired handler module is imported by a matchstick test', () => {
    const output = run('check-subgraph-test-coverage.mjs');
    expect(output).toContain('subgraph test coverage OK');
    // The wired-module floor keeps a broken manifest walk from passing vacuously — nothing
    // parsed means nothing to require, which would read as a silent OK.
    const wired = /(\d+) handler modules wired/.exec(output);
    expect(wired).not.toBeNull();
    expect(Number(wired?.[1])).toBeGreaterThanOrEqual(12);
    // The handler floor keeps an already-imported module from hiding a new handler.
    const handlers = /(\d+) handlers wired/.exec(output);
    expect(handlers).not.toBeNull();
    expect(Number(handlers?.[1])).toBeGreaterThanOrEqual(100);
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
  it('check-subgraph-test-coverage: a wired handler no suite file names fails the gate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'subgraph-coverage-'));
    try {
      mkdirSync(join(dir, 'subgraph', 'src'), { recursive: true });
      mkdirSync(join(dir, 'subgraph', 'tests'), { recursive: true });
      writeFileSync(
        join(dir, 'subgraph', 'subgraph.fixture.yaml'),
        'dataSources:\n  - kind: ethereum\n    mapping:\n      eventHandlers:\n        - event: Wired(address)\n          handler: handleWired\n      file: src/wired.ts\n',
      );
      writeFileSync(
        join(dir, 'subgraph', 'src', 'wired.ts'),
        'export function handleWired(): void {}\n',
      );
      // importing the module satisfies the module floor, but never naming the handler must fail
      writeFileSync(
        join(dir, 'subgraph', 'tests', 'wired.test.ts'),
        "import { handleWired } from '../src/wired';\n",
      );
      expect(failureStderr(dir, 'check-subgraph-test-coverage.mjs')).toContain(
        'subgraph handler without a test reference: wired/handleWired',
      );
      // naming the handler in the same suite file closes the floor
      writeFileSync(
        join(dir, 'subgraph', 'tests', 'wired.test.ts'),
        "import { handleWired } from '../src/wired';\nhandleWired();\n",
      );
      expect(runIn(dir, 'check-subgraph-test-coverage.mjs')).toContain('subgraph test coverage OK');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-subgraph-test-coverage: a pending entry whose handler is not wired fails as stale', () => {
    const dir = mkdtempSync(join(tmpdir(), 'subgraph-coverage-'));
    try {
      mkdirSync(join(dir, 'subgraph', 'src'), { recursive: true });
      mkdirSync(join(dir, 'subgraph', 'tests'), { recursive: true });
      writeFileSync(
        join(dir, 'subgraph', 'subgraph.fixture.yaml'),
        'dataSources:\n  - kind: ethereum\n    mapping:\n      file: src/wired.ts\n',
      );
      writeFileSync(
        join(dir, 'subgraph', 'src', 'wired.ts'),
        'export function handleWired(): void {}\n',
      );
      writeFileSync(
        join(dir, 'subgraph', 'tests', 'wired.test.ts'),
        "import { handleWired } from '../src/wired';\nhandleWired();\n",
      );
      writeFileSync(
        join(dir, 'subgraph', 'tests', 'coverage-pending.json'),
        JSON.stringify({ pending: { 'wired#handleGhost': 'gone' } }),
      );
      expect(failureStderr(dir, 'check-subgraph-test-coverage.mjs')).toContain(
        'stale coverage-pending entry (handler not wired): wired#handleGhost',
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
      // mapped, but not declared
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
  it('check-css-class-usage: every class in product stylesheets has a product consumer or an allowlist registration', () => {
    // A refactor that drops a component's last consumer leaves its rules in the global
    // stylesheet — shipped on every page and still reading as an available pattern in the registry;
    // this gate fails that.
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
        'tests/support/css-class-allowlist.json: dynamic[0] /^stale-/ matches no class in any product stylesheet — remove the registration',
      );
      expect(stderr).toContain(
        'css class usage failed: 1 class token(s) without a consumer, 1 other problem(s)',
      );
      expect(stderr).not.toContain('live-class');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-css-class-usage: scans route stylesheets as well as globals', () => {
    const dir = mkdtempSync(join(tmpdir(), 'css-class-usage-'));
    try {
      classTree(dir, '.live-class { color: red; }\n', '^composed--\\d$');
      writeFileSync(
        join(dir, 'tests', 'support', 'css-class-allowlist.json'),
        JSON.stringify({ dynamic: [], external: [] }),
      );
      writeFileSync(
        join(dir, 'app', 'route.css'),
        '.route-live { color: red; }\n.route-dead { color: blue; }\n',
      );
      writeFileSync(
        join(dir, 'components', 'x.tsx'),
        'export const X = () => <span className="live-class route-live" />;\n',
      );
      const stderr = failureStderr(dir, 'check-css-class-usage.mjs');
      expect(stderr).toContain(
        'app/route.css:2 .route-dead: no consumer under app/, components/, lib/',
      );
      expect(stderr).not.toContain('route-live');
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
  it('check-numeric-input-contract: every .numeric-input carrier carries data-numeric', () => {
    // The class declares the same two properties as [data-numeric], so a carrier that loses the
    // attribute still renders right and the drift is invisible in the browser — this gate is
    // its only net. The carrier floor keeps a broken walk from passing vacuously.
    const output = run('check-numeric-input-contract.mjs');
    expect(output).toContain('numeric-input contract OK');
    const carriers = /(\d+) carrier\(s\)/.exec(output);
    expect(carriers).not.toBeNull();
    // The one-call ProtectionExitDialog removed the two `.numeric-input` receive-box
    // carriers (plain `[data-numeric]` spans remain, which this gate does not count).
    expect(Number(carriers?.[1])).toBeGreaterThanOrEqual(28);
  });
  it('check-numeric-input-contract: a carrier without the attribute fails the gate', () => {
    // className sits after the arrow-function prop on purpose: a scanner that ends the tag at
    // `=>` would read a className-less tag and pass vacuously.
    const dir = mkdtempSync(join(tmpdir(), 'numeric-input-'));
    try {
      mkdirSync(join(dir, 'components'), { recursive: true });
      writeFileSync(
        join(dir, 'components', 'probe.tsx'),
        [
          'export const Probe = () => (',
          '  <div>',
          '    <Input',
          '      value="1"',
          '      onChange={(event) => {',
          '        void event;',
          '      }}',
          '      className="numeric-input"',
          '    />',
          '    <output className="swap-panel__output numeric-input" data-numeric>',
          '      1',
          '    </output>',
          '  </div>',
          ');',
          '',
        ].join('\n'),
      );
      const stderr = failureStderr(dir, 'check-numeric-input-contract.mjs');
      expect(stderr).toContain('components/probe.tsx:3: .numeric-input without data-numeric');
      expect(stderr).toContain('numeric-input contract failed: 1 problem(s)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-numeric-input-contract: a registered exception passes and a stale one fails the gate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'numeric-input-registry-'));
    try {
      mkdirSync(join(dir, 'components'), { recursive: true });
      mkdirSync(join(dir, 'tests', 'support'), { recursive: true });
      writeFileSync(
        join(dir, 'tests', 'support', 'numeric-input-registry.json'),
        JSON.stringify({
          exceptions: {
            'components/probe.tsx#name="live"': { reason: 'identifier voice' },
            'components/probe.tsx#name="ghost"': { reason: 'gone' },
          },
        }),
      );
      writeFileSync(
        join(dir, 'components', 'probe.tsx'),
        '<Input name="live" className="numeric-input" />',
      );
      const stderr = failureStderr(dir, 'check-numeric-input-contract.mjs');
      expect(stderr).toContain(
        'stale registry entry: components/probe.tsx#name="ghost" matches no tag anymore',
      );
      expect(stderr).not.toContain('name="live"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-numeric-input-contract: a registration without a reason fails the gate', () => {
    // The registry exempts a carrier from the gate, so every entry has to say why. A reason-less
    // entry is reported even where it matches a carrier: the exemption is not honoured silently.
    const dir = mkdtempSync(join(tmpdir(), 'numeric-input-reason-'));
    try {
      mkdirSync(join(dir, 'components'), { recursive: true });
      mkdirSync(join(dir, 'tests', 'support'), { recursive: true });
      writeFileSync(
        join(dir, 'tests', 'support', 'numeric-input-registry.json'),
        JSON.stringify({ exceptions: { 'components/probe.tsx#name="live"': {} } }),
      );
      writeFileSync(
        join(dir, 'components', 'probe.tsx'),
        '<Input name="live" className="numeric-input" />',
      );
      const stderr = failureStderr(dir, 'check-numeric-input-contract.mjs');
      expect(stderr).toContain('registry entry without a reason: components/probe.tsx#name="live"');
      expect(stderr).toContain('numeric-input contract failed: 1 problem(s)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-architecture-compliance: Privy SDK imports outside the named files fail the gate', () => {
    // Every @privy-io import is confined to the files whose place in the lazy wallet
    // island is named in PRIVY_ALLOWED (the island leaf, its runtime bridge/config factory,
    // the mount-gated hooks and the silent state reads). The boundary is the import, not a
    // list of hook names: a name-based list let usePrivy / useExportWallet / @privy-io/wagmi in.
    // `above.tsx` pins the statement anchor: a lazy match that starts at an earlier import
    // swallows the name and misses it.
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
      // Hooks a name-based list never knew about, the sibling package, a dynamic import and a
      // default import are all the same boundary.
      writeFileSync(
        join(dir, 'components', 'global', 'state.tsx'),
        "import { usePrivy } from '@privy-io/react-auth';\nexport const useState = () => usePrivy();\n",
      );
      writeFileSync(
        join(dir, 'components', 'global', 'wagmi.ts'),
        "import { useSetActiveWallet } from '@privy-io/wagmi';\nexport const useSetActive = () => useSetActiveWallet();\n",
      );
      writeFileSync(
        join(dir, 'components', 'global', 'dynamic.ts'),
        "export const load = () => import('@privy-io/react-auth');\n",
      );
      // A type-only import is erased at compile time and never reaches the degraded tree.
      writeFileSync(
        join(dir, 'components', 'global', 'typeonly.tsx'),
        "import type { useExportWallet } from '@privy-io/react-auth';\nexport type Probe = ReturnType<typeof useExportWallet>;\n",
      );
      // A sub-path entry of the SDK is the same import.
      writeFileSync(
        join(dir, 'components', 'global', 'subpath.ts'),
        "import { usePrivy } from '@privy-io/react-auth/hooks';\nexport const probe = () => usePrivy();\n",
      );
      // Forms the gate cannot classify must not pass silently either.
      writeFileSync(
        join(dir, 'components', 'global', 'mixed.ts'),
        "import Privy, * as privy from '@privy-io/react-auth';\nexport default Privy;\n",
      );
      writeFileSync(
        join(dir, 'components', 'global', 'required.ts'),
        "const { usePrivy } = require('@privy-io/react-auth');\nmodule.exports = { usePrivy };\n",
      );
      // import() in a type query counts too: the same text in a value position loads the module.
      writeFileSync(
        join(dir, 'components', 'global', 'typequery.ts'),
        "export type Wallets = typeof import('@privy-io/react-auth').useWallets;\n",
      );
      // A file whose place in the lazy island is named in PRIVY_ALLOWED stays silent.
      writeFileSync(
        join(dir, 'components', 'global', 'account-menu.tsx'),
        "import { usePrivy } from '@privy-io/react-auth';\nexport const probe = () => usePrivy();\n",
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
      expect(stderr).toContain(
        'components/global/state.tsx: imports usePrivy directly from @privy-io/react-auth',
      );
      expect(stderr).toContain(
        'components/global/wagmi.ts: imports useSetActiveWallet directly from @privy-io/wagmi',
      );
      expect(stderr).toContain(
        "components/global/dynamic.ts: dynamically imports '@privy-io/react-auth'",
      );
      expect(stderr).toContain(
        'components/global/subpath.ts: imports usePrivy directly from @privy-io/react-auth/hooks',
      );
      expect(stderr).toContain(
        'components/global/mixed.ts: uses @privy-io/react-auth in a form the gate does not classify',
      );
      expect(stderr).toContain(
        'components/global/required.ts: uses @privy-io/react-auth in a form the gate does not classify',
      );
      expect(stderr).toContain(
        "components/global/typequery.ts: dynamically imports '@privy-io/react-auth'",
      );
      expect(stderr).not.toContain('commented.tsx');
      expect(stderr).not.toContain('typeonly.tsx');
      expect(stderr).not.toContain('components/global/account-menu.tsx:');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('check-abi-manifest subgraph freshness', () => {
  it('passes when subgraph manifests match a fresh gen-subgraph-config.mjs run', () => {
    const root = subgraphFreshnessFixture();
    try {
      const gate = runScriptFrom(root, 'check-abi-manifest.mjs');
      expect(gate.status, gate.stdout + gate.stderr).toBe(0);
      expect(gate.stdout).toContain('abi/manifest integrity OK');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('fails when a manifest startBlock, address or the matchstick copy drifts from deployments', () => {
    const root = subgraphFreshnessFixture();
    try {
      const basePath = join(root, 'subgraph', 'subgraph.base-sepolia.yaml');
      const base = readFileSync(basePath, 'utf8');
      writeFileSync(basePath, base.replace(/startBlock: \d+/, 'startBlock: 1'));
      let gate = runScriptFrom(root, 'check-abi-manifest.mjs');
      expect(gate.status).toBe(1);
      expect(gate.stderr).toContain(
        'subgraph/subgraph.base-sepolia.yaml is stale relative to deployments/*.json',
      );

      writeFileSync(
        basePath,
        base.replace(
          /address: "0x[0-9a-fA-F]{40}"/,
          'address: "0x0000000000000000000000000000000000000000"',
        ),
      );
      gate = runScriptFrom(root, 'check-abi-manifest.mjs');
      expect(gate.status).toBe(1);
      expect(gate.stderr).toContain(
        'subgraph/subgraph.base-sepolia.yaml is stale relative to deployments/*.json',
      );

      writeFileSync(basePath, base);
      const primaryPath = join(root, 'subgraph', 'subgraph.yaml');
      writeFileSync(
        primaryPath,
        readFileSync(primaryPath, 'utf8').replace(/startBlock: \d+/, 'startBlock: 1'),
      );
      gate = runScriptFrom(root, 'check-abi-manifest.mjs');
      expect(gate.status).toBe(1);
      expect(gate.stderr).toContain(
        'subgraph/subgraph.yaml is stale relative to deployments/*.json',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
  it('fails when deployments move on without regenerating the manifests', () => {
    const root = subgraphFreshnessFixture();
    try {
      const deploymentPath = join(root, 'deployments', 'testnet', '84532.json');
      const config = JSON.parse(readFileSync(deploymentPath, 'utf8')) as {
        deploymentBlock: number;
      };
      config.deploymentBlock -= 1;
      writeFileSync(deploymentPath, JSON.stringify(config, null, 2) + '\n');
      const gate = runScriptFrom(root, 'check-abi-manifest.mjs');
      expect(gate.status).toBe(1);
      expect(gate.stderr).toContain(
        'subgraph/subgraph.base-sepolia.yaml is stale relative to deployments/*.json',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('fails when deployments exist but every subgraph manifest is missing', () => {
    const root = subgraphFreshnessFixture();
    try {
      for (const file of readdirSync(join(root, 'subgraph'))) {
        if (file === 'subgraph.yaml' || /^subgraph\..+\.yaml$/.test(file)) {
          rmSync(join(root, 'subgraph', file));
        }
      }
      const gate = runScriptFrom(root, 'check-abi-manifest.mjs');
      expect(gate.status).toBe(1);
      expect(gate.stderr).toContain('subgraph manifests missing');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
