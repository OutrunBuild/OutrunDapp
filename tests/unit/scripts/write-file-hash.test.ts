// write-file-hash re-records a generated artifact's sha256 line. The tamper guard is the contract under
// test: a changed input is refused by name so an update cannot happen by accident, and --replace is how a
// deliberate re-record (AGENTS.md §1.5) asks for it. Exercised through the CLI in a throwaway directory.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = join(process.cwd(), 'scripts/write-file-hash.mjs');
let roots: string[] = [];

const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const recorded = (input: string) => `${sha256(input)}  ${input}\n`;

function run(input?: string, output?: string, ...flags: string[]) {
  const args = [SCRIPT];
  if (input !== undefined) args.push('--input', input);
  if (output !== undefined) args.push('--output', output);
  return spawnSync(process.execPath, [...args, ...flags], { encoding: 'utf8' });
}

/** A first record of `content` at a fresh input/output pair; later tests change the input and re-run. */
function record(content: string) {
  const root = mkdtempSync(join(tmpdir(), 'write-file-hash-'));
  roots.push(root);
  const input = join(root, 'artifact.txt');
  const output = join(root, 'artifact.sha256');
  writeFileSync(input, content);
  return { root, input, output, first: run(input, output) };
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

describe('write-file-hash', () => {
  it('writes the sha256sum-format line for a new record', () => {
    const { input, output, first } = record('lock v1');
    expect(first.status).toBe(0);
    expect(readFileSync(output, 'utf8')).toBe(recorded(input));
    expect(first.stdout.trim()).toBe(recorded(input).trim());
  });

  it('is idempotent while the input still matches its record', () => {
    const { input, output } = record('lock v1');
    expect(run(input, output).status).toBe(0);
    expect(readFileSync(output, 'utf8')).toBe(recorded(input));
  });

  it('refuses a changed input so an update cannot happen by accident', () => {
    const { input, output } = record('lock v1');
    const before = readFileSync(output, 'utf8');
    writeFileSync(input, 'lock v2');
    const result = run(input, output);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('refusing overwrite');
    expect(result.stderr).toContain('--replace');
    expect(readFileSync(output, 'utf8')).toBe(before);
  });

  it('re-records a changed input when asked to by --replace', () => {
    const { input, output } = record('lock v1');
    writeFileSync(input, 'lock v2');
    const result = run(input, output, '--replace');
    expect(result.status).toBe(0);
    expect(readFileSync(output, 'utf8')).toBe(recorded(input));
  });

  it('keys the guard on the input path, so a record of another file is replaced without --replace', () => {
    const { root, output } = record('lock v1');
    const other = join(root, 'other.txt');
    writeFileSync(other, 'other');
    expect(run(other, output).status).toBe(0);
    expect(readFileSync(output, 'utf8')).toBe(recorded(other));
  });

  it('rejects a missing input file and missing arguments with exit 2', () => {
    const { root } = record('lock v1');
    expect(run(join(root, 'missing.txt'), join(root, 'out.sha256')).status).toBe(2);
    expect(run().status).toBe(2);
  });
});
