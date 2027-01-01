// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => createElement('a', props),
}));

import { PortfolioPageIntro } from '../../components/portfolio/portfolio-page-intro';
import { getCopy } from '../../components/global/copy';

afterEach(() => {
  cleanup();
});

describe('PortfolioPageIntro airdrop entry', () => {
  it('links to /airdrop in en and /zh/airdrop in zh without reading the Airdrop API', () => {
    const view = render(createElement(PortfolioPageIntro, { locale: 'en' }));
    const link = view.container.querySelector('[data-portfolio-airdrop-link]');
    expect(link?.getAttribute('href')).toBe('/airdrop');
    expect(link?.textContent).toBe(getCopy('en').portfolio.airdropCta);
    view.unmount();

    const zhView = render(createElement(PortfolioPageIntro, { locale: 'zh' }));
    const zhLink = zhView.container.querySelector('[data-portfolio-airdrop-link]');
    expect(zhLink?.getAttribute('href')).toBe('/zh/airdrop');
    expect(zhLink?.textContent).toBe(getCopy('zh').portfolio.airdropCta);
  });
});
