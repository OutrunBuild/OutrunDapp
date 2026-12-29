// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectWalletCta } from '../../components/global/connect-wallet-cta';
import { WalletControl } from '../../components/global/wallet-control';
import {
  setWalletSelectorOpen,
  useWalletSelectorOpen,
} from '../../components/global/wallet-selector-state';
import { Web3Providers } from '../../components/global/web3-providers';
import { forgetSessionMarker } from '../../lib/web3/session-hint';

const loader = vi.hoisted(() => ({
  preload: vi.fn(async () => ({})),
  island: null as null | ((props: { locale: string }) => null),
}));

vi.mock('../../components/global/wallet-island-loader', () => ({
  preloadWalletIsland: loader.preload,
  useWalletIslandComponent: () => loader.island,
  useWalletIslandStatus: () => (loader.island ? 'ready' : 'loading'),
  warmWalletIsland: () => void loader.preload().catch(() => undefined),
}));
vi.mock('@/lib/web3/active-provider', () => ({ isWeb3Configured: () => true }));

import { WalletIslandBoundary } from '../../components/global/wallet-island-boundary';

beforeEach(() => {
  vi.useFakeTimers();
  loader.preload.mockReset();
  loader.island = null;
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  document.cookie = 'outrun_session=; path=/; max-age=0';
  document.cookie = 'outrun_account=; path=/; max-age=0';
  window.requestAnimationFrame = (cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(16), 16) as unknown as number;
  window.cancelAnimationFrame = (id: number) => window.clearTimeout(id);
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  forgetSessionMarker();
  setWalletSelectorOpen(false);
});

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function SelectorProbe() {
  const [open] = useWalletSelectorOpen();
  return open ? createElement('span', null, 'selector requested') : null;
}

function renderShell(locale: 'en' | 'zh' = 'en') {
  return render(
    createElement(Web3Providers, {
      locale,
      children: createElement(
        'div',
        null,
        createElement(WalletControl, { locale, address: '' }),
        createElement(ConnectWalletCta, { locale }),
        createElement(SelectorProbe),
      ),
    }),
  );
}

describe('wallet chunk recovery in the public shell', () => {
  it('keeps idle and pointer failures silent but reports a Login rejection and allows retry', async () => {
    loader.preload.mockRejectedValue(new Error('chunk failed'));
    const { container } = renderShell();
    await advance(300);
    const login = container.querySelector<HTMLButtonElement>('.wallet-control')!;
    fireEvent.pointerEnter(login);
    await advance(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(login.disabled).toBe(false);
    fireEvent.click(login);
    await advance(0);
    expect(screen.queryByText('selector requested')).toBeNull();
    const dialog = within(screen.getByRole('dialog', { name: 'Login' }));
    expect(dialog.getByRole('alert').textContent).toContain('request failed');
    expect(dialog.getByRole('button', { name: 'Reload' })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await advance(50);
    expect(screen.queryByRole('dialog')).toBeNull();
    loader.preload.mockResolvedValue({});
    fireEvent.click(container.querySelector('.wallet-control')!);
    await advance(7_001);
    expect(screen.getByText('selector requested')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('bounds a page CTA click, not the prewarm, and ignores a late import', async () => {
    let resolve!: () => void;
    const chunk = new Promise<object>((done) => {
      resolve = () => done({});
    });
    loader.preload.mockReturnValue(chunk);
    const { container } = renderShell('zh');
    await advance(8_000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container.querySelector('[data-restoring]')).toBeNull();
    const cta = container.querySelector('.connect-cta__button')!;
    fireEvent.click(cta);
    expect(cta.getAttribute('aria-busy')).toBe('true');
    expect(cta.textContent).toContain('正在加载');
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('正在加载');
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    await advance(6_999);
    expect(container.querySelector('[data-restoring]')).not.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(cta);
    await advance(1);
    expect(screen.queryByText('selector requested')).toBeNull();
    expect(container.querySelector('[data-restoring]')).toBeNull();
    const dialog = within(screen.getByRole('dialog', { name: '登录' }));
    expect(dialog.getByRole('alert').textContent).toContain('请求失败');
    expect(dialog.getByRole('button', { name: '重新加载' })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: '关闭' }));
    await act(async () => resolve());
    await advance(50);
    expect(screen.queryByText('selector requested')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the click for Privy boot once the import has resolved', async () => {
    loader.island = () => null;
    const { container } = renderShell();
    fireEvent.click(container.querySelector('.wallet-control')!);
    await advance(7_001);
    expect(screen.getByText('selector requested')).toBeTruthy();
    expect(container.querySelector('[data-restoring]')).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('warms the wallet island from connect-CTA intent rather than waiting for the click', () => {
    const { container } = renderShell();
    loader.preload.mockClear();
    const cta = container.querySelector('.connect-cta__button')!;
    fireEvent.pointerEnter(cta);
    expect(loader.preload).toHaveBeenCalledTimes(1);
  });

  it('still offers Login when all browser persistence is blocked', async () => {
    const blocked = () => {
      throw new DOMException('Blocked', 'SecurityError');
    };
    vi.spyOn(document, 'cookie', 'get').mockImplementation(blocked);
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(blocked);
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(blocked);
    const { container } = renderShell();
    fireEvent.click(container.querySelector('.wallet-control')!);
    await advance(0);
    expect(screen.getByText('selector requested')).toBeTruthy();
  });
});

describe('WalletIslandBoundary scheduling', () => {
  it('does not load the island on SSR/first render', () => {
    render(createElement(WalletIslandBoundary, { locale: 'en', initialSessionHint: false }));
    expect(loader.preload).not.toHaveBeenCalled();
  });

  it('does not auto-warm in idle time for an anonymous visitor (waits for connect intent)', async () => {
    render(createElement(WalletIslandBoundary, { locale: 'en', initialSessionHint: false }));
    expect(loader.preload).not.toHaveBeenCalled();
    await advance(8_000);
    expect(loader.preload).not.toHaveBeenCalled();
  });

  it('loads right after the first paint when a server session hint exists', async () => {
    render(createElement(WalletIslandBoundary, { locale: 'en', initialSessionHint: true }));
    expect(loader.preload).not.toHaveBeenCalled();
    await advance(32);
    expect(loader.preload).toHaveBeenCalledTimes(1);
  });

  it('loads right after first paint for a localStorage-only session marker', async () => {
    window.localStorage.setItem('outrun:session', '1');
    render(createElement(WalletIslandBoundary, { locale: 'en', initialSessionHint: false }));
    await advance(31);
    expect(loader.preload).not.toHaveBeenCalled();
    await advance(1);
    expect(loader.preload).toHaveBeenCalledTimes(1);
  });

  it('loads right after first paint for an OAuth callback without a marker', async () => {
    window.history.replaceState({}, '', '/?privy_oauth_code=c&privy_oauth_state=s');
    render(createElement(WalletIslandBoundary, { locale: 'en', initialSessionHint: false }));
    await advance(32);
    expect(loader.preload).toHaveBeenCalledTimes(1);
  });

  it('skips idle warming in save-data mode (intent/click still loads)', async () => {
    Object.defineProperty(navigator, 'connection', {
      value: { saveData: true },
      configurable: true,
    });
    try {
      render(createElement(WalletIslandBoundary, { locale: 'en', initialSessionHint: false }));
      await advance(5_000);
      expect(loader.preload).not.toHaveBeenCalled();
    } finally {
      delete (navigator as { connection?: unknown }).connection;
    }
  });

  it('mounts the loaded island component with the locale', () => {
    const island = vi.fn((_props: { locale: string }) => null);
    loader.island = island;
    render(createElement(WalletIslandBoundary, { locale: 'zh', initialSessionHint: false }));
    expect(island.mock.calls[0][0]).toEqual({ locale: 'zh' });
    expect(loader.preload).not.toHaveBeenCalled();
  });
});
