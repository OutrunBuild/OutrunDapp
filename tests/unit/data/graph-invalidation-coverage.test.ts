// Coverage contract for post-write invalidation. The two match tables plus the out-of-scope
// list are the only thing standing between a write and a document serving its PRE-write value
// until its TTL — so every document this repository can cache must be classified, and every
// entry must actually match the document it names (`startsWith` is the real matching rule).
// Mechanical, not by review: the tables drifted twice (F-053, and an entry that never matched
// because it carried a `(` the document does not have).
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  LIST_DOC_PREFIXES,
  NOT_INVALIDATED,
  VERSE_DOC_VARIABLE_SHAPES,
} from '../../../lib/data/graph/graph-repository';

const SOURCE = readFileSync(
  new URL('../../../lib/data/graph/graph-repository.ts', import.meta.url),
  'utf8',
)
  // Prose mentions "query runner (…)" — comments are not documents.
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/[^\n]*/g, '');

/** Documents live in template literals; the tables are single-quoted strings, so this keeps
 *  an entry from matching itself. */
const DOCUMENT_SOURCE = [...SOURCE.matchAll(/`([^`]*)`/g)].map((match) => match[1]).join('\n');

/** `query Name(` when the document takes variables, `query Name {` when it takes none. */
const DOCUMENTS = [...DOCUMENT_SOURCE.matchAll(/query\s+([A-Za-z]\w*)\s*([({])/g)].map((match) => ({
  name: match[1]!,
  head: `query ${match[1]}${match[2]}`,
}));

const NAMES = new Set(DOCUMENTS.map((document) => document.name));

const documentOf = (prefix: string): string => prefix.replace(/^query\s+/, '').replace(/\($/, '');

const VERSE_DOCS = VERSE_DOC_VARIABLE_SHAPES.map(([prefix]) => documentOf(prefix));
const CHAIN_DOCS = LIST_DOC_PREFIXES.map(documentOf);

/** The real matching rule: the cache key's document must START WITH the table entry. */
const matchesADocument = (prefix: string): boolean =>
  DOCUMENTS.some((document) => document.head.startsWith(prefix));

describe('post-write invalidation coverage', () => {
  it('enumerates the documents (the checks below stand on this list)', () => {
    expect(NAMES.size).toBeGreaterThan(10);
    expect(NAMES.has('VerseDetail')).toBe(true);
    expect(NAMES.has('HomeMetrics')).toBe(true);
  });

  it('classifies every cached document: verse pass, chain pass, or a stated reason', () => {
    const classified = new Set([...VERSE_DOCS, ...CHAIN_DOCS, ...NOT_INVALIDATED.keys()]);
    const unclassified = [...NAMES].filter((name) => !classified.has(name)).sort();
    // Shipping a document without a classification means a write leaves it stale for its
    // whole TTL — add it to a table, or to NOT_INVALIDATED with the reason it cannot move.
    expect(unclassified).toEqual([]);
  });

  it('keeps no entry that cannot match its document (typos, stray `(`)', () => {
    const dangling = [...VERSE_DOC_VARIABLE_SHAPES.map(([prefix]) => prefix), ...LIST_DOC_PREFIXES]
      .filter((prefix) => !matchesADocument(prefix))
      .sort();
    expect(dangling).toEqual([]);
  });

  it('keeps no out-of-scope name for a document that is gone', () => {
    const dangling = [...NOT_INVALIDATED.keys()].filter((name) => !NAMES.has(name)).sort();
    expect(dangling).toEqual([]);
  });

  it('states a real reason for every out-of-scope document', () => {
    for (const [name, reason] of NOT_INVALIDATED) {
      expect(reason.length, name).toBeGreaterThan(20);
    }
  });

  it('registers the stage-change log on both passes (a stage write moves it)', () => {
    // The chain pass is what the deferred stage-only convergence runs; the verse pass covers
    // the gate-timeout tail. Missing either leaves the locked-at fallback serving the
    // pre-write log under an RPC failure.
    expect(VERSE_DOCS).toContain('VerseStageChangeAt');
    expect(CHAIN_DOCS).toContain('VerseStageChangeAt');
  });
});
