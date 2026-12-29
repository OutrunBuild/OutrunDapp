// Same-machine SWR disk seed store. A cold process — fresh boot, restart, or a second local server
// (dev + production preview coexisting) — would otherwise pay the full graph/RPC round trip on its
// first request. Settled values are persisted here (last-write-wins, atomic rename) so a cold
// process seeds its cache from disk, serves the last ok value instantly, and refreshes in
// background — same stale-while-revalidate contract as the in-memory layer, across restarts and
// coexisting same-machine processes (measured: restart first hit 3.2s -> 0.34s). No production
// cross-process seed sharing is implied: serving is a single `next start`, and multi-instance
// hosts (e.g. Vercel) give each instance its own tmpdir. Best-effort by design: any fs failure
// degrades to a normal cold fetch.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = join(tmpdir(), 'outrun-dapp-swr');

/** Optional bounds for one seed write. The store is TTL-agnostic: callers pass the stale
 *  window for their namespace (graph 2×60s, config 2×30s). `keep` prunes keys the caller no
 *  longer admits (allowlist/schema changes); `maxEntries` is the namespace safety cap. */
export type SeedWriteBounds = {
  maxAgeMs?: number;
  maxEntries?: number;
  keep?: (key: string) => boolean;
};

type Entry = { at: number | null; raw: string };

type Store = {
  entries: Map<string, Entry>;
  /** Last known file mtimeMs (0 when missing) to detect external mutation/replacement. */
  mtimeMs: number;
  exists: boolean;
};

const stores = new Map<string, Store>();

function toJsonSafe(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? ({ $bigint: String(value) } as unknown) : value;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const orig = value[i];
      let next = orig;
      if (orig !== null && typeof orig === 'object') {
        next = toJsonSafe(orig);
        if (next !== orig) changed = true;
      } else if (typeof orig === 'bigint') {
        next = { $bigint: String(orig) };
        changed = true;
      }
      out[i] = next;
    }
    return changed ? out : value;
  }
  const obj = value as Record<string, unknown>;
  let copy: Record<string, unknown> | null = null;
  for (const k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    const orig = obj[k];
    let next = orig;
    if (orig !== null && typeof orig === 'object') next = toJsonSafe(orig);
    else if (typeof orig === 'bigint') next = { $bigint: String(orig) };
    if (next !== orig) {
      if (copy === null) copy = { ...obj };
      copy[k] = next;
    }
  }
  return copy ?? value;
}

function revive(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const v = node[i];
      if (v !== null && typeof v === 'object') node[i] = revive(v);
    }
    return node;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.$bigint === 'string') {
    let single = true;
    for (const k in obj) {
      if (k !== '$bigint') {
        single = false;
        break;
      }
    }
    if (single) return BigInt(obj.$bigint);
  }
  for (const k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    const v = obj[k];
    if (v !== null && typeof v === 'object') obj[k] = revive(v);
  }
  return obj;
}

const AT_RE = /^\{\s*"at"\s*:\s*(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/;

/** Scan a top-level JSON object into per-key raw value fragments without allocating parsed
 *  copies of every value. Throws on malformed input so callers treat corrupt files as empty. */
function scanTopLevelObject(raw: string): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  const len = raw.length;
  let i = 0;
  const skipWs = (): void => {
    while (i < len) {
      const c = raw.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  };
  const scanString = (): string => {
    if (raw.charCodeAt(i) !== 34) throw new Error('expected quote');
    const start = i++;
    while (i < len) {
      const c = raw.charCodeAt(i);
      if (c === 92) {
        i += 2;
      } else if (c === 34) {
        i++;
        return raw.slice(start, i);
      } else {
        i++;
      }
    }
    throw new Error('unterminated string');
  };
  skipWs();
  if (i >= len || raw.charCodeAt(i) !== 123) throw new Error('expected object');
  i++;
  skipWs();
  if (i < len && raw.charCodeAt(i) === 125) {
    i++;
    skipWs();
    if (i !== len) throw new Error('trailing data');
    return entries;
  }
  while (i < len) {
    skipWs();
    const keyLiteral = scanString();
    const key = JSON.parse(keyLiteral) as string;
    skipWs();
    if (i >= len || raw.charCodeAt(i) !== 58) throw new Error('expected colon');
    i++;
    skipWs();
    const valStart = i;
    const first = raw.charCodeAt(i);
    if (first === 34) {
      scanString();
    } else if (first === 123 || first === 91) {
      let depth = 0;
      while (i < len) {
        const c = raw.charCodeAt(i);
        if (c === 34) {
          scanString();
          continue;
        }
        if (c === 123 || c === 91) depth++;
        else if (c === 125 || c === 93) {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
      if (depth !== 0) throw new Error('unterminated container');
    } else {
      while (i < len) {
        const c = raw.charCodeAt(i);
        if (c === 44 || c === 125 || c === 32 || c === 9 || c === 10 || c === 13) break;
        i++;
      }
      if (i === valStart) throw new Error('empty value');
    }
    const valRaw = raw.slice(valStart, i);
    const atMatch = AT_RE.exec(valRaw);
    const at = atMatch ? Number(atMatch[1]) : null;
    entries.set(key, { at: at != null && Number.isFinite(at) ? at : null, raw: valRaw });
    skipWs();
    if (i >= len) throw new Error('unexpected eof');
    const sep = raw.charCodeAt(i);
    if (sep === 44) {
      i++;
      continue;
    }
    if (sep === 125) {
      i++;
      break;
    }
    throw new Error('unexpected separator');
  }
  skipWs();
  if (i !== len) throw new Error('trailing data');
  return entries;
}

function loadStore(file: string): Store {
  let statMtime = 0;
  let exists = false;
  try {
    statMtime = statSync(file).mtimeMs;
    exists = true;
  } catch {
    exists = false;
  }
  const cached = stores.get(file);
  if (cached !== undefined) {
    if (cached.exists === exists && cached.mtimeMs === statMtime) return cached;
    // File appeared, vanished, or changed externally: reload once.
  }
  const store: Store = { entries: new Map(), mtimeMs: statMtime, exists };
  if (exists) {
    try {
      const raw = readFileSync(file, 'utf8');
      store.entries = scanTopLevelObject(raw);
    } catch {
      store.entries = new Map();
    }
  }
  stores.set(file, store);
  return store;
}

function flushStore(file: string, store: Store): void {
  const parts: string[] = [];
  for (const [k, entry] of store.entries) {
    parts.push(`${JSON.stringify(k)}:${entry.raw}`);
  }
  const payload = `{${parts.join(',')}}`;
  mkdirSync(DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, payload);
  renameSync(tmp, file);
  try {
    const st = statSync(file);
    store.mtimeMs = st.mtimeMs;
    store.exists = true;
  } catch {
    store.mtimeMs = Date.now();
    store.exists = true;
  }
}

export function readSeed<T>(
  namespace: string,
  key: string,
  maxAgeMs?: number,
  now: () => number = Date.now,
): { at: number; value: T } | null {
  try {
    const file = join(DIR, `${namespace}.json`);
    const store = loadStore(file);
    const entry = store.entries.get(key);
    if (!entry) return null;
    if (entry.at == null) return null;
    if (maxAgeMs != null && now() - entry.at > maxAgeMs) return null;
    const parsed = entry.raw.includes('$bigint')
      ? (revive(JSON.parse(entry.raw)) as { value: T })
      : (JSON.parse(entry.raw) as { value: T });
    return { at: entry.at, value: parsed.value };
  } catch {
    return null;
  }
}

export function writeSeed(
  namespace: string,
  key: string,
  at: number,
  value: unknown,
  bounds: SeedWriteBounds = {},
): void {
  try {
    const file = join(DIR, `${namespace}.json`);
    const store = loadStore(file);
    if (bounds.keep) {
      for (const existing of [...store.entries.keys()]) {
        if (!bounds.keep(existing)) store.entries.delete(existing);
      }
    }
    if (bounds.maxAgeMs != null) {
      const cutoff = at - bounds.maxAgeMs;
      for (const [existing, entry] of store.entries) {
        if (entry.at != null && entry.at < cutoff) store.entries.delete(existing);
      }
    }
    const safeValue = toJsonSafe(value);
    const raw = JSON.stringify({ at, value: safeValue });
    // Reinsert so insertion order reflects recency alongside at-order pruning.
    store.entries.delete(key);
    store.entries.set(key, { at: Number.isFinite(at) ? at : null, raw });
    if (bounds.maxEntries != null) {
      const overflow = store.entries.size - bounds.maxEntries;
      if (overflow > 0) {
        const oldest = [...store.entries.entries()]
          .map(([name, entry]) => ({ name, at: entry.at ?? -Infinity }))
          .sort((a, b) => a.at - b.at);
        for (let i = 0; i < overflow; i++) {
          store.entries.delete(oldest[i].name);
        }
      }
    }
    flushStore(file, store);
  } catch {
    // persistence is best-effort: a failed seed write never affects serving
  }
}

/** Drop one seed so a later cold start (restart or fresh process) cannot resurrect a value the
 *  in-memory layer just invalidated (post-write refresh); concurrently running processes are not
 *  synchronized. Same best-effort contract as writeSeed. */
export function deleteSeed(namespace: string, key: string): void {
  try {
    const file = join(DIR, `${namespace}.json`);
    const store = loadStore(file);
    if (!store.entries.delete(key)) return;
    flushStore(file, store);
  } catch {
    // a missing/corrupt file is already "no seed"
  }
}

/** Drop every seed in the namespace matching the predicate, by enumerating the namespace's full
 *  on-disk keyspace. Seeds survive restarts, so the file holds keys a fresh process never
 *  materialized in memory — invalidation that only deleted keys present in the local Map would
 *  leave those behind, and the next cold start would resurrect the pre-write value. Callers pass
 *  the same predicate the in-memory pass used, so both layers drop exactly the same keys. Same
 *  best-effort contract as writeSeed. */
export function deleteSeedsMatching(namespace: string, matches: (key: string) => boolean): void {
  try {
    const file = join(DIR, `${namespace}.json`);
    const store = loadStore(file);
    let dropped = false;
    for (const key of [...store.entries.keys()]) {
      if (!matches(key)) continue;
      store.entries.delete(key);
      dropped = true;
    }
    if (!dropped) return;
    flushStore(file, store);
  } catch {
    // a missing/corrupt file is already "no seed"
  }
}
