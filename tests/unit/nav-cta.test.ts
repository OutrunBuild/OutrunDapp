// @vitest-environment jsdom
// A navigation CTA across a client navigation. The app has no loading boundary, so the router
// keeps the old page on screen until the new route's RSC payload arrives; the CTA used to sit
// there unchanged for that whole stretch and read as a missed click. It now takes the busy skin
// for exactly that stretch, driven by the framework's own link status.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getCopy } from '../../components/global/copy';
import { NavCta } from '../../components/global/nav-cta';

// Link derives its status from the router's optimistic state, which nothing in a unit test can
// arm. The hook is swapped for a mutable value; a re-render stands in for the status change.
const linkStatus = vi.hoisted(() => ({ pending: false }));
vi.mock('next/link', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/link')>();
  return { ...actual, useLinkStatus: () => linkStatus };
});

// jsdom has no navigation: the listener records what the CTA decided, then closes the anchor
// itself so the unimplemented navigation never runs. It sits on document, above React's root
// listener, so it sees the decision the component already made.
const activations: boolean[] = [];
document.addEventListener('click', (event) => {
  activations.push(event.defaultPrevented);
  event.preventDefault();
});

afterEach(() => {
  cleanup();
  linkStatus.pending = false;
  activations.length = 0;
});

const props = { locale: 'en' as const, href: '/memeverse/explore', label: 'Explore Communities' };

function renderWhilePending(overrides: { locale?: 'en' | 'zh' } = {}) {
  const view = render(createElement(NavCta, { ...props, ...overrides }));
  const link = screen.getByRole('link', { name: 'Explore Communities' });
  linkStatus.pending = true;
  view.rerender(createElement(NavCta, { ...props, ...overrides }));
  return { view, link };
}

describe('NavCta across a client navigation', () => {
  it('is the plain link at rest: no busy attributes, no spinner, no status line', () => {
    render(createElement(NavCta, props));
    const link = screen.getByRole('link', { name: 'Explore Communities' });
    expect(link.getAttribute('href')).toBe('/memeverse/explore');
    expect(link.getAttribute('aria-busy')).toBeNull();
    expect(link.getAttribute('aria-disabled')).toBeNull();
    expect(link.querySelector('.swap-panel__pending-spinner')).toBeNull();
    expect(link.querySelector('[role="status"]')).toBeNull();
  });

  it('takes the busy skin while the navigation is pending', () => {
    const { link } = renderWhilePending();
    expect(link.getAttribute('aria-busy')).toBe('true');
    expect(link.getAttribute('aria-disabled')).toBe('true');
    expect(link.querySelector('[role="status"]')!.textContent).toBe(getCopy('en').common.loading);
    expect(link.querySelector('.swap-panel__pending-spinner')).toBeTruthy();
  });

  it('keeps the action in its name, so assistive tech says where it is going', () => {
    const { link } = renderWhilePending();
    // The visible face says "loading"; the action rides along, visually hidden.
    expect(link.querySelector('.sr-only')!.textContent).toBe('Explore Communities');
    expect(link.querySelector('.sr-only')!.className).toContain('sr-only');
  });

  it('takes no activation while busy, yet stays a live link rather than a dead one', () => {
    const { link } = renderWhilePending();
    fireEvent.click(link);
    expect(activations.at(-1)).toBe(true);
    // Not the native disabled attribute: the skin stays lit so the link reads as working.
    expect(link.hasAttribute('disabled')).toBe(false);
  });

  it('is the plain link again once the navigation is no longer pending', () => {
    const { view, link } = renderWhilePending();
    linkStatus.pending = false;
    view.rerender(createElement(NavCta, props));
    expect(link.getAttribute('aria-busy')).toBeNull();
    expect(link.getAttribute('aria-disabled')).toBeNull();
    expect(link.textContent).toBe('Explore Communities');
    fireEvent.click(link);
    expect(activations.at(-1)).toBe(false);
  });

  it('says so in the page language', () => {
    const { link } = renderWhilePending({ locale: 'zh' });
    expect(link.querySelector('[role="status"]')!.textContent).toBe(getCopy('zh').common.loading);
  });
});
