import { describe, expect, it } from 'vitest';

import { cssDeclarations, findDeclaration } from '../support/css';

// Contract under test: Field marks an invalid field with data-invalid (the registered pairing
// with the control's aria-invalid), and upstream its only visible effect is the label
// inheriting the root's destructive color. The field skin pins every field-label to the
// secondary color with an unlayered rule, which cuts that inheritance — the attribute then
// did nothing at all at its call sites. check:design-docs cannot see it and axe does not look
// at label color, so the restated rule is the only guard. Parsed rather than regex-matched so
// a commented-out rule is not counted.

const colorDecls = cssDeclarations(/^color$/);

const colorOf = (selector: string) => findDeclaration(colorDecls, selector);

describe('invalid field label (app/globals.css field skin)', () => {
  it('restates the label color Field loses to the secondary label skin', () => {
    const base = colorOf("[data-slot='field-label']");
    const invalid = colorOf("[data-slot='field'][data-invalid='true'] [data-slot='field-label']");

    expect(
      base,
      'base label rule missing — the skin still owns the default label color',
    ).toBeDefined();
    expect(
      invalid,
      'invalid branch missing from the field skin — data-invalid on Field has no visible effect without it',
    ).toBeDefined();
    expect(invalid!.value).toBe('var(--color-danger)');

    // Unlayered against unlayered, the descendant rule wins on specificity alone. An
    // !important on either side overrides that order and silently breaks the pairing.
    expect(invalid!.important).toBe(false);
    expect(base!.important).toBe(false);
  });
});
