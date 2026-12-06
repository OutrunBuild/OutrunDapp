// zh copy and the page briefs use the glossary's registered terms (docs/page-briefs/glossary.md:
// "不得新造同义词"). A retired wording listed here fails wherever it reappears.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { getCopy } from '../../components/global/copy';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// retired wording → glossary term
const RETIRED_TERMS: Record<string, string> = {
  收益金库: '收益库',
};

function retiredTermsIn(text: string): string[] {
  return Object.keys(RETIRED_TERMS).filter((retired) => text.includes(retired));
}

function zhStrings(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(zhStrings);
  if (node && typeof node === 'object') return Object.values(node).flatMap(zhStrings);
  return [];
}

describe('glossary terms', () => {
  it('detects a retired wording', () => {
    expect(retiredTermsIn('存入收益金库')).toEqual(['收益金库']);
    expect(retiredTermsIn('存入收益库')).toEqual([]);
  });

  it('keeps retired wordings out of the zh dictionary', () => {
    const hits = zhStrings(getCopy('zh')).flatMap((text) =>
      retiredTermsIn(text).map((retired) => `${retired} → ${RETIRED_TERMS[retired]}`),
    );
    expect(hits).toEqual([]);
  });

  it('keeps retired wordings out of the page briefs', () => {
    const dir = path.join(ROOT, 'docs/page-briefs');
    const hits = readdirSync(dir)
      .filter((name) => name.endsWith('.md'))
      .flatMap((name) =>
        retiredTermsIn(readFileSync(path.join(dir, name), 'utf8')).map(
          (retired) => `${name}: ${retired} → ${RETIRED_TERMS[retired]}`,
        ),
      );
    expect(hits).toEqual([]);
  });
});
