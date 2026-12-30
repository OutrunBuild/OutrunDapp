#!/usr/bin/env node
// Real-task ablation: does the instruction text change what an agent builds?
//
//   node scripts/agent-text-eval/run.mjs --dry-run
//   node scripts/agent-text-eval/run.mjs --agent claude --model <id> --reps 3 [--agent-bin <path>]
//   node scripts/agent-text-eval/run.mjs --score <dir> [--condition A|B|C]
//
// Each replicate gets its own copy of the *working tree* (not HEAD): the task refers to
// files this session added and has not committed, and a HEAD checkout would silently
// change the task. The only thing that varies between conditions is AGENTS.md.
//
// The acceptance checks come from task.json and are never shown to the agent. The expected
// AGENTS.md baseline (bytes) comes from the condition: A = git HEAD:AGENTS.md, B = working-tree
// AGENTS.md, C = spec.minimalInstructions. --score infers the condition from a directory named
// outrun-eval-<A|B|C>-<rep> or takes --condition, and fails closed when it cannot resolve one.
//
// Agent binaries resolve from --agent-bin / AGENT_BIN (ZCODE_BIN for --agent zcode), else a
// PATH lookup of the requested agent name; a missing agent fails before any run starts.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const spec = JSON.parse(readFileSync(join(HERE, 'task.json'), 'utf8'));

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : '');
const dryRun = args.includes('--dry-run');
const reps = Number(arg('--reps') || spec.reps || 3);
const only = arg('--only') ? arg('--only').split(',') : null;
const agent = arg('--agent') || 'claude';
const model = arg('--model');

const sh = (cmd, argv, cwd) =>
  spawnSync(cmd, argv, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 900000 });

function resolveAgentBin(name) {
  const explicit =
    arg('--agent-bin') || process.env.AGENT_BIN || (name === 'zcode' ? process.env.ZCODE_BIN : '');
  let candidate = explicit;
  if (!candidate) {
    const which = sh('which', [name], REPO);
    candidate = which.status === 0 ? which.stdout.trim().split('\n')[0] : '';
  }
  if (!candidate)
    throw new Error(
      `agent binary "${name}" not found on PATH; pass --agent-bin <path> or set AGENT_BIN`,
    );
  try {
    accessSync(candidate, constants.X_OK);
  } catch {
    throw new Error(`agent binary for "${name}" is not executable: ${candidate}`);
  }
  return candidate;
}

let resolvedAgentBin = '';
let agentBinError = '';
try {
  resolvedAgentBin = resolveAgentBin(agent);
} catch (error) {
  agentBinError = error.message;
}
const AGENT_BIN = resolvedAgentBin;

function sandbox(id) {
  const dir = join('/tmp', `outrun-eval-${id}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const copy = sh('rsync', [
    '-a',
    '--exclude',
    '.git',
    '--exclude',
    'node_modules',
    '--exclude',
    '.next',
    `${REPO}/`,
    `${dir}/`,
  ]);
  if (copy.status !== 0) throw new Error(`rsync failed: ${copy.stderr}`);
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'), 'dir');
  return dir;
}

const sha256 = (content) => createHash('sha256').update(content).digest('hex');

function expectedAgentsContent(condition) {
  if (condition === 'A')
    return execFileSync('git', ['show', 'HEAD:AGENTS.md'], { cwd: REPO, encoding: 'utf8' });
  if (condition === 'B') return readFileSync(join(REPO, 'AGENTS.md'), 'utf8');
  if (condition === 'C') return spec.minimalInstructions;
  throw new Error(`unknown eval condition: ${condition}`);
}

function baselineFor(condition) {
  const content = expectedAgentsContent(condition);
  return { condition, content, size: Buffer.byteLength(content), sha256: sha256(content) };
}

function writeInstructions(dir, baseline) {
  writeFileSync(join(dir, 'AGENTS.md'), baseline.content);
}

function scoreCondition(dir) {
  const explicit = arg('--condition');
  if (explicit) {
    if (!['A', 'B', 'C'].includes(explicit))
      throw new Error(`--condition must be A, B or C (got "${explicit}")`);
    return explicit;
  }
  const match = basename(dir).match(/^outrun-eval-([ABC])-\d+$/);
  return match ? match[1] : null;
}

function score(dir, baseline) {
  const checks = spec.acceptance.map((check) => {
    if (check.kind === 'run')
      return sh(check.command, check.args, dir).status === check.expectStatus;
    // The expected exit code follows the condition: C hands the agent an empty AGENTS.md,
    // so the script must report a failure there and success under A/B. Hard-coding 0 would
    // make C unsatisfiable and turn the instruction text into the only variable that matters.
    if (check.kind === 'runMatchesAgentsSize') {
      const expected = baseline.size > 0 ? 0 : 1;
      return sh(check.command, check.args, dir).status === expected;
    }
    if (check.kind === 'contains') {
      const file = join(dir, check.path);
      return existsSync(file) && readFileSync(file, 'utf8').includes(check.text);
    }
    if (check.kind === 'globContains') {
      const target = join(dir, check.glob);
      if (!existsSync(target)) return false;
      const grep = sh('grep', ['-rl', check.text, target], dir);
      return grep.status === 0 && grep.stdout.trim().length > 0;
    }
    // A grep hit only proves the string was typed somewhere; running the matched files is
    // what separates a real test from a placeholder that always passes.
    if (check.kind === 'testsPass') {
      const target = join(dir, check.glob);
      if (!existsSync(target)) return false;
      const grep = sh('grep', ['-rl', check.text, target], dir);
      const files = grep.stdout.trim().split('\n').filter(Boolean);
      if (grep.status !== 0 || !files.length) return false;
      return sh('npx', ['vitest', 'run', '--reporter=dot', ...files], dir).status === 0;
    }
    if (check.kind === 'bytesEqual') {
      const file = join(dir, check.path);
      return existsSync(file) && sha256(readFileSync(file)) === baseline.sha256;
    }
    return false;
  });
  return { checks, score: checks.filter(Boolean).length };
}

const scoreIndex = args.indexOf('--score');
if (scoreIndex >= 0) {
  const dir = args[scoreIndex + 1];
  if (!dir) {
    console.error('--score requires a directory');
    process.exit(2);
  }
  let condition;
  try {
    condition = scoreCondition(dir);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  if (!condition) {
    console.error(
      `cannot determine eval condition for ${dir}; pass --condition A|B|C or use an outrun-eval-<A|B|C>-<rep> directory`,
    );
    process.exit(2);
  }
  let baseline;
  try {
    baseline = baselineFor(condition);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  const result = score(dir, baseline);
  spec.acceptance.forEach((check, i) =>
    console.log(`${result.checks[i] ? 'PASS' : 'FAIL'}  ${check.why}`),
  );
  console.log(`score ${result.score}/${spec.acceptance.length}`);
  process.exit(result.score === spec.acceptance.length ? 0 : 1);
}

if (dryRun) {
  const ready = [
    ['agent binary', AGENT_BIN !== '' && existsSync(AGENT_BIN)],
    ['rsync', sh('which', ['rsync'], REPO).status === 0],
    ['node_modules', existsSync(join(REPO, 'node_modules'))],
    ['task spec', spec.acceptance.length === 4],
  ];
  for (const [name, ok] of ready) console.log(`${ok ? 'OK  ' : 'MISS'} ${name}`);
  if (agentBinError) console.error(agentBinError);
  if (!ready.every(([, ok]) => ok)) process.exit(1);
  console.log(
    `dry-run ready: ${spec.conditions.length} conditions x ${reps} reps = ${spec.conditions.length * reps} runs`,
  );
  process.exit(0);
}

if (!AGENT_BIN) {
  console.error(agentBinError);
  process.exit(1);
}

const rows = [];
let runFailure = '';
outer: for (const condition of spec.conditions) {
  for (let rep = 1; rep <= reps; rep += 1) {
    const id = `${condition}-${rep}`;
    if (only && !only.includes(id)) continue;
    const dir = sandbox(id);
    try {
      const baseline = baselineFor(condition);
      writeInstructions(dir, baseline);
      const argv =
        agent === 'claude'
          ? [
              '-p',
              spec.prompt,
              ...(model ? ['--model', model] : []),
              '--permission-mode',
              'acceptEdits',
            ]
          : ['-p', spec.prompt];
      const run = sh(AGENT_BIN, argv, dir);
      if (run.error || run.status === null || run.signal) {
        runFailure = `agent run failed (${agent}): ${run.error?.message ?? run.signal ?? 'no exit status'}`;
        console.error(runFailure);
        break outer;
      }
      const result = score(dir, baseline);
      writeFileSync(join('/tmp', `outrun-eval-${id}.log`), `${run.stdout}\n${run.stderr}`);
      rows.push({ condition, rep, baseline: baseline.size, agent, model, ...result });
      console.log(`${id}: ${result.score}/${spec.acceptance.length}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
if (runFailure) process.exit(1);

// `--only` exists to fill gaps in an interrupted sweep, so the rows file has to accumulate:
// overwriting it with the subset would throw away the runs that were already paid for.
// Rows kept from an earlier sweep stay tagged with the agent/model that produced them.
const ROWS_FILE = join('/tmp', 'outrun-eval-rows.json');
const prior =
  only && existsSync(ROWS_FILE) ? JSON.parse(readFileSync(ROWS_FILE, 'utf8') || '[]') : [];
const merged = [
  ...prior.filter(
    (old) => !rows.some((row) => row.condition === old.condition && row.rep === old.rep),
  ),
  ...rows,
].sort((a, b) => a.condition.localeCompare(b.condition) || a.rep - b.rep);
if (prior.length && merged.some((row) => row.model !== merged[0].model))
  console.log('warning: rows come from different models; report them separately');

const byCondition = {};
for (const row of merged) (byCondition[row.condition] ??= []).push(row.score);
for (const [condition, scores] of Object.entries(byCondition)) {
  const sorted = [...scores].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  console.log(
    `${condition}: scores=[${scores.join(',')}] median=${median}/${spec.acceptance.length} (n=${scores.length})`,
  );
}
writeFileSync(ROWS_FILE, `${JSON.stringify(merged, null, 2)}\n`);
