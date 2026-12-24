import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const briefs = 'docs/page-briefs';
export const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

export function cells(row) {
  return row
    .trim()
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
}

export function readSpec(target) {
  if (!/^(?:[\w-]+\/)*[\w-]+\.(?:md|css)(?:#\d+)?$/.test(target))
    throw new Error('Invalid spec path: ' + target);
  const [path, section] = target.split('#');
  const file = path.includes('/') || path === 'DESIGN.md' ? path : join(briefs, path);
  const text = read(file);
  if (!section) return text;
  const part = text.split(/(?=^##\s)/m).find((block) => block.startsWith('## ' + section + '. '));
  if (!part) throw new Error('Missing section ' + target);
  return part;
}

export function readSources() {
  const rows = read(briefs + '/source-map.md')
    .split('\n')
    .filter((line) => line.trim().startsWith('|'))
    .map(cells);
  const sources = [];
  for (const repo of ['Memeverse', 'OutStake', 'OutrunBook']) {
    const pins = rows.filter(([name]) => name.split(/[（(]/)[0].trim() === repo);
    const baseline = pins[0]?.[1]?.match(/\b[a-f0-9]{40}\b/)?.[0];
    if (pins.length !== 1 || !baseline)
      throw new Error('Missing or duplicate baseline for ' + repo);
    if (repo === 'OutrunBook') {
      for (const row of read(briefs + '/outrunbook-hashes.txt')
        .trimEnd()
        .split('\n')) {
        const match = /^([a-f0-9]{64})  ([\w/-]+\.md)$/.exec(row);
        if (!match) throw new Error('Invalid book hash: ' + row);
        const [, hash, path] = match;
        const id = 'source.outrunbook.' + path.slice(0, -3).replaceAll('/', '-').toLowerCase();
        sources.push({ id, repo, path, baseline, hash });
      }
      continue;
    }
    const prefix = 'source.' + repo.toLowerCase() + '.';
    for (const [id, location, usage] of rows) {
      if (!id.startsWith(prefix)) continue;
      const path = location.match(/^`?([\w./-]+)`?(?=\s|（|$)/)?.[1];
      const revision = location.match(/@\s*`?([a-f0-9]{40})`?$/)?.[1];
      if (
        !path ||
        path.includes('..') ||
        path.startsWith('/') ||
        (location.includes('@') && !revision)
      )
        throw new Error('Invalid source path or revision: ' + id);
      const surfaces = usage.match(/\bsurface\.[a-z0-9-]+/g) ?? [];
      sources.push({ id, repo, path, baseline: revision ?? baseline, surfaces });
    }
    if (!sources.some((source) => source.repo === repo)) throw new Error('No sources for ' + repo);
  }
  return sources;
}

function sourceUsage(entries) {
  const usage = new Map();
  for (const entry of entries) {
    const documents = new Set([entry.spec, ...Object.values(entry.tabBriefs ?? {})]);
    const references = new Set(entry.sources);
    for (const target of documents) {
      const text = readSpec(target);
      for (const id of text.match(/\bsource\.[a-z-]+\.[a-z0-9-]+/g) ?? []) references.add(id);
    }
    for (const id of references) {
      if (!usage.has(id)) usage.set(id, []);
      usage.get(id).push(entry.id);
    }
  }
  return usage;
}

function checkDrift() {
  const upstream = process.argv.includes('--upstream');
  const { entries } = JSON.parse(readFileSync(briefs + '/surfaces.json', 'utf8'));
  const sources = readSources();
  const usage = upstream ? sourceUsage(entries) : new Map();
  const trees = new Map();
  const pathsChanged = new Set();
  let changed = 0;
  for (const { id, repo, path, baseline, hash, surfaces = [] } of sources) {
    const cwd = resolve('..', repo);
    const git = (...args) =>
      execFileSync('git', args, {
        cwd,
        stdio: 'pipe',
        env: {
          ...process.env,
          GIT_DIR: undefined,
          GIT_INDEX_FILE: undefined,
          GIT_WORK_TREE: undefined,
        },
      });
    function tree(revision) {
      const key = repo + ':' + revision;
      if (!trees.has(key)) {
        const paths = new Map();
        const listing = git(
          'ls-tree',
          '-r',
          '-z',
          revision,
          '--',
          ...sources.filter((source) => source.repo === repo).map((source) => source.path),
        ).toString();
        for (const line of listing.split('\0')) {
          const [meta, name] = line.split('\t');
          if (name) paths.set(name, meta.split(' ')[2]);
        }
        trees.set(key, paths);
      }
      return trees.get(key);
    }
    try {
      const pinned = tree(baseline).get(path);
      if (!pinned) throw new Error('file missing at baseline');
      if (
        hash &&
        createHash('sha256')
          .update(git('cat-file', 'blob', pinned))
          .digest('hex') !== hash
      ) {
        throw new Error('SHA-256 mismatch');
      }
      if (!upstream) continue;
      const current = tree('HEAD').get(path);
      if (current === pinned) continue;
      changed++;
      pathsChanged.add(repo + '/' + path);
      const affected = new Set([...surfaces, ...(usage.get(id) ?? [])]);
      const impact = [...affected].join(', ') || 'review source-map and briefs';
      console.log((current ? 'CHANGED ' : 'MISSING ') + id + ' (' + path + ') → ' + impact);
    } catch (error) {
      throw new Error(
        'Unverified ' + id + ' at ' + repo + '@' + baseline + ':' + path + ' — ' + error.message,
      );
    }
  }
  console.log(
    'Verified ' +
      sources.length +
      ' pinned sources' +
      (upstream
        ? ', ' + changed + ' records changed across ' + pathsChanged.size + ' paths at local HEAD'
        : ''),
  );
}

if (import.meta.main) {
  try {
    checkDrift();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
