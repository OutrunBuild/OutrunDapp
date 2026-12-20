// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setWalletSelectorOpen } from '../../components/global/wallet-selector-state';
import { forgetSessionMarker } from '../../lib/web3/session-hint';

const loader = vi.hoisted(() => ({
  preload: vi.fn(async () => ({})),
  island: null as null | ((props: { locale: string }) => null),
}));

vi.mock('../../components/global/wallet-island-loader', () => ({
  preloadWalletIsland: loader.preload,
  useWalletIslandComponent: () => loader.island,
}));

import { WalletIslandBoundary } from '../../components/global/wallet-island-boundary';

beforeEach(() => {
  vi.useFakeTimers();
  loader.preload.mockClear();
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
  forgetSessionMarker();
  setWalletSelectorOpen(false);
});

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('WalletIslandBoundary scheduling', () => {
  it('does not load the island on SSR/first render', () => {
    render(createElement(WalletIslandBoundary, { locale: 'en', initialSessionHint: false }));
    expect(loader.preload).not.toHaveBeenCalled();
  });

  it('warms in idle time after first paint for an anonymous visitor', async () => {
    render(createElement(WalletIslandBoundary, { locale: 'en', initialSessionHint: false }));
    expect(loader.preload).not.toHaveBeenCalled();
    await advance(300);
    expect(loader.preload).toHaveBeenCalledTimes(1);
  });

  it('loads right after the first paint when a server session hint exists', async () => {
    render(createElement(WalletIslandBoundary, { locale: 'en', initialSessionHint: true }));
    expect(loader.preload).not.toHaveBeenCalled();
    await advance(32);
    expect(loader.preload).toHaveBeenCalledTimes(1);
  });

  it('loads right after first paint for a client-only session marker', async () => {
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
