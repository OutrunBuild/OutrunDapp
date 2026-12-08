// The two comment strippers decide what every gate scans, and their behaviors differ exactly at a
// `//` that follows ; } ) and inside a block comment (text deleted vs blanked in place). These
// tests pin both behaviors and the seven-gate wiring, so swapping a variant, merging the two, or
// re-inlining a copy fails here instead of silently changing what a gate scans.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  stripCommentsBlankingBlocks,
  stripCommentsDeletingBlocks,
} from '../../../scripts/strip-comments.mjs';

const SCRIPTS = join(process.cwd(), 'scripts');

// gate script -> the one variant it may import
const WIRING: Record<string, string> = {
  'check-architecture-compliance.mjs': 'stripCommentsBlankingBlocks',
  'check-click-path-coverage.mjs': 'stripCommentsBlankingBlocks',
  'check-cjk-copy.mjs': 'stripCommentsDeletingBlocks',
  'check-copy-punctuation.mjs': 'stripCommentsDeletingBlocks',
  'check-design-bare-values.mjs': 'stripCommentsDeletingBlocks',
  'check-idref-targets.mjs': 'stripCommentsDeletingBlocks',
  'check-numeric-input-contract.mjs': 'stripCommentsBlankingBlocks',
};

const IMPORT_RE = /import \{ (\w+) \} from '\.\/strip-comments\.mjs';/;

describe('stripCommentsDeletingBlocks', () => {
  it('cuts a line comment at line start or after whitespace, never after ; } )', () => {
    expect(stripCommentsDeletingBlocks('// note')).toBe('');
    expect(stripCommentsDeletingBlocks('x // note')).toBe('x ');
    expect(stripCommentsDeletingBlocks('x;// note')).toBe('x;// note');
    expect(stripCommentsDeletingBlocks('x}// note')).toBe('x}// note');
    expect(stripCommentsDeletingBlocks('x)// note')).toBe('x)// note');
  });

  it('deletes block text and keeps only its newlines, so columns collapse', () => {
    expect(stripCommentsDeletingBlocks('a/* 中文 */b')).toBe('ab');
    expect(stripCommentsDeletingBlocks('a/* one\ntwo */b')).toBe('a\nb');
    expect(stripCommentsDeletingBlocks("url('https://example.com')")).toBe(
      "url('https://example.com')",
    );
  });
});

describe('stripCommentsBlankingBlocks', () => {
  it('cuts a line comment after whitespace or ; } )', () => {
    expect(stripCommentsBlankingBlocks('// note')).toBe('');
    expect(stripCommentsBlankingBlocks('x // note')).toBe('x ');
    expect(stripCommentsBlankingBlocks('x;// note')).toBe('x;');
    expect(stripCommentsBlankingBlocks('x}// note')).toBe('x}');
    expect(stripCommentsBlankingBlocks('x)// note')).toBe('x)');
  });

  it('blanks block text in place, so line length and columns survive', () => {
    const inline = 'a/* 中文 */b';
    expect(stripCommentsBlankingBlocks(inline)).toHaveLength(inline.length);
    expect(stripCommentsBlankingBlocks(inline)).toMatch(/^a +b$/);

    const spanning = 'a/* one\ntwo */b';
    const blanked: string[] = stripCommentsBlankingBlocks(spanning).split('\n');
    expect(blanked.map((line) => line.length)).toEqual(
      spanning.split('\n').map((line) => line.length),
    );
    expect(blanked[0]).toMatch(/^a +$/);
    expect(blanked[1]).toMatch(/^ +b$/);
    expect(stripCommentsBlankingBlocks("url('https://example.com')")).toBe(
      "url('https://example.com')",
    );
  });
});

describe('strip-comments contract', () => {
  it('keeps every line, so a hit keeps its source line number', () => {
    const source = 'one\n/* two\nthree */\nfour // five\nsix';
    for (const strip of [stripCommentsDeletingBlocks, stripCommentsBlankingBlocks]) {
      expect(strip(source).split('\n')).toHaveLength(source.split('\n').length);
    }
  });

  it('pins each gate to its variant and leaves no re-inlined stripper', () => {
    const files = readdirSync(SCRIPTS).filter((name) => name.endsWith('.mjs'));
    const wiring = Object.fromEntries(
      Object.keys(WIRING).map((file) => [
        file,
        IMPORT_RE.exec(readFileSync(join(SCRIPTS, file), 'utf8'))?.[1] ?? null,
      ]),
    );
    expect(wiring).toEqual(WIRING);

    const inlined = files.filter((name) =>
      readFileSync(join(SCRIPTS, name), 'utf8').includes('function stripComments('),
    );
    expect(inlined).toEqual([]);

    // the seven gates are the module's whole consumer surface: a new one updates this test first
    const importers = files
      .filter((name) =>
        readFileSync(join(SCRIPTS, name), 'utf8').includes("from './strip-comments.mjs'"),
      )
      .sort();
    expect(importers).toEqual(Object.keys(WIRING).sort());
  });
});
