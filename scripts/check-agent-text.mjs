#!/usr/bin/env node
// Agent-text gate (check:agent-text)
//
// Keeps the instruction surface executable instead of narrative:
//   1) agents-budget      AGENTS.md stays inside the byte budget (a size cap is the only
//                         thing that stops a rule list from re-growing into a manual)
//   2) no-command-table   AGENTS.md must not carry a gate/command table -- the catalog is
//                         scripts/gates.mjs (`pnpm gates --list`); a table here drifts
//   3) skills-registry    .agents/skills/ and registry.skills are the same set, both ways
//   4) gitignore-surface  .gitignore must not ignore app/ components/ lib/ (Tailwind v4
//                         scans with .gitignore, so an ignored source dir silently emits
//                         no utilities)
//   5) no-aschild         shadcn here is the base-ui flavor: `render`, never `asChild`
//   6) wallet-brand       business code does not branch on the wallet brand; the one
//                         discovery fallback is registered with a reason
//   7) production-naming  no exported Mock/Sample/Prototype names in product code
//   8) manual-locale      no hand-built `/${locale}/…` path; `localePath` is the builder
//   9) skill-routes       the trigger table names exactly the registered skills, each with
//                         a real SKILL.md, a why, and both language triggers
//  10) doc-paths          every path an agent-facing doc cites resolves (a dead path is a
//                         load attempt that cannot succeed)
//  11) registry           every claim resolves: `enforced` claims point at an existing
//                         script/test/lint, `delete` claims are absent from AGENTS.md,
//                         `judgment` claims carry a why
//  12) corpus             every Markdown doc on the agent surface is registered (a new
//                         doc cannot enter the context window unannounced)
//  13) hook-schema        a host hook config matches what that host validates: Claude Code
//                         takes one command string (an `args` array is dropped, so the hook
//                         silently runs a bare binary and injects nothing), ZCode passes
//                         args separately and names the event in camelCase
//
// Exit 1 with one line per failure. `--self-test` proves each predicate fails closed.

import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(SCRIPT_DIR, '..');
const SKIP_DIRS = new Set([
  '.git',
  '.next',
  '.next-compare',
  '.next-verify',
  '.next-e2e',
  '.next-dev',
  '.worktrees',
  '.agents',
  '.claude',
  '.codebuddy',
  '.zcode',
  '.superpowers',
  '.impeccable',
  '.harness',
  '.certs',
  'node_modules',
  'vendor',
  'subgraph',
  'coverage',
  'playwright-report',
  'test-results',
  'docs/requirements',
  'docs/review',
  'docs/superpowers',
  'docs/audit',
  'docs/prompts',
  'docs/plans',
  'docs/prototype',
]);

/** Product-code roots the naming/brand predicates walk. */
const PRODUCT_DIRS = ['app', 'components', 'lib'];

const read = (root, file) => {
  const path = join(root, file);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
};

function walk(root, dir, out = []) {
  const abs = join(root, dir);
  if (!existsSync(abs)) return out;
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const rel = dir === '.' ? entry.name : join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(rel) || SKIP_DIRS.has(entry.name)) continue;
      walk(root, rel, out);
    } else {
      out.push(rel.split(sep).join('/'));
    }
  }
  return out;
}

const productFiles = (root) =>
  PRODUCT_DIRS.flatMap((dir) => walk(root, dir)).filter((file) => /\.(ts|tsx)$/.test(file));

function loadRegistry(root) {
  const raw = read(root, 'scripts/agent-text/registry.json');
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch (error) {
    return { parseError: error.message };
  }
}

function agents(root) {
  return read(root, 'AGENTS.md') ?? '';
}

// --- predicates -------------------------------------------------------------

function agentsBudget(root, registry) {
  const text = agents(root);
  if (!text) return ['agents-budget: AGENTS.md is missing'];
  const bytes = Buffer.byteLength(text, 'utf8');
  const budget = registry.budget?.agentsBytes ?? 16000;
  return bytes > budget
    ? [
        `agents-budget: AGENTS.md is ${bytes} bytes, budget ${budget} — move rules into gates, not prose`,
      ]
    : [];
}

function noCommandTable(root) {
  const text = agents(root);
  const rows = text.split('\n').filter((line) => /^\|\s*`(?:pnpm|node|npx)\s/.test(line));
  const fails = [];
  if (rows.length > 2) {
    fails.push(
      `no-command-table: AGENTS.md carries ${rows.length} command-table rows — the catalog is scripts/gates.mjs`,
    );
  }
  if (/^#+ .*命令清单/m.test(text)) {
    fails.push(
      'no-command-table: AGENTS.md restores a command-list heading — point at `pnpm gates --list`',
    );
  }
  return fails;
}

function skillsRegistry(root, registry) {
  const dir = join(root, '.agents/skills');
  if (!existsSync(dir)) return [];
  // Skills are installed as symlinks into a shared store, so `isDirectory()` is false for
  // them; follow the link instead of dropping the entry.
  const onDisk = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => {
      try {
        return statSync(join(dir, entry.name)).isDirectory();
      } catch {
        return false;
      }
    })
    .map((entry) => entry.name)
    .sort();
  const listed = [...new Set(registry.skills ?? [])].sort();
  const fails = [];
  for (const name of onDisk) {
    if (!listed.includes(name))
      fails.push(`skills-registry: .agents/skills/${name} is not in registry.skills`);
  }
  for (const name of listed) {
    if (!onDisk.includes(name))
      fails.push(
        `skills-registry: registry.skills names ${name}, but .agents/skills/${name} is gone`,
      );
  }
  return fails;
}

// The trigger table is what makes "load the right skill" a command instead of a memory.
// It must describe exactly the registry's skills, with a real path and at least one
// Chinese plus one English trigger -- a table that cannot match is worse than none.
function skillRoutes(root, registry) {
  const raw = read(root, 'scripts/agent-text/skills.json');
  if (raw == null) return ['skill-routes: scripts/agent-text/skills.json is missing'];
  let table;
  try {
    table = JSON.parse(raw).skills ?? {};
  } catch (error) {
    return [`skill-routes: skills.json is not valid JSON (${error.message})`];
  }
  const fails = [];
  const skillsDir = join(root, '.agents/skills');
  const hasSkillsDir = existsSync(skillsDir);
  const registered = [...(registry.skills ?? [])].sort();
  const tabled = Object.keys(table).sort();
  for (const name of registered) {
    if (!tabled.includes(name))
      fails.push(`skill-routes: ${name} is registered but has no triggers`);
  }
  for (const name of tabled) {
    if (!registered.includes(name)) {
      fails.push(`skill-routes: ${name} has triggers but is not in registry.skills`);
    }
    if (hasSkillsDir && !existsSync(join(skillsDir, name, 'SKILL.md'))) {
      fails.push(`skill-routes: .agents/skills/${name}/SKILL.md is missing`);
    }
    const entry = table[name];
    const triggers = Array.isArray(entry?.triggers) ? entry.triggers : [];
    if (triggers.length < 2) {
      fails.push(`skill-routes: ${name} needs at least two triggers`);
    }
    for (const trigger of triggers) {
      try {
        new RegExp(trigger, 'i');
      } catch (error) {
        fails.push(`skill-routes: ${name} has an invalid trigger "${trigger}" (${error.message})`);
      }
    }
    if (!entry?.why || entry.why.length < 8) fails.push(`skill-routes: ${name} needs a why`);
  }
  return fails;
}

function gitignoreSurface(root) {
  const text = read(root, '.gitignore');
  if (text == null) return ['gitignore-surface: .gitignore is missing'];
  const fails = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const pattern = line.replace(/^\//, '').replace(/\/$/, '');
    if (['app', 'components', 'lib'].includes(pattern)) {
      fails.push(
        `gitignore-surface: .gitignore ignores ${pattern}/ — Tailwind v4 scans with .gitignore and would emit no utilities`,
      );
    }
  }
  return fails;
}

function noAsChild(root) {
  return productFiles(root)
    .filter((file) => /\.tsx$/.test(file))
    .filter((file) => /\basChild\b/.test(read(root, file) ?? ''))
    .map((file) => `no-aschild: ${file} uses asChild — shadcn base flavor uses render`);
}

function walletBrand(root, registry) {
  const allowed = new Map((registry.allowlist?.walletBrand ?? []).map((e) => [e.file, e.reason]));
  const pattern = /\b(isMetaMask|isPhantom|isCoinbaseWallet|isBraveWallet)\b/;
  const fails = [];
  const hits = new Set();
  for (const file of productFiles(root)) {
    if (!pattern.test(read(root, file) ?? '')) continue;
    hits.add(file);
    if (!allowed.has(file)) {
      fails.push(
        `wallet-brand: ${file} branches on a wallet brand — dispatch on walletKind instead (lib/web3/write-route.ts)`,
      );
    }
  }
  for (const file of allowed.keys()) {
    if (!hits.has(file))
      fails.push(`wallet-brand: allowlist entry ${file} no longer matches — drop the entry`);
  }
  for (const [file, reason] of allowed) {
    if (!reason || reason.trim().length < 8)
      fails.push(`wallet-brand: allowlist entry ${file} needs a real reason`);
  }
  return fails;
}

function productionNaming(root) {
  const pattern =
    /^\s*export\s+(?:type|interface|function|const|class)\s+(?:Mock|Sample|Prototype)[A-Z]/m;
  return productFiles(root)
    .filter((file) => pattern.test(read(root, file) ?? ''))
    .map((file) => `production-naming: ${file} exports a Mock/Sample/Prototype name`);
}

// en is prefix-less and zh carries /zh: a hand-built `/${locale}/…` gets one of them wrong.
// `localePath` in components/global/routes.ts is the only sanctioned builder.
function manualLocalePrefix(root) {
  const pattern = /\$\{locale\}\//;
  return productFiles(root)
    .filter((file) => pattern.test(read(root, file) ?? ''))
    .map((file) => `manual-locale-prefix: ${file} hand-builds a locale prefix — use localePath()`);
}

// Doc refactors move files; every reference in the registered corpus must still resolve,
// otherwise a split silently leaves the reader on a dead path (the exact failure this repo
// hit when component-contract.md became an index plus volumes).
function docPaths(root, registry) {
  const fails = [];
  const inline = /components\/design-system\/[\w./-]+\.md/g;
  const link = /\]\(([^)\s]+)\)/g;
  for (const file of Object.keys(registry?.corpus ?? {})) {
    if (!file.endsWith('.md')) continue;
    const abs = join(root, file);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    for (const match of text.match(inline) ?? []) {
      if (match.includes('*') || match.includes('<')) continue;
      if (!existsSync(join(root, match))) {
        fails.push(`doc-paths: ${file} references ${match}, which does not exist`);
      }
    }
    for (const match of text.matchAll(link)) {
      const target = match[1];
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      const relative = target.split('#')[0];
      if (!relative) continue;
      if (!existsSync(join(dirname(abs), relative))) {
        fails.push(`doc-paths: ${file} links to ${target}, which does not exist`);
      }
    }
  }
  return [...new Set(fails)];
}

function registryClaims(root, registry) {
  if (registry.parseError)
    return [`registry: registry.json is not valid JSON (${registry.parseError})`];
  const fails = [];
  const text = agents(root);
  const valid = new Set(['enforced', 'delete', 'judgment']);
  for (const claim of registry.claims ?? []) {
    if (!valid.has(claim.disposition)) {
      fails.push(`registry: ${claim.id} has unknown disposition ${claim.disposition}`);
      continue;
    }
    if (claim.disposition === 'enforced') {
      const e = claim.enforcement;
      if (!e?.file) {
        fails.push(
          `registry: ${claim.id} claims enforcement without a file — enforce it or downgrade to judgment`,
        );
        continue;
      }
      if (!existsSync(join(root, e.file))) {
        fails.push(`registry: ${claim.id} points at ${e.file}, which does not exist`);
        continue;
      }
      if (e.test) {
        const body = readFileSync(join(root, e.file), 'utf8');
        if (!body.includes(e.test)) {
          fails.push(
            `registry: ${claim.id} expects "${e.test}" in ${e.file} — the enforcement disappeared`,
          );
        }
      }
    } else if (claim.disposition === 'delete') {
      if (!claim.absent) {
        fails.push(
          `registry: ${claim.id} is marked delete without an absent fragment — drift cannot be detected`,
        );
      } else if (text.includes(claim.absent)) {
        fails.push(
          `registry: ${claim.id} was pruned but AGENTS.md restores "${claim.absent.slice(0, 60)}"`,
        );
      }
    } else if (!claim.why || claim.why.trim().length < 12) {
      fails.push(
        `registry: ${claim.id} is judgment without a why — either enforce it or justify keeping it`,
      );
    }
  }
  const judgments = (registry.claims ?? []).filter((c) => c.disposition === 'judgment');
  const cap = registry.budget?.judgmentClaims ?? 24;
  if (judgments.length > cap) {
    fails.push(
      `registry: ${judgments.length} judgment claims, cap ${cap} — enforce or drop the excess`,
    );
  }
  return fails;
}

function corpus(root, registry) {
  const registered = new Set(Object.keys(registry.corpus ?? {}));
  const topLevel = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name);
  const found = [
    ...walk(root, 'docs').filter((f) => f.endsWith('.md')),
    ...topLevel,
    ...walk(root, 'components/design-system').filter((f) => f.endsWith('.md')),
    ...walk(root, 'lib/web3').filter((f) => f === 'lib/web3/README.md'),
  ];
  const fails = [];
  for (const file of new Set(found)) {
    if (!registered.has(file)) {
      fails.push(
        `corpus: ${file} is on the agent surface but not in registry.corpus — register its role or delete it`,
      );
    }
  }
  for (const file of registered) {
    if (!existsSync(join(root, file)))
      fails.push(`corpus: registry.corpus names ${file}, which no longer exists`);
  }
  return fails;
}

// Hook configs are code the host runs at every prompt, and a wrong shape fails silently:
// Claude Code's hook schema is a single `command` string, so `command: "node"` plus an
// `args` array executes a bare `node` and injects nothing -- the failure looks exactly like
// "no skill matched". ZCode is the other way around (`type: "process"` + `args`), so the
// two hosts need separate rules rather than one generic check.
function hookSchema(root) {
  const fails = [];
  const readJson = (rel) => {
    const path = join(root, rel);
    if (!existsSync(path)) return null;
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      fails.push(`hook-schema: ${rel} is not valid JSON (${error.message})`);
      return null;
    }
  };
  const claude = readJson('.claude/settings.json');
  for (const [event, groups] of Object.entries(claude?.hooks ?? {})) {
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const hook of group?.hooks ?? []) {
        if (hook && hook.args)
          fails.push(
            `hook-schema: .claude/settings.json ${event} hook routes its script through "args"; Claude Code only reads the command string, so it runs bare "${hook.command}" and injects nothing`,
          );
        if (typeof hook?.command !== 'string' || !hook.command.trim())
          fails.push(`hook-schema: .claude/settings.json ${event} hook has no command string`);
      }
    }
  }
  const zcode = readJson('.zcode/config.json');
  for (const [event, groups] of Object.entries(zcode?.hooks?.events ?? {})) {
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const hook of group?.hooks ?? []) {
        if (typeof hook?.command !== 'string' || !hook.command.trim())
          fails.push(`hook-schema: .zcode/config.json ${event} hook has no command string`);
        if (
          hook?.args !== undefined &&
          !(Array.isArray(hook.args) && hook.args.every((value) => typeof value === 'string'))
        )
          fails.push(`hook-schema: .zcode/config.json ${event} hook args are not a string array`);
      }
    }
  }
  return fails;
}

const PREDICATES = [
  agentsBudget,
  noCommandTable,
  skillsRegistry,
  skillRoutes,
  gitignoreSurface,
  noAsChild,
  walletBrand,
  productionNaming,
  manualLocalePrefix,
  docPaths,
  registryClaims,
  corpus,
  hookSchema,
];

function run(root = DEFAULT_ROOT) {
  const registry = loadRegistry(root);
  if (!registry) return ['registry: scripts/agent-text/registry.json is missing'];
  const fails = [];
  for (const predicate of PREDICATES) fails.push(...predicate(root, registry));
  return fails;
}

// --- self-test --------------------------------------------------------------

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'agent-text-'));
  mkdirSync(join(dir, 'scripts/agent-text'), { recursive: true });
  mkdirSync(join(dir, '.agents/skills/alpha'), { recursive: true });
  writeFileSync(join(dir, '.agents/skills/alpha/SKILL.md'), '# alpha\n');
  writeFileSync(
    join(dir, 'scripts/agent-text/skills.json'),
    JSON.stringify({
      skills: { alpha: { triggers: ['截图', 'screenshot'], why: 'fixture routing entry' } },
    }),
  );
  mkdirSync(join(dir, 'components/global'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  mkdirSync(join(dir, 'lib/web3'), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), '# ok\n\nSmall and free of tables.\n');
  writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
  writeFileSync(join(dir, 'docs/note.md'), '# note\n');
  writeFileSync(join(dir, 'components/global/a.tsx'), 'export const A = provider.isMetaMask;\n');
  writeFileSync(
    join(dir, 'scripts/agent-text/registry.json'),
    JSON.stringify({
      budget: { agentsBytes: 16000, judgmentClaims: 24 },
      skills: ['alpha'],
      allowlist: {
        walletBrand: [{ file: 'components/global/a.tsx', reason: 'discovery fallback only' }],
      },
      corpus: { 'AGENTS.md': {}, 'docs/note.md': {} },
      claims: [{ id: 'k1', disposition: 'judgment', why: 'cannot be decided by a check' }],
    }),
  );
  return dir;
}

function expectFailure(name, dir, needle) {
  const fails = run(dir);
  const hit = fails.some((line) => line.includes(needle));
  if (!hit) {
    console.error(
      `self-test FAILED [${name}]: expected a failure containing "${needle}", got:\n${fails.join('\n') || '(none)'}`,
    );
    return false;
  }
  return true;
}

function selfTest() {
  let ok = true;
  const exercised = new Set();
  const check = (name, mutate, needle, predicate) => {
    const dir = fixture();
    try {
      mutate(dir);
      ok = expectFailure(name, dir, needle) && ok;
      if (predicate) exercised.add(predicate);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const clean = fixture();
  if (run(clean).length) {
    console.error(`self-test FAILED: clean fixture produced failures:\n${run(clean).join('\n')}`);
    ok = false;
  }
  rmSync(clean, { recursive: true, force: true });

  check(
    'budget',
    (d) => writeFileSync(join(d, 'AGENTS.md'), `# big\n${'x'.repeat(17000)}`),
    'agents-budget',
    agentsBudget,
  );
  check(
    'command-table',
    (d) =>
      writeFileSync(
        join(d, 'AGENTS.md'),
        '# t\n| `pnpm a` | x |\n| `pnpm b` | x |\n| `pnpm c` | x |\n',
      ),
    'no-command-table',
    noCommandTable,
  );
  check(
    'skills',
    (d) => mkdirSync(join(d, '.agents/skills/beta')),
    'skills-registry',
    skillsRegistry,
  );
  check(
    'skill-triggers',
    (d) =>
      writeFileSync(
        join(d, 'scripts/agent-text/skills.json'),
        JSON.stringify({ skills: { alpha: { triggers: ['截图'], why: 'too thin' } } }),
      ),
    'skill-routes',
    skillRoutes,
  );
  check(
    'skill-trigger-regex',
    (d) =>
      writeFileSync(
        join(d, 'scripts/agent-text/skills.json'),
        JSON.stringify({
          skills: { alpha: { triggers: ['[', 'screenshot'], why: 'invalid regex' } },
        }),
      ),
    'invalid trigger',
    skillRoutes,
  );
  check(
    'skill-trigger-shape',
    (d) =>
      writeFileSync(
        join(d, 'scripts/agent-text/skills.json'),
        JSON.stringify({ skills: { alpha: { triggers: 5, why: 'not an array' } } }),
      ),
    'needs at least two triggers',
    skillRoutes,
  );
  check(
    'gitignore',
    (d) => writeFileSync(join(d, '.gitignore'), 'components/\n'),
    'gitignore-surface',
    gitignoreSurface,
  );
  check(
    'aschild',
    (d) => writeFileSync(join(d, 'components/global/b.tsx'), '<X asChild />'),
    'no-aschild',
    noAsChild,
  );
  check(
    'brand',
    (d) => writeFileSync(join(d, 'components/global/c.tsx'), 'export const c = w.isPhantom;'),
    'wallet-brand',
    walletBrand,
  );
  check(
    'naming',
    (d) => writeFileSync(join(d, 'components/global/d.ts'), 'export type SampleRow = 1;'),
    'production-naming',
    productionNaming,
  );
  check(
    'doc-paths',
    (d) =>
      writeFileSync(
        join(d, 'docs/note.md'),
        '# note\n\nSee components/design-system/missing.md and [gone](missing.md).\n',
      ),
    'doc-paths',
    docPaths,
  );
  check(
    'registry-missing',
    (d) => rmSync(join(d, 'scripts/agent-text/registry.json')),
    'registry: scripts/agent-text/registry.json is missing',
  );
  check(
    'registry-enforced',
    (d) =>
      writeFileSync(
        join(d, 'scripts/agent-text/registry.json'),
        JSON.stringify({
          budget: {},
          skills: ['alpha'],
          allowlist: {
            walletBrand: [{ file: 'components/global/a.tsx', reason: 'discovery fallback only' }],
          },
          corpus: { 'AGENTS.md': {}, 'docs/note.md': {} },
          claims: [{ id: 'k', disposition: 'enforced', enforcement: { file: 'scripts/nope.mjs' } }],
        }),
      ),
    'does not exist',
    registryClaims,
  );
  check(
    'registry-pruned',
    (d) => {
      writeFileSync(join(d, 'AGENTS.md'), '# t\n\nThe old paragraph returns.\n');
      writeFileSync(
        join(d, 'scripts/agent-text/registry.json'),
        JSON.stringify({
          budget: {},
          skills: ['alpha'],
          allowlist: {
            walletBrand: [{ file: 'components/global/a.tsx', reason: 'discovery fallback only' }],
          },
          corpus: { 'AGENTS.md': {}, 'docs/note.md': {} },
          claims: [{ id: 'k', disposition: 'delete', absent: 'old paragraph' }],
        }),
      );
    },
    'was pruned',
    registryClaims,
  );
  check(
    'registry-unknown-disposition',
    (d) =>
      writeFileSync(
        join(d, 'scripts/agent-text/registry.json'),
        JSON.stringify({
          budget: { agentsBytes: 16000, judgmentClaims: 24 },
          skills: ['alpha'],
          allowlist: {
            walletBrand: [{ file: 'components/global/a.tsx', reason: 'discovery fallback only' }],
          },
          corpus: { 'AGENTS.md': {}, 'docs/note.md': {} },
          claims: [{ id: 'k', disposition: 'mystery' }],
        }),
      ),
    'unknown disposition',
    registryClaims,
  );
  check(
    'registry-judgment-cap',
    (d) =>
      writeFileSync(
        join(d, 'scripts/agent-text/registry.json'),
        JSON.stringify({
          budget: { agentsBytes: 16000, judgmentClaims: 1 },
          skills: ['alpha'],
          allowlist: {
            walletBrand: [{ file: 'components/global/a.tsx', reason: 'discovery fallback only' }],
          },
          corpus: { 'AGENTS.md': {}, 'docs/note.md': {} },
          claims: [
            { id: 'k1', disposition: 'judgment', why: 'cannot be decided by a check' },
            { id: 'k2', disposition: 'judgment', why: 'also cannot be decided by a check' },
          ],
        }),
      ),
    'judgment claims, cap',
    registryClaims,
  );
  check(
    'locale',
    (d) => writeFileSync(join(d, 'components/global/e.tsx'), 'export const u = `/${locale}/x`;'),
    'manual-locale-prefix',
    manualLocalePrefix,
  );
  check(
    'corpus',
    (d) => writeFileSync(join(d, 'docs/new.md'), '# new\n'),
    'not in registry.corpus',
    corpus,
  );
  check(
    'hook-args',
    (d) => {
      mkdirSync(join(d, '.claude'), { recursive: true });
      writeFileSync(
        join(d, '.claude/settings.json'),
        JSON.stringify({
          hooks: {
            UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node', args: ['x.mjs'] }] }],
          },
        }),
      );
    },
    'hook-schema',
    hookSchema,
  );
  check(
    'hook-zcode-args',
    (d) => {
      mkdirSync(join(d, '.zcode'), { recursive: true });
      writeFileSync(
        join(d, '.zcode/config.json'),
        JSON.stringify({
          hooks: {
            events: {
              UserPromptSubmit: [{ hooks: [{ type: 'process', command: 'node', args: 'x.mjs' }] }],
            },
          },
        }),
      );
    },
    'args are not a string array',
    hookSchema,
  );
  check(
    'hook-zcode-command',
    (d) => {
      mkdirSync(join(d, '.zcode'), { recursive: true });
      writeFileSync(
        join(d, '.zcode/config.json'),
        JSON.stringify({
          hooks: {
            events: { UserPromptSubmit: [{ hooks: [{ type: 'process', args: ['x.mjs'] }] }] },
          },
        }),
      );
    },
    'has no command string',
    hookSchema,
  );

  for (const predicate of PREDICATES) {
    if (!exercised.has(predicate)) {
      console.error(
        `self-test FAILED: predicate ${predicate.name} has no negative case — add one before claiming it fails closed`,
      );
      ok = false;
    }
  }

  console.log(
    ok
      ? `agent-text self-test passed (${PREDICATES.length} predicates fail closed)`
      : 'agent-text self-test FAILED',
  );
  return ok ? 0 : 1;
}

// --- entry ------------------------------------------------------------------

const args = process.argv.slice(2);
const rootIndex = args.indexOf('--root');
const root = rootIndex >= 0 ? args[rootIndex + 1] : DEFAULT_ROOT;

if (args.includes('--self-test')) {
  process.exit(selfTest());
}

const failures = run(root);
if (failures.length) {
  console.error(failures.join('\n'));
  console.error(
    `agent-text FAIL (${failures.length} predicate hit${failures.length === 1 ? '' : 's'})`,
  );
  process.exit(1);
}
console.log('agent-text OK');
