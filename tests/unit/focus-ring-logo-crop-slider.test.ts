import { describe, expect, it } from 'vitest';

import { cssDeclarations } from '../support/css';

// Contract under test: the focus ring is one site-wide rule — tokens.css `:focus-visible`, cyan 2px
// at 2px offset. The logo-crop zoom slider declares no outline geometry of its own, so that rule is
// what renders on keyboard focus. A component-specific outline here replaces the site-wide ring
// instead of sitting beside it, which is the drift this pins: a per-component ring needs a
// registered exception in the design-system contract first, not a rule in this file. Parsed rather
// than regex-matched over the raw text, so a commented-out rule is not counted.

const SLIDER = '.logo-crop__range';
const OUTLINE_GEOMETRY = /^(outline|outline-width|outline-style|outline-color|outline-offset)$/;

const outlineOverrides = (): string[] =>
  cssDeclarations(OUTLINE_GEOMETRY)
    .filter((decl) => decl.selector.includes(SLIDER))
    .map((decl) => `${decl.selector} { ${decl.prop}: ${decl.value} }`);

describe('logo-crop zoom slider falls back to the site-wide focus ring (app/globals.css)', () => {
  it('declares no outline geometry of its own', () => {
    expect(
      outlineOverrides(),
      `${SLIDER} replaces the site-wide focus ring — a component-specific ring needs a registered contract exception`,
    ).toEqual([]);
  });
});
