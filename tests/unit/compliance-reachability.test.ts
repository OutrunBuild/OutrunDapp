// @vitest-environment jsdom
import { cloneElement, createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import type { ChainInfo } from '@/lib/data/site-data';
import {
  LEGAL_CONTACT_URL,
  LEGAL_ENTITY_NAME,
  LEGAL_PATHS,
  LEGAL_TERMS_VERSION,
  type LegalDocKind,
} from '@/lib/compliance/legal-config';
import { getLegalDocument, getRestrictedNotice } from '@/lib/compliance/legal-documents';

import { localeMenuMock, walletControlMock } from '../support/header-widget-stubs';
import { renderAsync } from '../support/render-async';

const nav = vi.hoisted(() => ({ pathname: '/memeverse/launch' as string }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

const pageChain = vi.hoisted(() => ({
  pageChainId: 11155111,
  setPageChain: vi.fn(),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => pageChain,
}));

vi.mock('@/components/global/wallet-control', () => walletControlMock());
vi.mock('@/components/global/locale-menu', () => localeMenuMock());

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
}));

vi.mock('@/lib/data/site-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data/site-data')>();
  return {
    ...actual,
    getHomeMetrics: async () => ({
      tvlUsd: 1000,
      deployedVerseCount: 3,
      participantCount: 12,
    }),
    getDisplayAccount: async () => ({ address: '' }),
    getChains: async () => [],
  };
});

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => children,
  DialogTrigger: ({
    render: renderEl,
    ...rest
  }: { render: ReactElement } & Record<string, unknown>) => cloneElement(renderEl, rest),
  DialogContent: ({ className, children }: { className?: string; children: ReactNode }) =>
    createElement('div', { className, role: 'dialog' }, children),
  DialogTitle: ({ className, children }: { className?: string; children: ReactNode }) =>
    createElement('h2', { className }, children),
}));

const walletHooks = vi.hoisted(() => ({
  authenticated: false,
  privyReady: true,
  privyError: null as Error | null,
}));

vi.mock('@privy-io/react-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@privy-io/react-auth')>();
  return {
    ...actual,
    usePrivy: () => ({
      authenticated: walletHooks.authenticated,
      ready: walletHooks.privyReady,
      error: walletHooks.privyError,
    }),
    useUser: () => ({ user: null }),
    useWallets: () => ({ wallets: [] }),
    useLoginWithOAuth: () => ({
      initOAuth: vi.fn().mockResolvedValue(undefined),
      loading: false,
    }),
  };
});

vi.mock('@privy-io/wagmi', () => ({
  useSetActiveWallet: () => ({ setActiveWallet: vi.fn().mockResolvedValue(undefined) }),
}));

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: undefined }),
  useConnect: () => ({ connect: vi.fn() }),
  injected: () => ({}),
}));

vi.mock('@/lib/web3/active-provider', () => ({ isWeb3Configured: () => true }));

import { LegalDocumentPage } from '../../components/compliance/legal-document-page';
import { RestrictedPage } from '../../components/compliance/restricted-page';
import { HomePage } from '../../components/home/home-page';
import { OutrunShell } from '../../components/global/app-shell';
import { WalletSelectorDialog } from '../../components/global/wallet-selector-dialog';
import { ChainSelectorDialog } from '../../components/global/chain-selector-dialog';

const TEST_CHAINS = [
  { chainId: 11155111, name: 'Ethereum Sepolia' },
  { chainId: 84532, name: 'Base Sepolia' },
] as unknown as ChainInfo[];

const DOC_KINDS: readonly LegalDocKind[] = ['terms', 'privacy', 'risk'];

function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

beforeEach(() => {
  nav.pathname = '/memeverse/launch';
  pageChain.pageChainId = 11155111;
  pageChain.setPageChain.mockClear();
  walletHooks.authenticated = false;
  walletHooks.privyReady = true;
  walletHooks.privyError = null;
  delete process.env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL;
});

afterEach(() => {
  cleanup();
  delete process.env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL;
});

describe('req.compliance.legal-reachability', () => {
  it('LegalDocumentPage renders EN & ZH for terms, privacy, and risk with switcher, matching TOC ids, version data-numeric, governing notice, optional email, and zero OutStake mentions', async () => {
    for (const locale of ['en', 'zh'] as const) {
      const prefix = locale === 'zh' ? '/zh' : '';
      for (const kind of DOC_KINDS) {
        nav.pathname = `${prefix}${LEGAL_PATHS[kind]}`;
        const expected = getLegalDocument(locale, kind);
        const html = await renderAsync(await LegalDocumentPage({ locale, kind }));
        expect(html).not.toMatch(/outstake/i);

        const doc = parseHtml(html);

        // Document switcher tabs highlight only the current document
        const tabLinks = Array.from(doc.querySelectorAll('.legal-tabs a'));
        expect(tabLinks.map((a) => a.getAttribute('href'))).toEqual([
          `${prefix}/terms`,
          `${prefix}/privacy`,
          `${prefix}/risk`,
        ]);
        const activeTabs = tabLinks.filter((a) => a.getAttribute('aria-current') === 'page');
        expect(activeTabs).toHaveLength(1);
        expect(activeTabs[0]?.getAttribute('href')).toBe(`${prefix}${LEGAL_PATHS[kind]}`);
        expect(activeTabs[0]?.getAttribute('data-active')).toBe('true');

        // TOC is a direct <nav> landmark (no nested <aside> inside <main>) and matches section ids 1:1
        expect(doc.querySelector('main aside')).toBeNull();
        expect(
          doc.querySelector('nav.legal-toc[aria-labelledby="legal-toc-title"]'),
        ).not.toBeNull();
        const tocHrefs = Array.from(doc.querySelectorAll('.legal-toc a')).map((a) =>
          a.getAttribute('href'),
        );
        const sectionIds = Array.from(doc.querySelectorAll('.legal-article section[id]')).map((s) =>
          s.getAttribute('id'),
        );
        expect(sectionIds).toEqual(expected.sections.map((s) => s.id));
        expect(tocHrefs).toEqual(expected.sections.map((s) => `#${s.id}`));

        // Header title, version chip with data-numeric, and notice callout tone + governing note
        expect(doc.querySelector('h1')?.textContent).toBe(expected.title);
        const versionEl = doc.querySelector('.legal-meta [data-numeric]');
        expect(versionEl?.textContent).toContain(LEGAL_TERMS_VERSION);

        const notice = doc.querySelector('.legal-notice');
        expect(notice?.getAttribute('data-tone')).toBe(expected.noticeTone);
        expect(notice?.textContent).toContain(expected.governingLanguageNote);

        // Contact block has entity name + GitHub URL, and omits mailto when env is unset
        const contact = doc.querySelector('.legal-contact');
        expect(contact?.textContent).toContain(LEGAL_ENTITY_NAME);
        expect(contact?.querySelector(`a[href="${LEGAL_CONTACT_URL}"]`)).not.toBeNull();
        expect(contact?.querySelector('a[href^="mailto:"]')).toBeNull();
      }
    }

    // Contact email renders only when NEXT_PUBLIC_LEGAL_CONTACT_EMAIL is configured
    process.env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL = 'legal@outrun.build';
    nav.pathname = '/terms';
    const withEmailHtml = await renderAsync(
      await LegalDocumentPage({ locale: 'en', kind: 'terms' }),
    );
    const withEmailDoc = parseHtml(withEmailHtml);
    const mailtoLink = withEmailDoc.querySelector(
      '.legal-contact a[href="mailto:legal@outrun.build"]',
    );
    expect(mailtoLink).not.toBeNull();
    expect(mailtoLink?.textContent).toBe('legal@outrun.build');
  });

  it('RestrictedPage renders EN & ZH standalone without LocaleMenu, WalletControl, ChainSelectorDialog, or ProductSidebar, using plain <a> language switch and read-only legal links', () => {
    for (const locale of ['en', 'zh'] as const) {
      const notice = getRestrictedNotice(locale);
      const html = renderToStaticMarkup(createElement(RestrictedPage, { locale }));
      expect(html).not.toMatch(/outstake/i);

      // Must not mount interactive shell chrome
      expect(html).not.toContain('locale-stub');
      expect(html).not.toContain('wallet-stub');
      expect(html).not.toContain('product-sidebar');
      expect(html).not.toContain('mobile-navigation');
      expect(html).not.toContain('chain-dialog__trigger');

      const doc = parseHtml(html);
      const root = doc.querySelector('.outrun-site.restricted-shell');
      expect(root).not.toBeNull();
      expect(root?.getAttribute('data-glow')).toBe('on');
      expect(root?.getAttribute('lang')).toBe(locale === 'zh' ? 'zh-CN' : 'en');

      // Plain full-page language link
      const otherHref = locale === 'zh' ? '/restricted' : '/zh/restricted';
      const langLink = doc.querySelector(`a.restricted-lang[href="${otherHref}"]`);
      expect(langLink?.textContent).toBe(notice.switchLocaleLabel);

      // Brand wordmark + standalone header/main/h1 landmarks + chamfered card copy
      expect(doc.querySelector('header.restricted-header')).not.toBeNull();
      expect(doc.querySelector('main.restricted-main h1#restricted-title')?.textContent).toBe(
        notice.title,
      );
      expect(doc.querySelector('img[src*="BRAND-01-wordmark"]')).not.toBeNull();
      const card = doc.querySelector('.restricted-card');
      expect(card?.textContent).toContain(notice.title);
      expect(card?.textContent).toContain(notice.lead);
      expect(card?.textContent).toContain(notice.protocolNote);

      // Read-only links to legal docs (locale-prefixed for zh)
      const prefix = locale === 'zh' ? '/zh' : '';
      const legalHrefs = Array.from(doc.querySelectorAll('.restricted-links a')).map((a) =>
        a.getAttribute('href'),
      );
      expect(legalHrefs).toEqual([`${prefix}/terms`, `${prefix}/privacy`, `${prefix}/risk`]);
    }
  });

  it('HomePage footer renders the Legal navigation group linking to /terms, /privacy, and /risk in EN and ZH', async () => {
    for (const locale of ['en', 'zh'] as const) {
      const prefix = locale === 'zh' ? '/zh' : '';
      nav.pathname = locale === 'zh' ? '/zh' : '/';
      const html = await renderAsync(await HomePage({ locale }));
      const doc = parseHtml(html);

      const legalNav = doc.querySelector(
        'nav.site-footer__group[aria-labelledby="footer-legal-title"]',
      );
      expect(legalNav).not.toBeNull();
      const heading = legalNav?.querySelector('#footer-legal-title');
      expect(heading?.textContent).toBe(locale === 'zh' ? '法律' : 'Legal');

      const hrefs = Array.from(legalNav?.querySelectorAll('a') ?? []).map((a) =>
        a.getAttribute('href'),
      );
      expect(hrefs).toEqual([`${prefix}/terms`, `${prefix}/privacy`, `${prefix}/risk`]);
    }
  });

  it('OutrunShell product shell renders .product-sidebar__legal inside <aside> and .product-legal-bar after <main> with locale-aware legal links', async () => {
    for (const locale of ['en', 'zh'] as const) {
      const prefix = locale === 'zh' ? '/zh' : '';
      const expectedLabel = locale === 'zh' ? '法律声明' : 'Legal';
      const html = await renderAsync(
        await OutrunShell({
          locale,
          current: 'discover',
          accountAddress: '',
          children: createElement('div', null, 'body'),
        }),
      );
      const doc = parseHtml(html);

      const sidebarLegal = doc.querySelector('aside.product-sidebar nav.product-sidebar__legal');
      expect(sidebarLegal).not.toBeNull();
      expect(sidebarLegal?.getAttribute('aria-label')).toBe(expectedLabel);
      expect(
        Array.from(sidebarLegal?.querySelectorAll('a') ?? []).map((a) => a.getAttribute('href')),
      ).toEqual([`${prefix}/terms`, `${prefix}/privacy`, `${prefix}/risk`]);

      const mobileBar = doc.querySelector('.product-canvas > main + footer.product-legal-bar');
      expect(mobileBar).not.toBeNull();
      expect(
        Array.from(mobileBar?.querySelectorAll('a') ?? []).map((a) => a.getAttribute('href')),
      ).toEqual([`${prefix}/terms`, `${prefix}/privacy`, `${prefix}/risk`]);

      // Must remain inside .product-canvas before .mobile-navigation
      expect(html.indexOf('product-legal-bar')).toBeLessThan(html.indexOf('mobile-navigation'));
    }

    // Marketing shell uses SiteFooter instead of product sidebar/legal bar
    const homeShellHtml = await renderAsync(
      await OutrunShell({
        locale: 'en',
        current: 'home',
        accountAddress: '',
        children: createElement('div', null, 'home'),
      }),
    );
    expect(homeShellHtml).not.toContain('product-sidebar__legal');
    expect(homeShellHtml).not.toContain('product-legal-bar');
  });

  it('WalletSelectorDialog renders .login__legal clickwrap footer with target="_blank" rel="noopener noreferrer" links in EN and ZH', () => {
    for (const locale of ['en', 'zh'] as const) {
      cleanup();
      const prefix = locale === 'zh' ? '/zh' : '';
      render(
        createElement(WalletSelectorDialog, {
          locale,
          open: true,
          onOpenChange: vi.fn(),
        }),
      );

      const legalNote = document.querySelector('p.login__legal');
      expect(legalNote).not.toBeNull();
      const links = Array.from(legalNote?.querySelectorAll('a') ?? []);
      expect(links.map((a) => a.getAttribute('href'))).toEqual([
        `${prefix}/terms`,
        `${prefix}/privacy`,
        `${prefix}/risk`,
      ]);
      for (const link of links) {
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
      }
    }

    // Also stays visible when Privy is unavailable
    cleanup();
    walletHooks.privyReady = false;
    walletHooks.privyError = new Error('offline');
    render(
      createElement(WalletSelectorDialog, {
        locale: 'en',
        open: true,
        onOpenChange: vi.fn(),
      }),
    );
    expect(document.querySelector('p.login__legal')).not.toBeNull();
  });

  it.each([
    '/terms',
    '/privacy',
    '/risk',
    '/restricted',
    '/zh/terms',
    '/zh/privacy',
    '/zh/risk',
    '/zh/restricted',
  ])('ChainSelectorDialog returns null on %s', (path) => {
    nav.pathname = path;
    const { container } = render(
      createElement(ChainSelectorDialog, { locale: 'en', chains: TEST_CHAINS }),
    );
    expect(container.childElementCount).toBe(0);
  });

  it('ChainSelectorDialog still renders on transactional routes', () => {
    nav.pathname = '/memeverse/launch';
    render(createElement(ChainSelectorDialog, { locale: 'en', chains: TEST_CHAINS }));
    expect(document.querySelector('.chain-dialog__trigger')).not.toBeNull();
  });
});
