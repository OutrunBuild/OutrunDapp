// Skill routing is a command, not a paragraph: the trigger table must resolve to real
// files, must fire on the obvious task wording, and must stay silent when nothing matches
// (a hook that prints "no skill" on every turn is pure context cost).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const route = (args: string[], input?: string) =>
  execFileSync(process.execPath, [join(repo, 'scripts', 'skill-route.mjs'), ...args], {
    cwd: repo,
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
const routeInEnv = (args: string[], env: Record<string, string>, input?: string) =>
  execFileSync(process.execPath, [join(repo, 'scripts', 'skill-route.mjs'), ...args], {
    cwd: repo,
    encoding: 'utf8',
    input,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

describe('skill-route', () => {
  it('keeps the product workflow reachable with or without a skill and at session start', () => {
    const guide = 'docs/page-briefs/README.md';
    const catalog = 'docs/page-briefs/surfaces.json';
    const instructions = readFileSync(join(repo, 'AGENTS.md'), 'utf8');
    const entry = instructions.split('\n').find((line) => line.includes(guide));
    expect(entry).toContain(catalog);
    expect(readFileSync(join(repo, guide), 'utf8')).toContain('## 行为变更');
    expect(JSON.parse(readFileSync(join(repo, catalog), 'utf8')).entries.length).toBeGreaterThan(0);
    for (const output of [
      route(['--task', '修一下 APR 计算']),
      route(['--task', '调整发现页排序逻辑，保留原有分页行为']),
      route(['--task', '新增一个跨链状态弹窗并截图']),
      route(['--hook'], JSON.stringify({ hook_event_name: 'SessionStart' })),
      route(['--hook'], JSON.stringify({ prompt: '调整交叉链状态弹窗的截图' })),
    ]) {
      expect(output).toContain(guide);
      expect(output).toContain(catalog);
    }
  });

  it('routes a UI task with screenshots to the design entry and the browser skill', () => {
    const output = route(['--task', '给经济体卡加一个跨链状态行并截图走查']);
    expect(output).toContain('outrun-design-system');
    expect(output).toContain('agent-browser');
    expect(output).toContain('SKILL:');
  });

  it('routes a platform question to modern-web-guidance', () => {
    expect(route(['--task', '把钱包弹窗改成 dialog，注意 focus 顺序'])).toContain(
      'modern-web-guidance',
    );
  });

  it('「…」 quotes are citations, not instructions; backticks stay routing signals', () => {
    const quoted = route(['--task', '修一下钩子配置，引用示例「把钱包弹窗改成 dialog」仅作说明']);
    expect(quoted).toContain('SKILL: none');

    const backticked = route(['--task', '把 `Dialog` 组件改成受控开关']);
    expect(backticked).toContain('modern-web-guidance');
  });

  it('prints SKILL: none when nothing matches', () => {
    expect(route(['--task', '修一下 APR 计算'])).toContain('SKILL: none');
  });

  it('the hook injects a routing block only on a match, and stays silent otherwise', () => {
    const matched = route(['--hook'], JSON.stringify({ prompt: '调整交叉链状态弹窗的截图' }));
    expect(matched).toContain('<skill-routing>');
    expect(matched).toContain('agent-browser');

    const silent = route(['--hook'], JSON.stringify({ prompt: '修一下 APR 计算' }));
    expect(silent.trim()).toBe('');
  });

  it('carries a self-proof id so injection can be verified inside the session', () => {
    const payload = JSON.stringify({ prompt: '把钱包弹窗改成 dialog' });
    const first = route(['--hook'], payload);
    const second = route(['--hook'], payload);
    const id = /id: ([0-9a-f]{8})/.exec(first)?.[1];
    expect(id).toBeTruthy();
    expect(second).toContain(`id: ${id}`);
  });

  it('the hook contract holds for every payload shape a host may send', () => {
    expect(route(['--verify'])).toContain('skill-route --verify OK');
  });

  it('zcode hosts get strict JSON with additionalContext; claude hosts keep plain text', () => {
    const zcode = routeInEnv(
      ['--hook'],
      { ZCODE_PROJECT_DIR: repo },
      JSON.stringify({ prompt: '调整交叉链状态弹窗的截图' }),
    );
    const payload = JSON.parse(zcode);
    expect(payload.additionalContext).toContain('<skill-routing>');
    expect(payload.additionalContext).toContain('agent-browser');

    const silent = routeInEnv(
      ['--hook'],
      { ZCODE_PROJECT_DIR: repo },
      JSON.stringify({ prompt: '修一下 APR 计算' }),
    );
    expect(silent.trim()).toBe('');
  });

  it('a session-start hook (no prompt) gets the generated table, not silence', () => {
    const output = route(['--hook'], JSON.stringify({ hook_event_name: 'SessionStart' }));
    expect(output).toContain('<skill-routing>');
    expect(output).toContain('→ agent-browser');
    expect(output).toContain('pnpm skill:route --task');
  });

  it('accepts ZCode camelCase hookEventName as well as Claude snake_case', () => {
    const zcode = route(['--hook'], JSON.stringify({ hookEventName: 'SessionStart' }));
    expect(zcode).toContain('<skill-routing>');
  });
});

describe('skill-route benchmark', () => {
  // Each case spawns the router once; 29 spawns do not fit the 5s default under a fully
  // parallel suite, and the assertion is about routing, not about latency.
  it('routes every seeded task description and stays quiet on ordinary code work', () => {
    const output = execFileSync(
      process.execPath,
      [join(repo, 'scripts', 'skill-route-bench.mjs')],
      {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    expect(output).toMatch(/cases \d+\/\d+ \(100\.0%\)/);
  }, 30_000);
});
