#!/usr/bin/env node
// Skill routing as a command, not as prose.
//
//   pnpm skill:route --task "给经济体卡加一个跨链状态行"
//   pnpm skill:route --list
//   pnpm skill:route --check                 (gate: table <-> .agents/skills, paths, triggers)
//   node scripts/skill-route.mjs --hook      (UserPromptSubmit hook: reads {prompt} on stdin)
//
// Why a command: routing prose in AGENTS.md depended on the model remembering to apply
// it, and it did not. A command prints the path, so loading becomes an action instead of
// a recollection. The hook turns it into an unconditional turn-start action where the
// harness supports UserPromptSubmit; everywhere else it is one call at task start.
// Output shape follows the host: ZCode validates hook stdout as strict JSON and drops
// plain text, so there the block goes out wrapped in {additionalContext}; Claude Code
// injects plain stdout text as-is. ZCode announces itself via ZCODE_PROJECT_DIR.
//
// No match prints nothing (a hook that appends "no skill" to every prompt is pure cost).

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const TABLE = JSON.parse(readFileSync(join(REPO, 'scripts/agent-text/skills.json'), 'utf8')).skills;
const REGISTRY = JSON.parse(readFileSync(join(REPO, 'scripts/agent-text/registry.json'), 'utf8'));

const args = process.argv.slice(2);
const arg = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : '';
};

function route(task) {
  // 「…」/『…』 spans are citations, not instructions: a task brief quoting an example
  // prompt routed the example's skills at the brief itself. Strip them before matching;
  // backticks stay, because `Dialog`-style identifiers are real routing signals.
  const text = task.replace(/「[^「」]*」|『[^『』]*』/g, ' ').toLowerCase();
  const hits = [];
  for (const [name, entry] of Object.entries(TABLE)) {
    if (entry.triggers.some((trigger) => new RegExp(trigger, 'i').test(text))) {
      hits.push({ name, why: entry.why, path: `.agents/skills/${name}/SKILL.md` });
    }
  }
  return hits;
}

function check() {
  const fails = [];
  const registered = [...REGISTRY.skills].sort();
  const tabled = Object.keys(TABLE).sort();
  for (const name of registered) {
    if (!tabled.includes(name))
      fails.push(`skill-routes: ${name} is registered but has no triggers`);
  }
  for (const name of tabled) {
    if (!registered.includes(name))
      fails.push(`skill-routes: ${name} has triggers but is not in registry.skills`);
    const skillMd = join(REPO, '.agents/skills', name, 'SKILL.md');
    if (!existsSync(skillMd))
      fails.push(`skill-routes: .agents/skills/${name}/SKILL.md is missing`);
    const entry = TABLE[name];
    if (!Array.isArray(entry.triggers) || entry.triggers.length < 2) {
      fails.push(`skill-routes: ${name} needs at least two triggers (one Chinese, one English)`);
    }
    for (const trigger of entry.triggers ?? []) {
      try {
        new RegExp(trigger, 'i');
      } catch (error) {
        fails.push(`skill-routes: ${name} has an invalid trigger "${trigger}" (${error.message})`);
      }
    }
    if (!entry.why || entry.why.length < 8) fails.push(`skill-routes: ${name} needs a why`);
  }
  return fails;
}

if (args.includes('--check')) {
  const fails = check();
  if (fails.length) {
    console.error(fails.join('\n'));
    process.exit(1);
  }
  console.log(
    `skill-routes OK (${Object.keys(TABLE).length} skills, triggers resolve and match the registry)`,
  );
  process.exit(0);
}

if (args.includes('--list')) {
  for (const [name, entry] of Object.entries(TABLE)) {
    console.log(`${name.padEnd(30)} ${entry.triggers.join(' | ')}`);
  }
  process.exit(0);
}

// .agents/skills/ is the single project registry, and hosts that read it (ZCode among
// them) need no per-host copy. .claude/skills and .zcode/skills are optional extra
// surfaces: a short list there is a deliberate prune, not a gap. The only hard failure is
// a link that points at nothing, because that is a load attempt that cannot succeed.
const HOST_DIRS = ['.claude/skills', '.zcode/skills'];

function hostReport() {
  return HOST_DIRS.filter((dir) => existsSync(join(REPO, dir))).map((dir) => {
    const listed = readdirSync(join(REPO, dir));
    const abs = join(REPO, dir);
    return {
      dir: `./${dir}`,
      listed,
      dangling: listed.filter((name) => !existsSync(join(abs, name))),
      shared: listed.filter((name) => REGISTRY.skills.includes(name)),
    };
  });
}

if (args.includes('--doctor')) {
  const rows = hostReport();
  if (!rows.length) {
    console.log('skill-route --doctor: no host skill directories present (nothing to check)');
    process.exit(0);
  }
  let broken = 0;
  for (const row of rows) {
    if (row.dangling.length) broken += row.dangling.length;
    console.log(
      `${row.dangling.length ? 'BROKEN' : 'OK    '} ${row.dir}: ${row.listed.length} entries, ${row.shared.length} from this repo, ${row.dangling.length} dangling`,
    );
    if (row.dangling.length) console.log(`      dangling: ${row.dangling.join(', ')}`);
  }
  console.log('附加面缺项是允许的：宿主读 .agents/skills 时无需逐宿主复制。');
  process.exit(broken ? 1 : 0);
}

if (args.includes('--link')) {
  const all = args.includes('--all');
  let repaired = 0;
  let added = 0;
  for (const dir of HOST_DIRS) {
    const hostRoot = dir.split('/')[0];
    if (!existsSync(join(REPO, hostRoot))) continue;
    const abs = join(REPO, dir);
    mkdirSync(abs, { recursive: true });
    for (const name of readdirSync(abs)) {
      if (existsSync(join(abs, name))) continue;
      if (!REGISTRY.skills.includes(name)) continue;
      unlinkSync(join(abs, name));
      symlinkSync(`../../.agents/skills/${name}`, join(abs, name), 'dir');
      repaired += 1;
    }
    if (!all) continue;
    for (const name of REGISTRY.skills) {
      const target = join(abs, name);
      if (existsSync(target)) continue;
      symlinkSync(`../../.agents/skills/${name}`, target, 'dir');
      added += 1;
    }
  }
  console.log(
    `skill-route --link: ${repaired} dangling repaired, ${added} added${all ? ' (--all)' : ''}`,
  );
  process.exit(0);
}

// Hosts hand a prompt-submit hook different payloads: Claude Code sends {prompt},
// others send {text}/{message}, and some pipe the raw prompt. Accept all of them; an
// unparsable payload is treated as plain text rather than as "no match".
function promptFrom(raw) {
  try {
    const payload = JSON.parse(raw);
    return String(payload.prompt ?? payload.text ?? payload.message ?? payload.user_prompt ?? '');
  } catch {
    return raw.trim();
  }
}

if (args.includes('--verify')) {
  // Self-check the hook contract without a host: four payload shapes, expected output.
  const cases = [
    {
      name: 'json {prompt}',
      input: JSON.stringify({ prompt: '给经济体卡加一个状态行并截图' }),
      expect: ['agent-browser', 'outrun-design-system'],
    },
    {
      name: 'json {text}',
      input: JSON.stringify({ text: '把钱包弹窗改成 dialog' }),
      expect: ['modern-web-guidance'],
    },
    { name: 'raw text', input: '对首页做一次无障碍审计', expect: ['web-design-guidelines'] },
    {
      name: 'no match stays silent',
      input: JSON.stringify({ prompt: '修一下 APR 计算' }),
      expect: [],
    },
    { name: 'malformed json does not crash', input: '{not json', expect: [] },
  ];
  let failed = 0;
  for (const testCase of cases) {
    const hits = route(promptFrom(testCase.input));
    const names = hits.map((hit) => hit.name);
    const ok =
      testCase.expect.every((skill) => names.includes(skill)) &&
      (testCase.expect.length > 0 || names.length === 0);
    if (!ok) failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${testCase.name}  -> [${names.join(', ')}]`);
  }
  // The block shape matters to the host: it must be plain text on stdout, exit 0.
  const block = renderBlock(route('给经济体卡加一个状态行并截图'));
  const shaped =
    block.startsWith('<skill-routing>') && block.trimEnd().endsWith('</skill-routing>');
  const injectId = promptDigest('把钱包弹窗改成 dialog');
  const idOk =
    injectId.length === 8 &&
    renderBlock(route('把钱包弹窗改成 dialog'), injectId).includes('id: ' + injectId);
  console.log(`${idOk ? 'PASS' : 'FAIL'}  injection id (self-proof marker)`);
  if (!idOk) failed += 1;
  console.log(`${shaped ? 'PASS' : 'FAIL'}  block shape`);
  if (!shaped) failed += 1;
  // Flip the ZCode flag for this probe; a host that already set it keeps its value.
  const priorFlag = process.env.ZCODE_PROJECT_DIR;
  process.env.ZCODE_PROJECT_DIR = REPO;
  const zcodeOut = toHostStdout(renderBlock(route('给经济体卡加一个状态行并截图')));
  if (priorFlag === undefined) delete process.env.ZCODE_PROJECT_DIR;
  else process.env.ZCODE_PROJECT_DIR = priorFlag;
  let jsonShaped = false;
  try {
    const payload = JSON.parse(zcodeOut);
    jsonShaped =
      typeof payload.additionalContext === 'string' &&
      payload.additionalContext.startsWith('<skill-routing>');
  } catch {}
  console.log(`${jsonShaped ? 'PASS' : 'FAIL'}  zcode stdout is strict JSON`);
  if (!jsonShaped) failed += 1;
  // A session-start hook has no prompt: it must get the generated table, not silence.
  const table = renderTable();
  const tableOk =
    table.includes('agent-browser') &&
    table.includes('outrun-design-system') &&
    table.startsWith('<skill-routing>') &&
    Object.keys(TABLE).every((name) => table.includes(name));
  console.log(
    `${tableOk ? 'PASS' : 'FAIL'}  session-start table (all ${Object.keys(TABLE).length} skills)`,
  );
  if (!tableOk) failed += 1;
  console.log(
    failed
      ? `skill-route --verify: ${failed} failure(s)`
      : 'skill-route --verify OK (5 payloads + block shape + injection id + session table)',
  );
  process.exit(failed ? 1 : 0);
}

function renderBlock(hits, id = '') {
  if (!hits.length) return '';
  return [
    '<skill-routing>',
    `id: ${id}`,
    '本回合命中的 skill，动手前先读对应文件并加载：',
    ...hits.map((hit) => `- ${hit.name}: ${hit.path}（${hit.why}）`),
    '首条回复写明 `SKILL: <名字>` 或 `SKILL: none`。',
    '</skill-routing>',
    '',
  ].join('\n');
}

// ZCode validates hook stdout as strict JSON and silently drops plain text; Claude Code
// injects plain stdout text. ZCode announces itself via ZCODE_PROJECT_DIR in the hook env.
function toHostStdout(block) {
  if (!block) return '';
  return process.env.ZCODE_PROJECT_DIR ? JSON.stringify({ additionalContext: block }) : block;
}

// SessionStart cannot see the prompt, so it gets the whole (short) trigger table instead
// of a match. Generated from skills.json, so it cannot drift the way hand-written routing
// prose did; one line per skill, first trigger only.
function promptDigest(prompt) {
  return createHash('sha256').update(prompt).digest('hex').slice(0, 8);
}

function renderTable() {
  return [
    '<skill-routing>',
    '本仓 skill 触发表（由 scripts/agent-text/skills.json 生成，勿手改）：',
    ...Object.entries(TABLE).map(
      ([name, entry]) => `- ${entry.triggers.slice(0, 3).join('/')} → ${name}`,
    ),
    '动手前跑 `pnpm skill:route --task "<任务>"` 取准确路径；首条回复写 `SKILL: <名字>` 或 `SKILL: none`。',
    '</skill-routing>',
    '',
  ].join('\n');
}

const task = args.includes('--hook') ? readFileSync(0, 'utf8') : arg('--task');

if (args.includes('--hook')) {
  // Hosts that carry a prompt send it; a session-start hook sends no prompt, so answer
  // with the table rather than an empty match.
  // ZCode names the field `hookEventName` (camelCase), Claude Code `hook_event_name`.
  let event = '';
  try {
    const payload = JSON.parse(task);
    event = payload.hook_event_name ?? payload.hookEventName ?? '';
  } catch {
    event = '';
  }
  if (event === 'SessionStart') {
    process.stdout.write(toHostStdout(renderTable()));
    process.exit(0);
  }
  const prompt = promptFrom(task);
  const hits = route(prompt);
  if (hits.length) {
    // stdout is a pipe in hook mode: write, never process.exit(), or the block is truncated.
    process.stdout.write(toHostStdout(renderBlock(hits, promptDigest(prompt))));
  }
} else {
  if (!task) {
    console.error('usage: skill-route --task "<任务描述>" | --list | --check | --hook');
    process.exit(2);
  }

  const hits = route(task);
  if (!hits.length) {
    console.log('SKILL: none');
  } else {
    for (const hit of hits) console.log(`${hit.name}\t${hit.path}\t${hit.why}`);
    console.log(
      `\n先加载上面列出的 skill，再动手；首条回复写明 SKILL: ${hits.map((h) => h.name).join(', ')}。`,
    );
  }
}
