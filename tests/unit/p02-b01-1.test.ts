// Two-axis logical shorthands (margin-block/margin-inline/padding-block/padding-inline) accept only
// 1 or 2 values. A 3-value declaration with var() is valid at parse time but invalid at
// computed-value time, so the browser resets the property instead of applying either the base or
// the intended mobile spacing.
import { describe, expect, it } from 'vitest';

import { productCssSources } from '../support/css';

function topLevelComponents(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (/\s/.test(ch) && depth === 0) {
      if (current) parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

describe('product stylesheet logical two-axis shorthand grammar', () => {
  it('every margin-block/margin-inline/padding-block/padding-inline declaration has 1 or 2 values', () => {
    const declarations = /(^|[;{\s])((?:margin|padding)-(?:block|inline))\s*:\s*([^;{}]+);/g;
    const invalid: string[] = [];
    for (const { file, content } of productCssSources()) {
      // Keep newlines of comments so reported line numbers match the real file.
      const css = content.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
      let match: RegExpExecArray | null;
      while ((match = declarations.exec(css)) !== null) {
        const [, , property, value] = match;
        const components = topLevelComponents(value.trim().replace(/\s*!important$/i, ''));
        if (components.length > 2) {
          const line = css.slice(0, match.index + match[1].length).split('\n').length;
          invalid.push(
            `${file}:${line} ${property}: ${value.trim()} (${components.length} values)`,
          );
        }
      }
    }
    expect(
      invalid,
      'two-axis shorthand accepts at most 2 values; 3+ values are invalid at computed-value time:\n' +
        invalid.join('\n'),
    ).toEqual([]);
  });
});
