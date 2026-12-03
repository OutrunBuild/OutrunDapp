import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'postcss';
import { describe, expect, it } from 'vitest';

// Contract under test: the text misregistration echo family (components/design-system/tokens.css
// --echo-*), composition ratified in the decision-log echo entries — every single echo casts
// to the top-left, the duo pair splits cyan top-left / magenta bottom-right: self-scaling
// min(0.08em, 2px) on --echo-duo, fixed 2px/1px on the hover tier --echo-duo-px. No other gate
// guards this: check:design scans .tsx
// only, the contrast gate reads colors not offsets, the freeze manifest does not hash
// tokens.css, and the e2e pixel tolerance swallows losing a whole ghost layer — the dropped
// negation on the duo's cyan offsets once painted both ghosts at the same spot and hid the
// magenta layer entirely, so the sign assertions below are the only regression guard.
// Parsed rather than regex-matched so a commented-out declaration or a reformatted value
// still evaluates against the real composition.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const css = readFileSync(path.join(ROOT, 'components/design-system/tokens.css'), 'utf8');
const pageCss = readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');

const decls = new Map<string, string>();
parse(css).walkDecls((decl) => {
  if (decl.prop.startsWith('--echo-')) decls.set(decl.prop, decl.value.replace(/\s+/g, ' ').trim());
});

// Split on separators that sit outside any parenthesis, so commas/spaces inside
// min()/calc() never break a layer or an offset token apart.
function splitOutsideParens(value: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (depth === 0 && separator.test(ch)) {
      if (current) parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

const layersOf = (value: string) => splitOutsideParens(value, /,/);
const partsOf = (layer: string) => splitOutsideParens(layer, /\s/);

const DUO_OFFSET = 'min(0.08em, 2px)';
const DUO_OFFSET_NEGATED = 'calc(-1 * min(0.08em, 2px))';

describe('echo token composition (tokens.css --echo-*)', () => {
  it('keeps --echo-duo a two-channel split: cyan negated top-left, magenta bottom-right', () => {
    const value = decls.get('--echo-duo');
    expect(value, '--echo-duo declaration missing from tokens.css').toBeDefined();
    const layers = layersOf(value!);
    expect(layers, 'duo must be exactly two shadow layers').toHaveLength(2);

    const cyan = partsOf(layers[0]);
    const magenta = partsOf(layers[1]);
    // The sign pair is the load-bearing assertion: with both offsets positive the cyan
    // ghost lands exactly on the magenta one and the three-color look collapses.
    expect(cyan).toEqual([DUO_OFFSET_NEGATED, DUO_OFFSET_NEGATED, '0', 'var(--or-cyan)']);
    expect(magenta).toEqual([DUO_OFFSET, DUO_OFFSET, '0', 'var(--accent-echo)']);
  });

  it('keeps --echo-duo-px a fixed-pixel split: x at 2px, y at 1px', () => {
    const value = decls.get('--echo-duo-px');
    expect(value, '--echo-duo-px declaration missing from tokens.css').toBeDefined();
    const layers = layersOf(value!);
    expect(layers, 'duo-px must be exactly two shadow layers').toHaveLength(2);

    const cyan = partsOf(layers[0]);
    const magenta = partsOf(layers[1]);
    // Same sign pair as the self-scaling duo; the hover widening is carried by x alone, so a
    // symmetric value here would silently narrow the split the row hover was ruled to show.
    expect(cyan).toEqual(['-2px', '-1px', '0', 'var(--or-cyan)']);
    expect(magenta).toEqual(['2px', '1px', '0', 'var(--accent-echo)']);
  });

  // token-contract.md: the composition is pinned once in tokens.css and consumed as
  // text-shadow: var(--echo-*). A literal shadow at a consumption site is the violation guarded
  // here — it does not follow a later retune of the family.
  it('lets globals.css write text-shadow only as var(--echo-*) or none', () => {
    const handwritten: string[] = [];
    parse(pageCss).walkDecls('text-shadow', (decl) => {
      const value = decl.value.replace(/\s+/g, ' ').trim();
      if (value === 'none' || /^var\(--echo-/.test(value)) return;
      handwritten.push(`${value} (globals.css:${decl.source?.start?.line})`);
    });
    expect(
      handwritten,
      'handwritten echo shadow — add a tier to tokens.css --echo-* first',
    ).toEqual([]);
  });

  it('casts every single echo to the top-left (negative x and y, zero blur)', () => {
    for (const token of [
      '--echo-cyan',
      '--echo-yellow',
      '--echo-magenta',
      '--echo-magenta-px',
      '--echo-success',
    ]) {
      const value = decls.get(token);
      expect(value, `${token} declaration missing from tokens.css`).toBeDefined();
      const parts = partsOf(value!);
      expect(parts[0], `${token} x offset must stay top-left`).toMatch(/^-(1px|0\.06em)$/);
      expect(parts[1], `${token} y offset must stay top-left`).toMatch(/^-(1px|0\.06em)$/);
      expect(parts[2], `${token} must stay a hard registration fault (zero blur)`).toBe('0');
    }
  });

  it('maps each single echo to its identity color', () => {
    expect(decls.get('--echo-cyan')).toContain('var(--or-cyan)');
    expect(decls.get('--echo-yellow')).toContain('var(--accent-primary)');
    expect(decls.get('--echo-magenta')).toContain('var(--accent-echo)');
    expect(decls.get('--echo-magenta-px')).toContain('var(--accent-echo)');
    expect(decls.get('--echo-success')).toContain('var(--color-success)');
  });

  it('keeps the magenta display tier at 0.06em and every chip tier at hard 1px', () => {
    expect(partsOf(decls.get('--echo-magenta')!)[0]).toBe('-0.06em');
    for (const token of ['--echo-cyan', '--echo-yellow', '--echo-magenta-px', '--echo-success']) {
      expect(partsOf(decls.get(token)!)[0]).toBe('-1px');
    }
  });
});
