import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, type Declaration, Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

// Contract under test: `field-sizing: content` sizes a textarea to its content and carries no
// ceiling of its own, so however much text is pasted (or however many line breaks, each a single
// byte the create form's byte limit still admits) the box keeps growing and stretches the page.
// The skin therefore has to cap the block axis at a density token, and that token has to stay
// above the create form's min-block-size: with min-block-size > max-block-size the used-size
// resolution lets the minimum win, so the cap would stop working without any error. Nothing else
// guards this — check:design scans .tsx only, the class-usage gate only proves a class has a
// consumer, and no test fills a textarea. Parsed rather than regex-matched over the raw text, so a
// commented-out rule cannot satisfy the contract.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const globalsCss = readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');
const tokensCss = readFileSync(path.join(ROOT, 'components/design-system/tokens.css'), 'utf8');

type CssDecl = { selectors: string[]; value: string };

function declsOf(css: string, prop: string): CssDecl[] {
  const out: CssDecl[] = [];
  parse(css).walkDecls(prop, (decl: Declaration) => {
    if (!(decl.parent instanceof Rule)) return;
    out.push({ selectors: [...decl.parent.selectors], value: decl.value.trim() });
  });
  return out;
}

const TOKENS = new Map<string, string>();
parse(tokensCss).walkDecls((decl: Declaration) => {
  if (decl.prop.startsWith('--')) TOKENS.set(decl.prop, decl.value.trim());
});

// Only the two length shapes the contract can be expressed in: a px literal, or a calc scaling a
// px token. Anything else has to fail loudly here rather than be approximated.
function pxOf(length: string): number {
  const literal = /^(\d+(?:\.\d+)?)px$/.exec(length);
  if (literal) return Number(literal[1]);
  const scaled = /^calc\(\s*var\((--[\w-]+)\)\s*\*\s*(\d+(?:\.\d+)?)\s*\)$/.exec(length);
  if (scaled) {
    const token = TOKENS.get(scaled[1]);
    if (token == null) throw new Error(`token ${scaled[1]} is not defined in tokens.css`);
    return pxOf(token) * Number(scaled[2]);
  }
  throw new Error(`unresolvable length: ${length}`);
}

describe('textarea block ceiling (app/globals.css skin over tokens.css density)', () => {
  // The shared skin block also serves input and select-trigger, which never grow on the block
  // axis, so the cap has to sit on a textarea-only rule and must not leak into that selector list
  const slotCaps = declsOf(globalsCss, 'max-block-size').filter((decl) =>
    decl.selectors.some((selector) => selector.includes('[data-slot=')),
  );

  it('caps the textarea skin alone, at the density token', () => {
    expect(
      slotCaps.map((decl) => decl.selectors.join(' | ')),
      'the textarea skin has no max-block-size — field-sizing: content then has no ceiling and a long paste stretches the page',
    ).toEqual(["[data-slot='textarea']"]);
    expect(slotCaps[0]?.value).toBe('var(--textarea-max-block)');
  });

  it('keeps the token above the create form minimum', () => {
    const token = TOKENS.get('--textarea-max-block');
    expect(token, '--textarea-max-block is missing from the token source').toBeDefined();

    const formMin = declsOf(globalsCss, 'min-block-size').find((decl) =>
      decl.selectors.includes(".create-form [data-slot='textarea']"),
    );
    expect(
      formMin,
      'the create form min-block-size override moved — re-anchor this contract',
    ).toBeDefined();

    // min > max silently discards the cap: the minimum wins the used-size resolution
    expect(pxOf(formMin!.value)).toBeLessThan(pxOf(token!));
  });
});
