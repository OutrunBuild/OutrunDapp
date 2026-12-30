// Two-axis logical shorthands (margin-block/margin-inline/padding-block/padding-inline) accept only
// 1 or 2 values. A 3-value declaration with var() is valid at parse time but invalid at
// computed-value time, so the browser resets the property instead of applying either the base or
// the intended mobile spacing.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const GLOBALS_CSS = resolve(process.cwd(), 'app/globals.css');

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

describe('app/globals.css logical two-axis shorthand grammar', () => {
  it('every margin-block/margin-inline/padding-block/padding-inline declaration has 1 or 2 values', () => {
    const raw = readFileSync(GLOBALS_CSS, 'utf8');
    // Keep newlines of comments so reported line numbers match the real file.
    const css = raw.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
    const declarations = /(^|[;{\s])((?:margin|padding)-(?:block|inline))\s*:\s*([^;{}]+);/g;
    const invalid: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = declarations.exec(css)) !== null) {
      const [, , property, value] = match;
      const components = topLevelComponents(value.trim().replace(/\s*!important$/i, ''));
      if (components.length > 2) {
        const line = css.slice(0, match.index + match[1].length).split('\n').length;
        invalid.push(
          `app/globals.css:${line} ${property}: ${value.trim()} (${components.length} values)`,
        );
      }
    }
    expect(
      invalid,
      'two-axis shorthand accepts at most 2 values; 3+ values are invalid at computed-value time:\n' +
        invalid.join('\n'),
    ).toEqual([]);
  });
});
