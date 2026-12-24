import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { briefs, cells, read, readSources, readSpec } from './check-source-drift.mjs';

const definitions = new Map();
const failures = [];
const refs = /(?<![\w-])(?:req|surface|state|source)\.[\w-]+(?:\.[\w-]+)*/g;
const catalog = join(briefs, 'surfaces.json');

function define(id, file) {
  if (
    !/^(?:surface|(?:state|source|req)\.[a-z][a-z0-9-]*)\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)
  )
    failures.push(file + ': invalid ID ' + id);
  if (definitions.has(id)) failures.push(file + ': duplicate ' + id);
  definitions.set(id, file);
}

function reference(id, kind, file) {
  if (!id.startsWith(kind + '.') || !definitions.has(id))
    failures.push(file + ': invalid ' + kind + ' ' + id);
}

function checkFile(owner, target, checkOwner) {
  try {
    const content = readSpec(target);
    if (checkOwner && /^- surfaces\.json ID[：:]\s*([\w.-]+)/m.exec(content)?.[1] !== owner) {
      failures.push(owner + ': owner mismatch in ' + target);
    }
  } catch (error) {
    failures.push(owner + ': ' + error.message);
  }
}

function checkSurfaces(entries) {
  const paths = new Set();
  for (const { id, kind, path, spec, tabBriefs, sources, mountPoints = [] } of entries) {
    if (!id.startsWith('surface.')) failures.push('Invalid surface ' + id);
    define(id, catalog);
    if (kind === 'route' || kind === 'internal') {
      if (!path?.startsWith('/')) failures.push(id + ': missing route');
      if (paths.has(path)) failures.push('duplicate route ' + path);
      paths.add(path);
    } else if (!['embedded-flow', 'global-surface'].includes(kind) || path !== null)
      failures.push(id + ': invalid kind or path');
    if (kind === 'embedded-flow' && (!Array.isArray(mountPoints) || !mountPoints.length))
      failures.push(id + ': missing host');
    for (const host of mountPoints) {
      const parent = entries.find((entry) => entry.id === host.split(' ')[0]);
      if (kind !== 'embedded-flow' || parent?.kind !== 'route')
        failures.push(id + ': invalid host ' + host);
    }
    checkFile(id, spec, true);
    for (const target of Object.values(tabBriefs ?? {})) checkFile(id, target, true);
    if (!Array.isArray(sources) || !sources.length) failures.push(id + ': missing sources');
    for (const source of sources ?? []) {
      if (/^(docs\/|components\/|DESIGN\.md$)/.test(source)) checkFile(id, source, false);
      else reference(source, 'source', id);
    }
  }
}

function checkMatrix(entries, documents) {
  const states = read(join(briefs, 'state-catalog.md')).split(/^## 组件细分状态/m)[0];
  const required = states
    .split('\n')
    .filter((line) => /^\|\s*state\./.test(line))
    .map((line) => cells(line)[0]);
  const rows = read(join(briefs, 'state-coverage-matrix.md'))
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map(cells);
  const routes = entries.filter((entry) => entry.kind === 'route').map((entry) => entry.path);
  const [header, ...data] = rows.filter((row) => !row.every((cell) => /^:?-{3,}:?$/.test(cell)));
  if (
    header?.[0] !== '状态' ||
    header.at(-1) !== 'GS' ||
    header.slice(1, -1).sort().join('|') !== routes.sort().join('|')
  )
    failures.push('Invalid coverage route columns');
  const covered = new Set();
  for (const [label, ...values] of data) {
    if (values.length !== routes.length + 1 || values.some((value) => !/^([●○–])/.test(value)))
      failures.push('invalid cells ' + label);
    if (!values.some((value) => value.startsWith('●'))) failures.push('no rendering ' + label);
    for (const id of label.replaceAll('**', '').split(' ')[0].split('、')) {
      reference(id, 'state', 'coverage');
      if (covered.has(id)) failures.push('duplicate coverage ' + id);
      covered.add(id);
    }
  }
  for (const id of required) if (!covered.has(id)) failures.push('missing coverage ' + id);
  const matrix = documents.get(join('components', 'design-system', 'state-matrix.md'));
  if (!matrix?.trim()) failures.push('missing component matrix');
  for (const row of matrix?.split('\n') ?? []) {
    if (!/^\|\s*state\./.test(row)) continue;
    for (const id of cells(row)[0].split(' / ')) reference(id, 'state', 'component matrix');
  }
}

export function declaredRequirements(file) {
  const text = read(file);
  const ids = new Set();
  if (!text.includes('req.')) return ids;
  const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'describe'
    ) {
      const title = node.arguments[0];
      if (title && ts.isStringLiteralLike(title) && title.text.startsWith('req.')) {
        ids.add(title.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  return ids;
}

function checkSuites() {
  const declared = new Set();
  for (const file of globSync('tests/unit/**/*.test.ts')) {
    for (const id of declaredRequirements(file)) {
      reference(id, 'req', file);
      declared.add(id);
    }
  }
  for (const [id, file] of definitions) {
    if (id.startsWith('req.') && !declared.has(id))
      failures.push(file + ': missing suite for ' + id);
  }
}

function reportChanges(base) {
  if (!base || base.startsWith('-')) throw new Error('Expected --base <revision>');
  const commit = execFileSync('git', ['rev-parse', '--verify', base + '^{commit}'], {
    encoding: 'utf8',
  }).trim();
  const diff = execFileSync(
    'git',
    [
      'diff',
      '-U0',
      commit,
      '--',
      briefs,
      'components/design-system',
      'docs/design-system/components.md',
      'PRODUCT.md',
    ],
    { encoding: 'utf8' },
  );
  for (const [, id] of diff.matchAll(/^-### (req\.\S+)/gm)) {
    if (!definitions.has(id)) console.log('Review removed requirement: ' + id);
  }
}

function checkSpec() {
  const { entries } = JSON.parse(read(catalog));
  for (const { id } of readSources()) define(id, 'source-map.md');
  checkSurfaces(entries);
  const files = globSync([
    'docs/page-briefs/*.md',
    'components/design-system/**/*.md',
    'docs/design-system/components.md',
    'PRODUCT.md',
  ]);
  const documents = new Map([catalog, ...files].map((file) => [file, read(file)]));
  for (const [file, text] of documents) {
    if (file === join(briefs, 'state-catalog.md')) {
      for (const line of text.split('\n'))
        if (/^\|\s*state\./.test(line)) define(cells(line)[0], file);
    }
    if (file === join(briefs, 'global-interactions.md')) {
      for (const [, id] of text.matchAll(/^### (surface\.\S+) /gm)) define(id, file);
    }
    for (const block of text.split(/(?=^#{1,3} )/m)) {
      const id = /^### (req\.\S+)[ \t]*$/m.exec(block)?.[1];
      if (!id) continue;
      define(id, file);
      if (!block.split('\n').slice(1).join('').trim())
        failures.push(file + ': no acceptance text for ' + id);
    }
  }
  checkMatrix(entries, documents);
  for (const [file, text] of documents) {
    for (const [index, line] of text.split('\n').entries()) {
      const legacy =
        /^(?:\|\s*(?:\*\*)?|###\s+|- surfaces.json ID：)(R-0\d|EF-\d+|INT-01|GS-\d+|[ABCDMST]\d+[ab]?)\b/.exec(
          line,
        );
      if (legacy) failures.push(file + ': legacy ' + legacy[1]);
      for (const id of line.match(refs) ?? [])
        if (!definitions.has(id)) failures.push(file + ':' + (index + 1) + ': unknown ' + id);
    }
  }
  for (const file of globSync(['components/**/*.{ts,tsx}', 'lib/**/*.ts'])) {
    for (const [, id] of read(file).matchAll(/source-map\.md#([\w.-]+)/g))
      reference(id, 'source', file);
  }
  checkSuites();
  const base = process.argv.indexOf('--base');
  if (base !== -1) reportChanges(process.argv[base + 1]);
  if (failures.length) throw new Error(failures.join('\n'));
  console.log('spec OK: ' + definitions.size + ' definitions');
}

if (import.meta.main) {
  try {
    checkSpec();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
