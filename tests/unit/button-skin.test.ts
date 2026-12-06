import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AtRule, parse, type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

// Contract under test: the button skin is one pure-CSS path, the same in every engine. The fill
// and the border are two pseudo-elements sharing one chamfered outline, so the element keeps its
// own box for the global focus outline; the border is one physical pixel wide through --dpr, which
// CSS reads on its own. Nothing may bring a script-driven skin back: a Paint Worklet paints only
// where and when it is registered (not before hydration, not in :link subtrees in Chromium, not in
// engines without CSS.paintWorklet), and registering the skin variables stops the pseudo-elements
// from inheriting them.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const css = readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');
const sheet = parse(css);

/** declarations of every rule whose selector list carries this exact selector, later ones winning */
function declarations(selector: string): Record<string, string> {
  const found: Record<string, string> = {};
  sheet.walkRules((rule: Rule) => {
    if (!rule.selectors?.includes(selector)) return;
    rule.walkDecls((decl) => {
      found[decl.prop] = decl.value.trim();
    });
  });
  return found;
}

/** whether the winning declaration of a property under this exact selector is !important */
function isImportant(selector: string, prop: string): boolean {
  let important = false;
  sheet.walkRules((rule: Rule) => {
    if (!rule.selectors?.includes(selector)) return;
    rule.walkDecls(prop, (decl) => {
      important = decl.important === true;
    });
  });
  return important;
}

describe('button skin (app/globals.css)', () => {
  it('is pure CSS: no worklet, the skin variables stay unregistered', () => {
    expect(declarations("[data-slot='button']").background).toBe('none');
    expect(css).not.toContain('chamfer-border');
    expect(existsSync(path.join(ROOT, 'public/paint/chamfer-border.js'))).toBe(false);
    expect(existsSync(path.join(ROOT, 'components/design-system/paint-skin.tsx'))).toBe(false);
    const registered: string[] = [];
    sheet.walkAtRules(/^property$/i, (rule) => {
      if (rule.params.trim().startsWith('--cb-')) registered.push(rule.params.trim());
    });
    expect(registered).toEqual([]);
  });

  it('paints fill and border on two pseudo-elements that share one outline', () => {
    const element = declarations("[data-slot='button']");
    expect(element.position).toBe('relative');
    expect(element.isolation).toBe('isolate');
    // The focus outline is painted by the element itself, so no button may clip its own box: the
    // family pins that with !important and every shape lives on the two layers.
    expect(element['clip-path']).toBe('none');
    expect(isImportant("[data-slot='button']", 'clip-path')).toBe(true);
    const before = declarations("[data-slot='button']::before");
    const after = declarations("[data-slot='button']::after");
    for (const layer of [before, after]) {
      expect(layer.content).toBe("''");
      expect(layer.inset).toBe('0');
      expect(layer['z-index']).toBe('-1');
      expect(layer['clip-path']).toMatch(/^polygon\(/);
    }
    expect(before['clip-path']).toBe(after['clip-path']);
    expect(before['background-color']).toBe('var(--cb-bg)');
    expect(after['box-sizing']).toBe('border-box');
    expect(after.border).toBe('calc(1px / var(--dpr)) solid var(--cb-border)');
  });

  it('reads the pixel ratio from CSS in rising steps', () => {
    const ratios: { step: boolean; value: number }[] = [];
    sheet.walkRules((rule: Rule) => {
      if (rule.selector !== ':root') return;
      const parent = rule.parent;
      const step =
        parent instanceof AtRule && /\(resolution\s*>=\s*[\d.]+dppx\)/.test(parent.params);
      rule.walkDecls('--dpr', (decl) => {
        ratios.push({ step, value: Number(decl.value) });
      });
    });
    const base = ratios.filter((entry) => !entry.step).map((entry) => entry.value);
    const steps = ratios.filter((entry) => entry.step).map((entry) => entry.value);
    expect(base).toEqual([1]);
    expect(steps.length).toBeGreaterThan(5);
    expect(steps).toEqual([...steps].sort((left, right) => left - right));
    expect(new Set(steps).size).toBe(steps.length);
  });

  it('gives the single-corner back-to-top control the same two layers', () => {
    const control = declarations('.discovery-browser .back-to-top');
    expect(control['clip-path']).toBeUndefined();
    expect(control.border).toBeUndefined();
    expect(control.background).toBeUndefined();
    expect(control['--cb-bg']).toBe('var(--color-surface-inset)');
    expect(control['--cb-border']).toBe(
      'color-mix(in srgb, var(--stage-color) 38%, var(--color-border-strong))',
    );
    const fill = declarations('.discovery-browser .back-to-top::before');
    const border = declarations('.discovery-browser .back-to-top::after');
    const singleCorner =
      'polygon(0 0, calc(100% - var(--chamfer)) 0, 100% var(--chamfer), 100% 100%, 0 100%)';
    expect(fill.content).toBeUndefined();
    expect(fill['clip-path']).toBe(singleCorner);
    expect(border['clip-path']).toBe(singleCorner);
  });
});
