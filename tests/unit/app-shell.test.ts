import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { OutrunShell } from '../../components/global/app-shell';

const chainStub = vi.hoisted(() => ({ chains: [] as Array<{ chainId: number; env: string }> }));

// The three header widgets (chain selector / wallet / locale menu) depend on
// App Router and wallet context; none of them are subjects of the
// nav-ownership semantics under test, so stub them out to finish SSR render
// in a node environment.
vi.mock('@/components/global/chain-selector-dialog', () => ({
  ChainSelectorDialog: (props: { chains?: Array<{ chainId: number; env: string }> }) => {
    chainStub.chains = props.chains ?? [];
    return createElement('div', { 'data-testid': 'chain-stub' });
  },
}));
vi.mock('@/components/global/wallet-control', () => ({
  WalletControl: () => createElement('div', { 'data-testid': 'wallet-stub' }),
}));
vi.mock('@/components/global/locale-menu', () => ({
  LocaleMenu: () => createElement('div', { 'data-testid': 'locale-stub' }),
}));

// Connection state reaches the server through the account cookie (use-account-center writes it on
// connect and clears it on disconnect): drive it from the test instead of a request scope.
const { accountCookie } = vi.hoisted(() => ({ accountCookie: { value: '' as string } }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'outrun_account' && accountCookie.value ? { value: accountCookie.value } : undefined,
  }),
}));

// Regression guard for nav-ownership semantics: the e2e visual baselines are
// insensitive to aria/data attribute dimensions (attribute flips measured
// 0 pixel diff), so assert at the SSR HTML layer here.
async function renderShell(
  props: {
    current?: 'home' | 'discover' | 'create' | 'referral' | 'faucet' | 'airdrop' | 'portfolio';
    locale?: 'en' | 'zh';
    connected?: boolean;
  } = {},
) {
  accountCookie.value = props.connected ? '0x1111111111111111111111111111111111111111' : '';
  // OutrunShell is an async server component: resolve it first,
  // then SSR the returned element -- same output the server renders
  const element = await OutrunShell({
    locale: 'en',
    accountAddress: '0xabc',
    children: createElement('div', null, 'main content'),
    ...props,
  });
  return renderToString(element);
}

const count = (html: string, needle: string) => (html.match(new RegExp(needle, 'g')) ?? []).length;

describe('OutrunShell nav-ownership semantics', () => {
  it('omitted current = non-nav surface: product shell, zero aria-current, zero active states', async () => {
    const html = await renderShell();
    expect(html).toContain('product-sidebar');
    expect(html).toContain('mobile-navigation');
    expect(html).not.toContain('marketing-header');
    expect(count(html, 'aria-current="page"')).toBe(0);
    expect(count(html, 'data-active="true"')).toBe(0);
  });

  it('current="discover": exactly one active state each in desktop sidebar + mobile bottom bar', async () => {
    const html = await renderShell({ current: 'discover' });
    expect(html).not.toContain('marketing-header');
    expect(count(html, 'aria-current="page"')).toBe(2);
    expect(count(html, 'data-active="true"')).toBe(2);
  });

  it('current="home": marketing shell, no product nav, zero aria-current', async () => {
    const html = await renderShell({ current: 'home' });
    expect(html).toContain('marketing-header');
    expect(html).not.toContain('product-sidebar');
    expect(html).not.toContain('mobile-navigation');
    expect(count(html, 'aria-current="page"')).toBe(0);
  });

  it('current="home": header four-entry nav + chain switcher + locale/wallet', async () => {
    const html = await renderShell({ current: 'home' });
    expect(count(html, 'marketing-nav__link')).toBe(5);
    expect(html).toContain('>Explore<');
    expect(html).toContain('>Launch<');
    expect(html).toContain('>Referral<');
    expect(html).toContain('>Faucet<');
    expect(html).toContain('>Airdrop<');
    expect(html).not.toContain('>Portfolio<');
    // Terminal index numbers: mono decorative numbering is
    // aria-hidden and stays out of the accessible name
    expect(count(html, 'marketing-nav__index')).toBe(5);
    expect(count(html, 'aria-hidden="true">0')).toBe(5);
    // Order guard: indexes map 1:1 to entries (Launch=02, same order as
    // sidebar navItems), Explore→Launch→Referral→Faucet→Airdrop
    expect(html).toContain('aria-hidden="true">01</span>Explore');
    expect(html).toContain('aria-hidden="true">02</span>Launch');
    expect(html).toContain('aria-hidden="true">03</span>Referral');
    expect(html).toContain('aria-hidden="true">04</span>Faucet');
    expect(html).toContain('aria-hidden="true">05</span>Airdrop');
    expect(html).toContain('data-testid="chain-stub"');
    expect(html).toContain('data-testid="locale-stub"');
    expect(html).toContain('data-testid="wallet-stub"');
  });

  // aria-label dictionary guard: the nav landmark's
  // accessible name comes from the copy layer so zh pages don't announce
  // English; e2e baselines measure 0 pixel diff on this dimension, pin it at
  // the SSR layer only.
  it('zh: nav aria-label comes from the copy dictionary, no English leakage', async () => {
    const productHtml = await renderShell({ locale: 'zh', current: 'discover' });
    expect(count(productHtml, 'aria-label="主导航"')).toBe(1);
    expect(productHtml).toContain('aria-label="移动端主导航"');
    expect(productHtml).not.toContain('aria-label="Primary"');
    expect(productHtml).not.toContain('aria-label="Mobile primary"');

    const homeHtml = await renderShell({ locale: 'zh', current: 'home' });
    expect(count(homeHtml, 'aria-label="主导航"')).toBe(1);
    expect(homeHtml).not.toContain('aria-label="Primary"');
  });

  // Portfolio is an account page (a bare login CTA before a wallet is connected): both the desktop
  // sidebar and the mobile bottom bar take it as a sixth item only once connected.
  const sidebarItems = (html: string) =>
    count(html.match(/<nav class="product-nav".*?<\/nav>/s)?.[0] ?? '', '<a ');

  it('connected: desktop sidebar and mobile bottom bar both gain Portfolio as the sixth item', async () => {
    const html = await renderShell({ current: 'discover', connected: true });
    const [desktop, mobile] = html.split('mobile-navigation');
    expect(count(html, 'href="/portfolio"')).toBe(2);
    expect(desktop).toContain('href="/portfolio"');
    expect(mobile).toContain('href="/portfolio"');
    expect(mobile).toContain('>Portfolio<');
    expect(sidebarItems(html)).toBe(7);
    expect(count(mobile, '<a ')).toBe(7);
  });

  it('disconnected: sidebar and bottom bar keep five items and no Portfolio', async () => {
    const html = await renderShell({ current: 'discover' });
    expect(html).not.toContain('href="/portfolio"');
    expect(html).not.toContain('>Portfolio<');
    expect(sidebarItems(html)).toBe(6);
    expect(count(html.split('mobile-navigation')[1], '<a ')).toBe(6);
  });

  it('current="portfolio": one active state each in the sidebar item and the mobile slot', async () => {
    const html = await renderShell({ current: 'portfolio', connected: true });
    expect(count(html, 'aria-current="page"')).toBe(2);
    expect(count(html, 'data-active="true"')).toBe(2);
    const portfolioLinks = html.match(/<a [^>]*href="\/portfolio"[^>]*>/g) ?? [];
    expect(portfolioLinks).toHaveLength(2);
    for (const link of portfolioLinks) {
      expect(link).toContain('aria-current="page"');
      expect(link).toContain('data-active="true"');
    }
  });

  it('zh: the sixth item reads from the copy dictionary in both shells', async () => {
    const html = await renderShell({ locale: 'zh', current: 'discover', connected: true });
    const [desktop, mobile] = html.split('mobile-navigation');
    expect(desktop).toContain('>资产组合<');
    expect(mobile).toContain('>资产组合<');
  });

  it('passes the full testnet chain set to /airdrop like every other surface', async () => {
    await renderShell({ current: 'airdrop' });
    const airdropChains = chainStub.chains.filter((chain) => chain.env === 'testnet');
    expect(airdropChains.map((chain) => Number(chain.chainId)).sort((a, b) => a - b)).toEqual([
      84532, 421614, 11155111,
    ]);
    await renderShell({ current: 'discover' });
    expect(chainStub.chains.map((chain) => Number(chain.chainId)).sort((a, b) => a - b)).toEqual(
      airdropChains.map((chain) => Number(chain.chainId)).sort((a, b) => a - b),
    );
  });
});
