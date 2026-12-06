import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, type Declaration, Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

// Contract under test: the focus ring is one site-wide rule — tokens.css `:focus-visible`, cyan 2px
// at 2px offset. The logo-crop zoom slider declares no outline geometry of its own, so that rule is
// what renders on keyboard focus. A component-specific outline here replaces the site-wide ring
// instead of sitting beside it, which is the drift this pins: a per-component ring needs a
// registered exception in the design-system contract first, not a rule in this file. Parsed rather
// than regex-matched over the raw text, so a commented-out rule is not counted.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const css = readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');

const SLIDER = '.logo-crop__range';
const OUTLINE_GEOMETRY = /^(outline|outline-width|outline-style|outline-color|outline-offset)$/;

const outlineOverrides = (): string[] => {
  const found: string[] = [];
  parse(css).walkDecls(OUTLINE_GEOMETRY, (decl: Declaration) => {
    if (!(decl.parent instanceof Rule)) return;
    for (const selector of decl.parent.selectors) {
      if (selector.includes(SLIDER)) found.push(`${selector} { ${decl.prop}: ${decl.value} }`);
    }
  });
  return found;
};

describe('logo-crop zoom slider falls back to the site-wide focus ring (app/globals.css)', () => {
  it('declares no outline geometry of its own', () => {
    expect(
      outlineOverrides(),
      `${SLIDER} replaces the site-wide focus ring — a component-specific ring needs a registered contract exception`,
    ).toEqual([]);
  });
});
