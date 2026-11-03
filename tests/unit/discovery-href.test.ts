// Href regression pins: href semantics pinned at the pure-function layer —
// tab-switch legality preserves order, Clear only resets filters and keeps
// position. Chain is mandatory (no 'all'): always written, never cleared.
// The list axis is a cursor for ranked lists and still ?page= for keyword search
// (spec §7: query present -> page axis, query empty -> cursor axis; never both).
// Reverting either discovery-browser href site must go red here.
import { describe, expect, it } from 'vitest';

import {
  clearFiltersHref,
  discoveryHref,
  nextCursorHref,
  nextPageHref,
  stageTabHref,
  SEARCH_MAX_PAGES,
  type DiscoveryQueryState,
} from '../../components/discovery/discovery-href';

const at = (overrides: Partial<DiscoveryQueryState> = {}): DiscoveryQueryState => ({
  stage: 'unlocked',
  sort: 'marketcap',
  order: 'asc',
  chain: '1',
  mode: 'all',
  query: '',
  page: 1,
  cursor: 'CURSOR-1',
  ...overrides,
});

describe('stageTabHref', () => {
  it('locked<->unlocked shared sort survives the tab switch (order/chain/q inherited)', () => {
    expect(
      stageTabHref('/memeverse/explore', at({ stage: 'locked', sort: 'treasury' }), 'unlocked'),
    ).toBe('/memeverse/explore?stage=unlocked&sort=treasury&chain=1&order=asc');
  });

  it('sort illegal across genesis falls back to createtime', () => {
    expect(
      stageTabHref('/memeverse/explore', at({ stage: 'unlocked', sort: 'marketcap' }), 'genesis'),
    ).toBe('/memeverse/explore?stage=genesis&sort=createtime&chain=1&order=asc');
  });

  it('clicking the current tab keeps sort unchanged (legal value preserved)', () => {
    expect(stageTabHref('/zh/memeverse/explore', at(), 'unlocked')).toBe(
      '/zh/memeverse/explore?stage=unlocked&sort=marketcap&chain=1&order=asc',
    );
  });

  it('a stage switch drops the cursor (new rank list, first page)', () => {
    expect(stageTabHref('/memeverse/explore', at({ stage: 'locked' }), 'unlocked')).not.toContain(
      'cursor=',
    );
  });
});

describe('clearFiltersHref', () => {
  it('clears only mode/q, keeps stage/sort/order/chain', () => {
    expect(clearFiltersHref('/memeverse/explore', at({ query: 'doge' }))).toBe(
      '/memeverse/explore?stage=unlocked&sort=marketcap&chain=1&order=asc',
    );
  });

  it('defaults stay out of the URL: order omitted when desc, chain always written', () => {
    expect(clearFiltersHref('/memeverse/explore', at({ order: 'desc', query: 'doge' }))).toBe(
      '/memeverse/explore?stage=unlocked&sort=marketcap&chain=1',
    );
  });

  it('clearing filters drops the cursor', () => {
    expect(clearFiltersHref('/memeverse/explore', at({ mode: 'fast' }))).not.toContain('cursor=');
  });
});

describe('discoveryHref', () => {
  it('mode written to the URL only for the genesis stage', () => {
    expect(discoveryHref('/memeverse/explore', at({ query: 'doge' }), {})).toBe(
      '/memeverse/explore?stage=unlocked&sort=marketcap&chain=1&order=asc&query=doge',
    );
    expect(
      discoveryHref(
        '/memeverse/explore',
        at({ stage: 'genesis', mode: 'fast', query: 'doge' }),
        {},
      ),
    ).toBe(
      '/memeverse/explore?stage=genesis&sort=marketcap&chain=1&order=asc&mode=fast&query=doge',
    );
  });

  it('ranked lists carry the cursor axis, never page', () => {
    expect(discoveryHref('/memeverse/explore', at(), {})).toBe(
      '/memeverse/explore?stage=unlocked&sort=marketcap&chain=1&order=asc&cursor=CURSOR-1',
    );
  });
});

describe('cursor axis continuity', () => {
  it('nextCursorHref advances only the cursor (filter axes untouched)', () => {
    expect(nextCursorHref('/memeverse/explore', at(), 'CURSOR-2')).toBe(
      '/memeverse/explore?stage=unlocked&sort=marketcap&chain=1&order=asc&cursor=CURSOR-2',
    );
  });

  it('a cursor round-trips verbatim (same cursor -> same page request)', () => {
    const href = nextCursorHref('/memeverse/explore', at(), 'abc+def/123=');
    const parsed = new URL(href, 'https://example.test');
    expect(parsed.searchParams.get('cursor')).toBe('abc+def/123=');
    expect(href).not.toContain('page=');
  });

  it('sort, order, stage and chain changes drop the cursor', () => {
    expect(discoveryHref('/memeverse/explore', at(), { sort: 'size' })).not.toContain('cursor=');
    expect(discoveryHref('/memeverse/explore', at(), { order: 'desc' })).not.toContain('cursor=');
    expect(discoveryHref('/memeverse/explore', at(), { stage: 'genesis' })).not.toContain(
      'cursor=',
    );
    expect(discoveryHref('/memeverse/explore', at(), { chain: '84532' })).not.toContain('cursor=');
    expect(discoveryHref('/memeverse/explore', at(), { mode: 'fast' })).not.toContain('cursor=');
  });
});

describe('search page axis', () => {
  it('query non-empty writes ?page= and never cursor', () => {
    const href = discoveryHref('/memeverse/explore', at({ query: 'doge' }), { page: 3 });
    expect(href).toContain('page=3');
    expect(href).not.toContain('cursor=');
  });

  it('page 1 stays out of the URL; later pages are written', () => {
    const search = at({ query: 'doge', cursor: null });
    expect(discoveryHref('/memeverse/explore', search, {})).not.toContain('page=');
    expect(discoveryHref('/memeverse/explore', search, { page: 3 })).toContain('page=3');
  });

  it('search pages reset on filter changes and advance one page at a time', () => {
    const search = at({ query: 'doge', cursor: null, page: 4 });
    expect(stageTabHref('/memeverse/explore', search, 'locked')).not.toContain('page=');
    expect(clearFiltersHref('/memeverse/explore', search)).not.toContain('page=');
    expect(
      nextPageHref('/memeverse/explore', at({ query: 'doge', cursor: null, page: 2 })),
    ).toContain('page=3');
  });

  it('caps keyword search at the spec page limit', () => {
    expect(SEARCH_MAX_PAGES).toBe(20);
  });
});
