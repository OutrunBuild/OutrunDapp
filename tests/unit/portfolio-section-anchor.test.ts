// @vitest-environment jsdom
// Portfolio section anchors are in-page navigation: the scroll stays, the hash does not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearPortfolioHash,
  scrollToPortfolioSection,
} from '@/components/portfolio/section-anchor';

beforeEach(() => {
  window.history.replaceState(null, '', '/portfolio');
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('portfolio section anchors', () => {
  it('clears a portfolio section hash without touching other hashes', () => {
    window.history.replaceState(null, '', '/portfolio#pf-actions');
    clearPortfolioHash();
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/portfolio');

    window.history.replaceState(null, '', '/portfolio#somewhere-else');
    clearPortfolioHash();
    expect(window.location.hash).toBe('#somewhere-else');
  });

  it('scrolls to the section and clears the hash', () => {
    const target = document.createElement('section');
    target.id = 'pf-actions';
    document.body.appendChild(target);
    const scroll = vi.fn();
    target.scrollIntoView = scroll;
    window.history.replaceState(null, '', '/portfolio#pf-actions');

    expect(scrollToPortfolioSection('#pf-actions')).toBe(true);
    expect(scroll).toHaveBeenCalledWith({ block: 'start' });
    expect(document.activeElement).toBe(target);
    expect(target.getAttribute('tabindex')).toBe('-1');
    expect(window.location.hash).toBe('');
  });

  it('cleans the URL even when the target section is absent', () => {
    window.history.replaceState(null, '', '/portfolio#pf-actions');
    expect(scrollToPortfolioSection('#pf-actions')).toBe(false);
    expect(window.location.hash).toBe('');
  });
});
