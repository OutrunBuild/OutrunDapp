// Tab-key registry lock for the verse detail page. VERSE_TAB_KEYS (components/global/routes.ts) is the
// single source of the ?tab= deep-link whitelist; the VerseTabKey union, the tab bar's item values and
// every doc line that enumerates the whole key set by hand are copies of it. Nothing compared those
// copies with the constant, so a fifth tab added to the code left the docs saying "four tabs" for over
// a month — this is that comparison. An anchor must hit exactly one line: a rewritten line (zero hits)
// or a second line carrying the same anchors (ambiguous) fails on purpose — update the anchor here,
// never silence the check. A count word ("五标签", "五常驻签") is checked wherever a locked line carries
// one; a line naming only some tabs (`?tab=liquidity`) is not a key-set copy and stays out of the lock.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { VERSE_TAB_KEYS } from '../../components/global/routes';

const KEYS = [...VERSE_TAB_KEYS];
const CN_DIGITS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

type Copy = { count: number | null; keys: string[] };

const read = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

/** The one line carrying every anchor. Zero hits is a broken lock and several hits an ambiguous one:
 * both throw, naming the lines hit, instead of silently locking whichever line comes first. */
function anchoredLine(text: string, file: string, ...anchors: string[]): string {
  const lines = text.split('\n');
  const hit = lines.flatMap((candidate, index) =>
    anchors.every((a) => candidate.includes(a)) ? [index] : [],
  );
  if (hit.length !== 1) {
    const at = hit.length ? ` (lines ${hit.map((index) => index + 1).join(', ')})` : '';
    throw new Error(
      `${file}: anchor (${anchors.join(' + ')}) must hit exactly one line, got ${hit.length}${at}`,
    );
  }
  return lines[hit[0]];
}

/** The `N标签` / `N常驻签` count word of a line as a number; null when the line carries none. */
function countWord(line: string): number | null {
  const digit = /([一二三四五六七八九十]+)(?:标签|常驻签)/.exec(line)?.[1];
  return digit ? (CN_DIGITS[digit] ?? null) : null;
}

/** A `<N>标签 …` copy of the key set — `?tab=a|b` span, `白名单 \`a|b\`` span or `a/b` slash form —
 * with its count word when the line carries one (markdown may escape pipes as `\|`). */
function tabCopy(line: string): Copy {
  const slashed = /标签\s+([a-z/]+)/.exec(line)?.[1];
  const piped = /白名单 `([a-z|\\]+)`/.exec(line)?.[1] ?? /\?tab=([a-z|\\]+)/.exec(line)?.[1];
  const keys = slashed?.split('/') ?? piped?.replace(/\\/g, '').split('|');
  if (!keys) throw new Error(`tab key copy not found: ${line.slice(0, 80)}`);
  return { count: countWord(line), keys };
}

/** The `key=description` prose form ("liquidity=…、pol=…"): every `word=` on the line, in order. */
const proseKeys = (line: string) => [...line.matchAll(/([a-z]+)=/g)].map((match) => match[1]);

function expectMatchesKeys(copy: Copy, where: string): void {
  expect(copy.keys, where).toEqual(KEYS);
  if (copy.count !== null) expect(copy.count, where).toBe(KEYS.length);
}

describe('verse detail tab keys — every hand copy equals VERSE_TAB_KEYS', () => {
  it('components/verse/verse-tabs.tsx: the VerseTabKey union and the tab bar item values', () => {
    const src = read('components/verse/verse-tabs.tsx');
    const union = /export type VerseTabKey = ([^;\n]+)/.exec(src)?.[1];
    if (!union) throw new Error('VerseTabKey union not found');
    expect([...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1])).toEqual(KEYS);
    expect([...src.matchAll(/<ToggleGroupItem value="([a-z]+)"/g)].map((m) => m[1])).toEqual(KEYS);
  });

  it('docs/architecture.md §2 route table (detail page row)', () => {
    const file = 'docs/architecture.md';
    expectMatchesKeys(
      tabCopy(anchoredLine(read(file), file, '`/memeverse/[verseId]`', '?tab=')),
      file,
    );
  });

  it('docs/page-briefs/README.md and PRODUCT.md (route lists)', () => {
    for (const file of ['docs/page-briefs/README.md', 'PRODUCT.md']) {
      expectMatchesKeys(
        tabCopy(anchoredLine(read(file), file, '`/memeverse/[verseId]`', 'liquidity/')),
        file,
      );
    }
  });

  it('docs/page-briefs/verse-overview.md: tab container line', () => {
    const file = 'docs/page-briefs/verse-overview.md';
    expectMatchesKeys(
      tabCopy(anchoredLine(read(file), file, '`VerseTabs`', '白名单 `liquidity')),
      file,
    );
  });

  it('docs/page-briefs/verse-overview.md: URL state line', () => {
    const file = 'docs/page-briefs/verse-overview.md';
    expectMatchesKeys(tabCopy(anchoredLine(read(file), file, '查询参数', '?tab=')), file);
  });

  it('docs/page-briefs/verse-overview.md: stage-3 line (key=description prose form)', () => {
    const file = 'docs/page-briefs/verse-overview.md';
    const line = anchoredLine(read(file), file, '标签（liquidity=');
    expect(proseKeys(line), file).toEqual(KEYS);
    expect(countWord(line), file).toBe(KEYS.length);
  });

  it('docs/page-briefs/surfaces.json surface.verse responsibility', () => {
    const file = 'docs/page-briefs/surfaces.json';
    const { entries } = JSON.parse(read(file)) as {
      entries: { id: string; responsibility: string }[];
    };
    const entry = entries.find((candidate) => candidate.id === 'surface.verse');
    if (!entry) throw new Error('surface.verse not found in surfaces.json');
    expect(tabCopy(entry.responsibility).keys, file).toEqual(KEYS);
    expect(countWord(entry.responsibility), file).toBe(KEYS.length);
  });

  it('reads the pre-fix wording as the drift it was (four keys against a five-key constant)', () => {
    const stale =
      '| `/memeverse/[verseId]` | Verse 详情单页 | …+四标签 `?tab=liquidity\\|pol\\|vault\\|dao`（LP） |';
    const copy = tabCopy(stale);
    expect(copy).toEqual({ count: 4, keys: ['liquidity', 'pol', 'vault', 'dao'] });
    expect(copy.keys).not.toEqual(KEYS);
    const staleProse = '进入四标签（liquidity=公开交易、pol=拆分、vault=收益库质押、dao=治理）';
    expect(proseKeys(staleProse)).not.toEqual(KEYS);
    expect(countWord(staleProse)).not.toBe(KEYS.length);
  });

  it('rejects an anchor that hits zero or several lines instead of locking the first one', () => {
    const twice = ['x a b', 'a b', 'c'].join('\n');
    expect(() => anchoredLine(twice, 'f.md', 'a', 'b')).toThrow(
      'f.md: anchor (a + b) must hit exactly one line, got 2 (lines 1, 2)',
    );
    expect(() => anchoredLine('nothing here', 'f.md', 'a', 'b')).toThrow(
      'must hit exactly one line, got 0',
    );
    expect(anchoredLine('first\na b\nlast', 'f.md', 'a', 'b')).toBe('a b');
  });
});
