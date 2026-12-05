import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Contract under test: the post-write server refresh has ONE owner — the tx center's central
// wiring, which waits for the subgraph index, drops the stale-while-revalidate caches, primes
// them, and only then calls router.refresh() once (components/global/use-tx-center.ts). For the
// participation panel that pins two things. (1) The participation spec declares its verse write
// scope: that declaration is what arms the central refresh — without it nothing converges the
// server tree after a confirmed participation. (2) The panel never refreshes the server tree
// itself — not on the receipt's close, not anywhere else: a component-level refresh lands BEFORE
// the central gate and re-renders the whole server tree off the warm pre-write caches, or
// repeats a render that already happened. The receipt's close stays on the immediate layer
// (balance re-read + form reset).
// Source-level on purpose: the panel has no mounted harness, and both properties are "this text
// does / does not contain a call" — a mounted test would only observe them through this source.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PANEL_FILE = path.join(ROOT, 'components/verse/participation-panel.tsx');
// Full-line comments dropped: the rules bind the code the panel runs, and its why-comments name
// the call they deliberately leave out.
const PANEL_CODE = readFileSync(PANEL_FILE, 'utf8').replace(/^\s*\/\/.*$/gm, '');

describe('participation post-write refresh ownership', () => {
  it('declares the verse write scope the tx center converges on', () => {
    expect(PANEL_CODE).toMatch(/writeScope:\s*\{\s*kind:\s*'verse'/);
  });

  it('never refreshes the server tree itself — no router.refresh() in the panel', () => {
    // Liveness probe: an empty read would satisfy the negative assertion below.
    expect(PANEL_CODE).toContain('setSuccessOpen(next)');
    expect(PANEL_CODE).not.toMatch(/router\.refresh\(/);
  });
});
