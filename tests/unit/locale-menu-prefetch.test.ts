// @vitest-environment jsdom
// Locale menu prefetches the other-language route only on trigger intent (pointer/focus/touch)
// instead of on every page mount / filter change, and dedupes repeats per target href.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
  prefetch: vi.fn(),
  pathname: '/memeverse/explore',
  search: 'stage=genesis',
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ prefetch: nav.prefetch, push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import { LocaleMenu } from '../../components/global/locale-menu';

beforeEach(() => {
  nav.prefetch.mockClear();
  nav.pathname = '/memeverse/explore';
  nav.search = 'stage=genesis';
});

afterEach(cleanup);

describe('LocaleMenu prefetch', () => {
  it('does not prefetch on mount; prefetches the other locale once on intent', () => {
    const view = render(createElement(LocaleMenu, { locale: 'en' }));
    expect(nav.prefetch).not.toHaveBeenCalled();

    const trigger = view.container.querySelector('.locale-menu__trigger')!;
    fireEvent.pointerEnter(trigger);
    expect(nav.prefetch).toHaveBeenCalledTimes(1);
    expect(nav.prefetch).toHaveBeenCalledWith('/zh/memeverse/explore?stage=genesis');

    fireEvent.focus(trigger);
    fireEvent.pointerEnter(trigger);
    expect(nav.prefetch).toHaveBeenCalledTimes(1);
  });

  it('skips the home counterpart prefetch', () => {
    nav.pathname = '/';
    nav.search = '';
    const view = render(createElement(LocaleMenu, { locale: 'en' }));
    fireEvent.pointerEnter(view.container.querySelector('.locale-menu__trigger')!);
    expect(nav.prefetch).not.toHaveBeenCalled();
  });
});
