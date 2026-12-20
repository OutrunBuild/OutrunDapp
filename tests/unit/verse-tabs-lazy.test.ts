// @vitest-environment jsdom
// Lazy hidden-tab loading contract: the initial RSC panel renders alone; hidden panels fetch
// once through the bound loader, show a busy status while in flight, reuse their cached node
// on repeat switches, recover from a failed load on a new click, and drop their cache when the
// page scope (cacheKey) or the data-visible write nonce changes.
import { act, createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({ claimAvailable: true }));

vi.mock('../../components/verse/claim-center', () => ({
  useClaimTabAvailable: () => state.claimAvailable,
}));

import {
  VerseTabs,
  autoPrefetchAllowed,
  type VerseTabKey,
} from '../../components/verse/verse-tabs';
import {
  notifyVerseWrite,
  resetVerseWriteSignalForTests,
} from '../../components/global/verse-write-signal';

Element.prototype.scrollIntoView = vi.fn();
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
window.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;

function setConnection(saveData: boolean): void {
  Object.defineProperty(window.navigator, 'connection', {
    value: { saveData, effectiveType: saveData ? '4g' : '4g' },
    configurable: true,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const LIQUIDITY = createElement('div', {}, 'LIQUIDITY_PANEL');

beforeEach(() => {
  state.claimAvailable = true;
  setConnection(true); // disable background prefetch unless a test opts in
});

afterEach(() => {
  cleanup();
  resetVerseWriteSignalForTests();
  vi.useRealTimers();
});

describe('autoPrefetchAllowed', () => {
  it('allows normal fast networks and blocks Save-Data / 2G / slow first paint', () => {
    expect(autoPrefetchAllowed({})).toBe(true);
    expect(autoPrefetchAllowed({ saveData: true })).toBe(false);
    expect(autoPrefetchAllowed({ effectiveType: 'slow-2g' })).toBe(false);
    expect(autoPrefetchAllowed({ effectiveType: '2g' })).toBe(false);
    expect(autoPrefetchAllowed({ effectiveType: '4g', firstContentfulPaintMs: 2_500 })).toBe(true);
    expect(autoPrefetchAllowed({ effectiveType: '4g', firstContentfulPaintMs: 2_501 })).toBe(false);
  });
});

describe('VerseTabs lazy panels', () => {
  it('renders only the initial panel and loads a hidden tab on click with a busy status', async () => {
    const pending = deferred<ReactNode>();
    const loadTab = vi.fn((tab: VerseTabKey) =>
      tab === 'vault' ? pending.promise : Promise.resolve(createElement('div', {}, `${tab}_PANEL`)),
    );
    render(
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTab,
      }),
    );

    expect(screen.getByText('LIQUIDITY_PANEL')).toBeDefined();
    expect(loadTab).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(loadTab).toHaveBeenCalledWith('vault'));
    expect(screen.getByText('Loading')).toBeDefined();
    expect(document.querySelector('.verse-tabs__panel')?.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      pending.resolve(createElement('div', {}, 'VAULT_PANEL'));
      await pending.promise;
    });
    await waitFor(() => expect(screen.getByText('VAULT_PANEL')).toBeDefined());

    // Switching away and back reuses the cached node without a second fetch.
    fireEvent.click(screen.getByRole('button', { name: 'Liquidity' }));
    expect(screen.getByText('LIQUIDITY_PANEL')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    expect(screen.getByText('VAULT_PANEL')).toBeDefined();
    expect(loadTab).toHaveBeenCalledTimes(1);
  });

  it('prefetches on pointer intent and reuses the in-flight request on click', async () => {
    const pending = deferred<ReactNode>();
    const loadTab = vi.fn((_tab: VerseTabKey) => pending.promise);
    render(
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTab,
      }),
    );

    const vault = screen.getByRole('button', { name: 'Yield Vault' });
    fireEvent.pointerEnter(vault);
    fireEvent.click(vault);
    expect(loadTab).toHaveBeenCalledTimes(1);
    expect(loadTab).toHaveBeenCalledWith('vault');

    await act(async () => {
      pending.resolve(createElement('div', {}, 'VAULT_PANEL'));
      await pending.promise;
    });
    await waitFor(() => expect(screen.getByText('VAULT_PANEL')).toBeDefined());
  });

  it('shows the unavailable line on a failed load and retries when the tab is clicked again', async () => {
    const loadTab = vi
      .fn()
      .mockRejectedValueOnce(new Error('action failed'))
      .mockResolvedValueOnce(createElement('div', {}, 'DAO_PANEL'));
    render(
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTab,
      }),
    );

    const dao = screen.getByRole('button', { name: 'DAO' });
    fireEvent.click(dao);
    await waitFor(() => expect(screen.getByText('Not available')).toBeDefined());

    fireEvent.click(dao);
    await waitFor(() => expect(screen.getByText('DAO_PANEL')).toBeDefined());
    expect(loadTab).toHaveBeenCalledTimes(2);
  });

  it('drops the panel cache when the cache scope changes and reloads the active hidden tab', async () => {
    const loadTab = vi
      .fn()
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_OLD'))
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_NEW'));
    const view = render(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: LIQUIDITY },
        loadTab,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(screen.getByText('VAULT_OLD')).toBeDefined());

    view.rerender(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-2',
        children: { liquidity: LIQUIDITY },
        loadTab,
      }),
    );
    await waitFor(() => expect(screen.getByText('VAULT_NEW')).toBeDefined());
    expect(loadTab).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('VAULT_OLD')).toBeNull();
  });

  it('drops the panel cache and reloads the active hidden tab on a data-visible write bump', async () => {
    const loadTab = vi
      .fn()
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_BEFORE'))
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_AFTER'));
    render(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: LIQUIDITY },
        loadTab,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(screen.getByText('VAULT_BEFORE')).toBeDefined());

    await act(async () => {
      notifyVerseWrite();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('VAULT_AFTER')).toBeDefined());
    expect(loadTab).toHaveBeenCalledTimes(2);
  });

  it('reloads the active hidden panel when a fresh server render arrives after a write bump', async () => {
    const loadTab = vi
      .fn()
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_BEFORE'))
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_STALE_RELOAD'))
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_SERVER_FRESH'));
    const view = render(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: LIQUIDITY },
        loadTab,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(screen.getByText('VAULT_BEFORE')).toBeDefined());

    await act(async () => {
      notifyVerseWrite();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('VAULT_STALE_RELOAD')).toBeDefined());

    view.rerender(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: createElement('div', {}, 'LIQUIDITY_REFRESHED') },
        loadTab,
      }),
    );
    await waitFor(() => expect(screen.getByText('VAULT_SERVER_FRESH')).toBeDefined());
    expect(loadTab).toHaveBeenCalledTimes(3);
    expect(screen.queryByText('VAULT_STALE_RELOAD')).toBeNull();
  });

  it('runs sequential background prefetch when Save-Data is off and first paint is fast', async () => {
    vi.useFakeTimers();
    setConnection(false);
    const loadTab = vi.fn(async (tab: VerseTabKey) => createElement('div', {}, `${tab}_PANEL`));
    render(
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTab,
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
      await Promise.resolve();
    });
    expect(loadTab.mock.calls.map(([tab]) => tab)).toEqual(['pol', 'vault', 'dao', 'claim']);
  });
});
