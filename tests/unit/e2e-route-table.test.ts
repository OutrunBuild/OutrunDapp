// The smoke and axe suites only visit what the route tables list, so a page missing from them
// is never covered. zh is derived from the en table: the [locale] segment has no per-route
// locale gate, so every page that serves en serves zh too.
import { describe, expect, it } from 'vitest';

import { PAGES, ZH_PAGES } from '../../e2e/pages';

const zhPath = (path: string): string => (path === '/' ? '/zh' : `/zh${path}`);

describe('e2e route table', () => {
  it('lists a zh variant of every en page, and nothing else', () => {
    expect([...ZH_PAGES].map((page) => page.path).sort()).toEqual(
      PAGES.map((page) => zhPath(page.path)).sort(),
    );
    expect([...ZH_PAGES].map((page) => page.name).sort()).toEqual(
      PAGES.map((page) => `zh-${page.name}`).sort(),
    );
  });
});
