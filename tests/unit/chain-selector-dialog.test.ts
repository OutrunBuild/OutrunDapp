// @vitest-environment jsdom
// ChainSelectorDialog shows and switches the GLOBAL PAGE CHAIN: the trigger names the
// chain the page renders, a list click re-picks it via setPageChain, and the wallet
// follows silently (PageChainProvider) — no wallet dependency here. Surfaces with no
// page-chain scope (info-only pages and the all-chain portfolio) keep no selector.
import { cloneElement, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { ChainSelectorDialog } from '../../components/global/chain-selector-dialog';
import type { ChainInfo } from '@/lib/data/site-data';

const pageChain = vi.hoisted(() => ({
  pageChainId: 11155111,
  setPageChain: vi.fn(),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => pageChain,
}));

const nav = vi.hoisted(() => ({ pathname: '/memeverse/launch' as string | null }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

// The ui/dialog primitive is base-ui (portal + focus trap); the selector's own
// contract under test is which action a click dispatches, so the shell is a
// pass-through that always renders the list. Trigger props (className, data-*)
// land on the rendered element, matching the real primitive.
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => children,
  DialogTrigger: ({ render, ...rest }: { render: React.ReactElement } & Record<string, unknown>) =>
    cloneElement(render, rest as Record<string, unknown>),
  DialogContent: ({ children }: { children: React.ReactNode }) => children,
  DialogTitle: ({ children }: { children: React.ReactNode }) => children,
}));

const chains = [
  { chainId: 11155111, name: 'Ethereum Sepolia' },
  { chainId: 84532, name: 'Base Sepolia' },
  { chainId: 421614, name: 'Arbitrum Sepolia' },
] as unknown as ChainInfo[];

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  pageChain.pageChainId = 11155111;
  pageChain.setPageChain.mockClear();
  nav.pathname = '/memeverse/launch';
});

describe('ChainSelectorDialog page-chain trigger', () => {
  it('names the page chain the page renders', () => {
    pageChain.pageChainId = 84532;
    render(createElement(ChainSelectorDialog, { locale: 'en', chains }));

    const label = document.querySelector('.chain-dialog__trigger-current');
    expect(label?.textContent).toBe('Base Sepolia');
  });

  it('names the trigger itself, so the ≤54rem tier still announces it', () => {
    // jsdom loads no stylesheet, so the hidden span would still be "visible" here — the
    // trigger's own label is what the narrow tier relies on.
    pageChain.pageChainId = 84532;
    render(createElement(ChainSelectorDialog, { locale: 'en', chains }));

    expect(screen.getByRole('button', { name: 'Switch chain · Base Sepolia' })).not.toBeNull();
  });

  it('drops the chain suffix instead of announcing a dash outside the offered set', () => {
    render(
      createElement(ChainSelectorDialog, {
        locale: 'en',
        chains: chains.slice(1) as unknown as ChainInfo[],
      }),
    );

    expect(screen.getByRole('button', { name: 'Switch chain' })).not.toBeNull();
  });

  it('takes the trigger name from the locale dictionary', () => {
    pageChain.pageChainId = 84532;
    render(createElement(ChainSelectorDialog, { locale: 'zh', chains }));

    expect(screen.getByRole('button', { name: '切换链 · Base Sepolia' })).not.toBeNull();
  });

  it('marks the page chain as the active option and no other', () => {
    pageChain.pageChainId = 84532;
    render(createElement(ChainSelectorDialog, { locale: 'en', chains }));

    const active = document.querySelectorAll('.chain-dialog__option[data-active="true"]');
    expect(active).toHaveLength(1);
    expect(active[0].textContent).toContain('Base Sepolia');
  });

  it('falls back to a dash when the page chain is outside the offered set', () => {
    // Arbitrum Sepolia is offered; 11155111 is not in this suite's list.
    pageChain.pageChainId = 11155111;
    render(
      createElement(ChainSelectorDialog, {
        locale: 'en',
        chains: chains.slice(1) as unknown as ChainInfo[],
      }),
    );

    expect(document.querySelector('.chain-dialog__trigger-current')?.textContent).toBe('—');
  });
});

describe('ChainSelectorDialog page-chain switch', () => {
  it('re-picks the page chain on a list click (no wallet involvement)', () => {
    pageChain.pageChainId = 11155111;
    render(createElement(ChainSelectorDialog, { locale: 'en', chains }));

    fireEvent.click(screen.getByRole('button', { name: 'Base Sepolia' }));
    expect(pageChain.setPageChain).toHaveBeenCalledTimes(1);
    expect(pageChain.setPageChain).toHaveBeenCalledWith(84532);
  });

  it('marks the already-active option inert on click (same pick, no-op)', () => {
    pageChain.pageChainId = 84532;
    render(createElement(ChainSelectorDialog, { locale: 'en', chains }));

    const option = document.querySelector<HTMLElement>('.chain-dialog__option[data-active="true"]');
    expect(option?.textContent).toContain('Base Sepolia');
    fireEvent.click(option!);
    expect(pageChain.setPageChain).toHaveBeenCalledWith(84532);
  });
});

describe('ChainSelectorDialog no-page-chain surfaces', () => {
  it.each([
    '/',
    '/zh',
    '/portfolio',
    '/zh/portfolio',
    '/portfolio/assets',
    '/memeverse/explore',
    '/zh/memeverse/explore',
    '/referral',
    '/zh/referral',
    '/design-system',
    '/zh/design-system',
    '/design-system/tokens',
    '/airdrop',
    '/zh/airdrop',
  ])('renders nothing on %s', (path) => {
    nav.pathname = path;
    const { container } = render(createElement(ChainSelectorDialog, { locale: 'en', chains }));
    expect(container.childElementCount).toBe(0);
  });
  it('keeps the selector on transactional surfaces', () => {
    nav.pathname = '/memeverse/launch';
    render(createElement(ChainSelectorDialog, { locale: 'en', chains }));

    expect(document.querySelector('.chain-dialog__trigger')).not.toBeNull();
    expect(screen.getAllByRole('button', { name: 'Base Sepolia' })).toHaveLength(1);
  });
});
