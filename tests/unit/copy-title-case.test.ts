// en dictionary: every string under a key ending in `Title` is Title Case — content words
// capitalized, articles / coordinating conjunctions / prepositions of up to four letters
// lowercase unless they open or close the string (copy-and-i18n.md §2). The rule is checked
// against the dictionary itself so "aligned" stays a measured fact.
import { describe, expect, it } from 'vitest';

import { getCopy } from '../../components/global/copy';

const LOWERCASE_INNER_WORDS = new Set([
  // articles
  'a',
  'an',
  'the',
  // coordinating conjunctions
  'and',
  'but',
  'for',
  'nor',
  'or',
  'so',
  'yet',
  // prepositions of up to four letters
  'as',
  'at',
  'by',
  'down',
  'from',
  'in',
  'into',
  'near',
  'of',
  'off',
  'on',
  'onto',
  'out',
  'over',
  'past',
  'per',
  'than',
  'till',
  'to',
  'up',
  'upon',
  'via',
  'with',
]);

/** Words that break the rule. Tokens outside letters/apostrophe/hyphen (placeholders, numerals)
 *  and tokens carrying any capital are brand or asset spellings and pass as written; hyphenated
 *  words are judged per segment. */
function titleCaseViolations(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const violations: string[] = [];
  words.forEach((token, index) => {
    const word = token.replace(/^[“"([']+|[.,!?;:”')\]"]+$/g, '');
    if (!/^[\p{L}’'-]+$/u.test(word)) return;
    const edge = index === 0 || index === words.length - 1;
    for (const segment of word.split('-')) {
      if (LOWERCASE_INNER_WORDS.has(segment.toLowerCase())) {
        // function words sit lowercase inside the string and capitalize only at its edges
        if (edge ? !/^[A-Z]/.test(segment) : segment !== segment.toLowerCase()) {
          violations.push(segment);
        }
      } else if (/^[\p{Ll}’']+$/u.test(segment)) {
        violations.push(segment);
      }
    }
  });
  return violations;
}

function titleEntries(node: unknown, path: string[] = []): { key: string; text: string }[] {
  if (typeof node === 'string') {
    // scope = heading strings: keys named `title` or ending in `Title`; `titleLead`/`titleAccent`
    // (the sentence-case hero headline) and subtitles fall outside
    return /^(title)$|Title$/.test(path[path.length - 1] ?? '')
      ? [{ key: path.join('.'), text: node }]
      : [];
  }
  if (Array.isArray(node))
    return node.flatMap((child, i) => titleEntries(child, [...path, String(i)]));
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) => titleEntries(value, [...path, key]));
  }
  return [];
}

describe('en title case', () => {
  it('flags capitalized function words, lowercase content words and lowercase edges', () => {
    expect(titleCaseViolations('Available from Locked')).toEqual([]);
    expect(titleCaseViolations('Not Live on This Network')).toEqual([]);
    expect(titleCaseViolations('Cross-Chain Bridge')).toEqual([]);
    expect(titleCaseViolations('{symbol} Yield Vault')).toEqual([]);
    expect(titleCaseViolations('Available From Locked')).toEqual(['From']);
    expect(titleCaseViolations('No Verse at this Stage')).toEqual(['this']);
    expect(titleCaseViolations('not Live on This Network')).toEqual(['not']);
    expect(titleCaseViolations('Cross-chain Bridge')).toEqual(['chain']);
    expect(titleCaseViolations('Liquidity Peer-to-Pool Engine')).toEqual([]);
    expect(titleCaseViolations('Sign in to Continue')).toEqual([]);
    expect(titleCaseViolations('Peer-to-Pool Engine')).toEqual(['to']);
    expect(titleCaseViolations('Peer-To-Pool Engine')).toEqual([]);
    expect(titleCaseViolations('from Locked')).toEqual(['from']);
    expect(titleCaseViolations('"vault" Ledger')).toEqual(['vault']);
    expect(titleCaseViolations('[vault] Ledger')).toEqual(['vault']);
    expect(titleCaseViolations('“Vault” Ledger')).toEqual([]);
    expect(titleCaseViolations('The protocol’s Vault')).toEqual(['protocol’s']);
  });

  it('keeps every *Title string in the en dictionary Title Case', () => {
    const entries = titleEntries(getCopy('en'));
    expect(entries.length).toBeGreaterThan(0);
    const violations = entries.flatMap(({ key, text }) =>
      titleCaseViolations(text).map((word) => `${key}: "${text}" (${word})`),
    );
    expect(violations).toEqual([]);
  });
});
