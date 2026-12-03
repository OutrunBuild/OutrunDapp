// The axe baseline is rebuilt by a rare manual command against a live server, so its merge
// rules are pinned here: keys are `<project>/<page>`, and nothing survives a rebuild once its
// project or page is gone.
import { describe, expect, it } from 'vitest';

import { mergeBaseline, staleBaselineKeys } from '../../e2e/a11y-baseline';
import type { Entry } from '../../e2e/a11y-baseline';

const projects = new Set(['desktop-1280', 'tablet-860', 'mobile-390']);
const pages = new Set(['home', 'faucet']);

describe('e2e a11y baseline merge', () => {
  it('drops the keys of a project that no longer exists', () => {
    const baseline = {
      'desktop-1440/home': [],
      'desktop-1440/faucet': [],
      'tablet-860/home': [],
    };
    const merged = mergeBaseline(baseline, { 'desktop-1280/home': [] }, projects, pages);
    expect(Object.keys(merged)).toEqual(['tablet-860/home', 'desktop-1280/home']);
  });

  it('keeps sibling projects untouched when one project merges its own scan', () => {
    const baseline = { 'desktop-1280/home': [], 'tablet-860/home': [] };
    expect(mergeBaseline(baseline, { 'mobile-390/home': [] }, projects, pages)).toEqual({
      'desktop-1280/home': [],
      'tablet-860/home': [],
      'mobile-390/home': [],
    });
  });

  it('drops keys whose page left the route table and the pre-project flat keys', () => {
    const baseline = { 'desktop-1280/gone': [], home: [], 'desktop-1280/home': [] };
    expect(mergeBaseline(baseline, {}, projects, pages)).toEqual({ 'desktop-1280/home': [] });
  });

  it('lets the merged project overwrite its stored entries with the fresh scan', () => {
    const stock: Entry[] = [{ id: 'button-name', impact: 'critical', help: 'h', nodes: 1 }];
    expect(
      mergeBaseline({ 'tablet-860/faucet': stock }, { 'tablet-860/faucet': [] }, projects, pages),
    ).toEqual({ 'tablet-860/faucet': [] });
  });
});

describe('e2e a11y baseline stale keys', () => {
  it('names keys whose project or page is gone, in both dimensions', () => {
    const baseline = {
      'desktop-1280/home': [],
      'desktop-1440/home': [],
      'desktop-1280/gone': [],
      home: [],
    };
    expect(staleBaselineKeys(baseline, projects, pages)).toEqual([
      'desktop-1440/home',
      'desktop-1280/gone',
      'home',
    ]);
  });

  it('reports nothing for a baseline that matches the project and route tables', () => {
    expect(staleBaselineKeys({ 'mobile-390/faucet': [] }, projects, pages)).toEqual([]);
  });
});
