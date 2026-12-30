import { describe, expect, it } from 'vitest';

import { cssDeclarations, findDeclaration } from '../support/css';

// Contract under test: the chamfer-clipped form controls carry every visible state on the
// border channel. Their clip-path crops rings and outlines, so the primitives' own
// aria-invalid utilities (a layered, non-important border-color) have to be restated by the
// skin — the base !important border outranks them whenever it is not. Hover and focus had
// their branch while invalid did not, so an invalid field rendered exactly like a valid one
// and only the error text said otherwise. No other gate looks at this: check:design scans
// .tsx only, the contrast gate reads tokens.css, the class-usage gate only checks that a
// class has a consumer, and axe does not look at border color. The three state selectors
// share one shape (attribute + pseudo-class + :not(pseudo-class)), which is what makes them
// equally specific — source order is the precedence table, hover < invalid < focus (cyan
// while focused, red when blurred, same as .create-logo__box). Parsed rather than
// regex-matched over the raw text, so a commented-out rule is not counted.

const borderColorDecls = cssDeclarations('border-color');

const borderColorOf = (selector: string) => findDeclaration(borderColorDecls, selector);

describe('border-channel state table of the clipped form controls (app/globals.css)', () => {
  for (const slot of ['input', 'textarea', 'select-trigger']) {
    it(`restates aria-invalid on the ${slot} skin, between hover and focus`, () => {
      const base = `[data-slot='${slot}']`;
      const hover = borderColorOf(`${base}:hover:not(:disabled)`);
      const invalid = borderColorOf(`${base}[aria-invalid='true']:not(:disabled)`);
      const focus = borderColorOf(`${base}:focus-visible:not(:disabled)`);

      expect(
        invalid,
        `invalid branch missing from the ${slot} skin — the base !important border outranks aria-invalid:border-destructive and the clip-path crops the ring`,
      ).toBeDefined();
      expect(invalid!.value).toBe('var(--color-danger)');
      // Only an !important branch outranks the base !important border it has to override.
      expect(invalid!.important).toBe(true);

      expect(hover, `hover branch missing from the ${slot} skin`).toBeDefined();
      expect(focus, `focus branch missing from the ${slot} skin`).toBeDefined();
      // The pre-existing branches carry the same stake: a normal declaration loses to the base
      // !important border however specific it is, and the clipped ring and outline leave no
      // other focus or hover cue.
      expect(hover!.important).toBe(true);
      expect(focus!.important).toBe(true);
      // Equal specificity, so the later rule wins: invalid outranks hover and yields to focus.
      expect(hover!.line).toBeLessThan(invalid!.line);
      expect(invalid!.line).toBeLessThan(focus!.line);
    });
  }

  it('projects the settings frame invalid state onto .swap-settings__unit', () => {
    // .swap-settings__custom strips the inner input's border and ring, so the frame is the
    // only surface left to color; :not(:focus-within) keeps the focus styling while typing.
    const invalid = borderColorOf(
      ".swap-settings__unit:has([aria-invalid='true']):not(:focus-within)",
    );
    expect(invalid, 'invalid branch missing from the settings frame').toBeDefined();
    expect(invalid!.value).toBe('var(--color-danger)');
  });
});
