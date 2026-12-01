// Same-machine SWR disk seed store: the graph repository's happy path already exercises a seed
// round trip, but the store's own failure contract (corrupt file, missing directory, last write
// wins, atomic rename) is only ever mocked elsewhere. These cases drive the real fs implementation.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { deleteSeed, readSeed, writeSeed } from '../../../lib/data/persisted-swr';

const DIR = join(tmpdir(), 'outrun-dapp-swr');
let seq = 0;
let namespace = '';

const freshNamespace = () => {
  namespace = `unit-${process.pid}-${seq++}`;
  return namespace;
};

afterEach(() => {
  if (namespace) rmSync(join(DIR, `${namespace}.json`), { force: true });
});

describe('persisted-swr (same-machine disk seed store)', () => {
  it('returns null for a missing file / directory', () => {
    expect(readSeed(freshNamespace(), 'verse')).toBeNull();
  });

  it('round-trips bigint values losslessly and keeps the last write', () => {
    const ns = freshNamespace();
    writeSeed(ns, 'verse', 1, { amount: 123456789012345678901234567890n });
    writeSeed(ns, 'verse', 2, { amount: 42n });
    expect(readSeed(ns, 'verse')).toEqual({ at: 2, value: { amount: 42n } });
  });

  it('treats a corrupt file as no seed and starts fresh on the next write', () => {
    const ns = freshNamespace();
    mkdirSync(DIR, { recursive: true });
    writeFileSync(join(DIR, `${ns}.json`), '{not json');
    expect(readSeed(ns, 'verse')).toBeNull();
    writeSeed(ns, 'verse', 3, { ok: true });
    expect(readSeed(ns, 'verse')).toEqual({ at: 3, value: { ok: true } });
  });

  it('drops one key and keeps its siblings', () => {
    const ns = freshNamespace();
    writeSeed(ns, 'a', 1, 'A');
    writeSeed(ns, 'b', 2, 'B');
    deleteSeed(ns, 'a');
    expect(readSeed(ns, 'a')).toBeNull();
    expect(readSeed(ns, 'b')).toEqual({ at: 2, value: 'B' });
  });

  it('never leaves a half-written file behind (tmp + rename)', () => {
    const ns = freshNamespace();
    writeSeed(ns, 'verse', 0, { v: 0 });
    for (let i = 1; i <= 20; i++) writeSeed(ns, 'verse', i, { v: i });
    const parsed = JSON.parse(readFileSync(join(DIR, `${ns}.json`), 'utf8')) as {
      verse: { at: number; value: { v: number } };
    };
    expect(parsed.verse).toEqual({ at: 20, value: { v: 20 } });
  });

  it('drops a seed older than the caller max age instead of returning it', () => {
    const ns = freshNamespace();
    const now = 1_000_000;
    writeSeed(ns, 'old', now - 10_000, 'old');
    expect(readSeed(ns, 'old', 5_000, () => now)).toBeNull();
    expect(readSeed(ns, 'old', 20_000, () => now)).toEqual({ at: now - 10_000, value: 'old' });
  });

  it('prunes keys rejected by the keep predicate in the same write', () => {
    const ns = freshNamespace();
    writeSeed(ns, 'drop', 1, 'D');
    writeSeed(ns, 'new', 100, 'N', { keep: (key) => key !== 'drop' });
    expect(readSeed(ns, 'drop')).toBeNull();
    expect(readSeed(ns, 'new')).toEqual({ at: 100, value: 'N' });
  });

  it('prunes entries older than the write max age in the same write', () => {
    const ns = freshNamespace();
    writeSeed(ns, 'old', 1, 'O');
    writeSeed(ns, 'new', 100, 'N', { maxAgeMs: 50 });
    expect(readSeed(ns, 'old')).toBeNull();
    expect(readSeed(ns, 'new')).toEqual({ at: 100, value: 'N' });
  });

  it('evicts the oldest entries when the namespace cap is exceeded', () => {
    const ns = freshNamespace();
    // Insertion order (a, b, c) deliberately differs from at order (b, c, a): an eviction
    // that follows Map insertion order would drop `a`, not `b`.
    writeSeed(ns, 'a', 300, 'A');
    writeSeed(ns, 'b', 100, 'B');
    writeSeed(ns, 'c', 200, 'C', { maxEntries: 2 });
    expect(readSeed(ns, 'a')).toEqual({ at: 300, value: 'A' });
    expect(readSeed(ns, 'b')).toBeNull();
    expect(readSeed(ns, 'c')).toEqual({ at: 200, value: 'C' });
  });
});
