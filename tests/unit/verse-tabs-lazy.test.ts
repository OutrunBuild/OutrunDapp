// @vitest-environment jsdom
// Lazy hidden-tab loading contract: the initial RSC panel renders alone; hidden panels fetch
// once through the tab-data loader, show a busy status while in flight, reuse their cached node
// on repeat switches, recover from a failed load on a new click, drop the cache when the page
// scope (cacheKey) changes, and refresh the active hidden panel in place (without unmounting
// it) when a fresh server render arrives after a write.
import { act, createElement, useState, type ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from '../../components/ui/dialog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({
  claimAvailable: true,
  lastBuild: null as { data: VerseTabData; options?: { accountMismatch?: boolean } } | null,
}));

vi.mock('../../components/verse/claim-center', () => ({
  useClaimTabAvailable: () => state.claimAvailable,
}));

import type { VerseTabData } from '@/lib/data/verse-tab-load';

import {
  VerseTabs,
  autoPrefetchAllowed,
  type VerseTabKey,
} from '../../components/verse/verse-tabs';

// The injected loader resolves panel data; the client builder mock surfaces the node each
// fake loader produced, so these tests keep asserting VerseTabs' loading/cache contract.
vi.mock('../../components/verse/verse-tab-client', () => ({
  buildVerseTabPanelClient: (data: VerseTabData, options?: { accountMismatch?: boolean }) => {
    state.lastBuild = { data, options };
    return (data as unknown as { __node?: ReactNode }).__node ?? null;
  },
}));

function asData(node: ReactNode): VerseTabData {
  return { tab: 'liquidity', __node: node } as unknown as VerseTabData;
}

function dataLoader(loadTab: (tab: VerseTabKey) => Promise<ReactNode>) {
  return async (tab: VerseTabKey): Promise<VerseTabData> => asData(await loadTab(tab));
}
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

function StatefulPanel({ label }: { label: string }) {
  const [count, setCount] = useState(0);
  return createElement(
    'div',
    {},
    createElement('span', {}, `${label}:${count}`),
    createElement(
      'button',
      { type: 'button', onClick: () => setCount((value) => value + 1) },
      `bump-${label}`,
    ),
  );
}

beforeEach(() => {
  state.claimAvailable = true;
  state.lastBuild = null;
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
        loadTabData: dataLoader(loadTab),
      }),
    );

    expect(screen.getByText('LIQUIDITY_PANEL')).toBeDefined();
    expect(loadTab).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(loadTab).toHaveBeenCalledWith('vault'));
    expect(screen.getByText('Loading')).toBeDefined();
    expect(screen.getByRole('status').closest('[aria-busy="true"]')).toBeNull();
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
        loadTabData: dataLoader(loadTab),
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
        loadTabData: dataLoader(loadTab),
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
        loadTabData: dataLoader(loadTab),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(screen.getByText('VAULT_OLD')).toBeDefined());

    view.rerender(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-2',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      }),
    );
    await waitFor(() => expect(screen.getByText('VAULT_NEW')).toBeDefined());
    expect(loadTab).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('VAULT_OLD')).toBeNull();
  });

  it('hides the previous scope panel while the new scope load is pending', async () => {
    const pending = deferred<ReactNode>();
    const loadTab = vi
      .fn()
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_OLD'))
      .mockReturnValueOnce(pending.promise);
    const view = render(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(screen.getByText('VAULT_OLD')).toBeDefined());

    view.rerender(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-2',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      }),
    );
    await waitFor(() => expect(screen.getByText('Loading')).toBeDefined());
    expect(screen.queryByText('VAULT_OLD')).toBeNull();

    await act(async () => {
      pending.resolve(createElement('div', {}, 'VAULT_NEW'));
      await pending.promise;
    });
    await waitFor(() => expect(screen.getByText('VAULT_NEW')).toBeDefined());
  });

  it('keeps the active hidden panel mounted across a write bump, preserving its local state', async () => {
    const loadTab = vi.fn().mockResolvedValueOnce(createElement(StatefulPanel, { label: 'VAULT' }));
    render(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(screen.getByText('VAULT:0')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'bump-VAULT' }));
    expect(screen.getByText('VAULT:1')).toBeDefined();

    await act(async () => {
      notifyVerseWrite();
      await Promise.resolve();
    });
    expect(screen.getByText('VAULT:1')).toBeDefined();
    expect(screen.queryByText('Loading')).toBeNull();
    expect(loadTab).toHaveBeenCalledTimes(1);
  });

  it('refreshes the active hidden panel in place when a fresh server render arrives', async () => {
    const refresh = deferred<ReactNode>();
    const loadTab = vi
      .fn()
      .mockResolvedValueOnce(createElement(StatefulPanel, { label: 'VAULT' }))
      .mockReturnValueOnce(refresh.promise);
    const view = render(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(screen.getByText('VAULT:0')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'bump-VAULT' }));
    await act(async () => {
      notifyVerseWrite();
      await Promise.resolve();
    });
    expect(loadTab).toHaveBeenCalledTimes(1);

    view.rerender(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: createElement('div', {}, 'LIQUIDITY_REFRESHED') },
        loadTabData: dataLoader(loadTab),
      }),
    );
    await waitFor(() => expect(loadTab).toHaveBeenCalledTimes(2));
    // While the fresh server panel loads, the old panel stays mounted (no loading flash, and
    // its client state survives the swap once the new node of the same type resolves).
    expect(screen.getByText('VAULT:1')).toBeDefined();
    expect(screen.queryByText('Loading')).toBeNull();

    await act(async () => {
      refresh.resolve(createElement(StatefulPanel, { label: 'FRESH' }));
      await refresh.promise;
    });
    await waitFor(() => expect(screen.getByText('FRESH:1')).toBeDefined());
    expect(screen.queryByText('VAULT:1')).toBeNull();
  });

  it('recovers from a synchronous loader throw on the next click', async () => {
    const loadTab = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('offline');
      })
      .mockResolvedValueOnce('DAO_OK');
    render(
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      }),
    );
    const dao = screen.getByRole('button', { name: 'DAO' });
    fireEvent.click(dao);
    await screen.findByRole('alert');
    fireEvent.click(dao);
    await screen.findByText('DAO_OK');
    expect(loadTab).toHaveBeenCalledTimes(2);
  });

  it.each(['null', 'reject'])(
    'does not destroy a draft or leave stale controls usable on soft refresh failure: %s',
    async (failure) => {
      const loadTab = vi
        .fn()
        .mockResolvedValueOnce(createElement(StatefulPanel, { label: 'VAULT' }));
      if (failure === 'null') loadTab.mockResolvedValueOnce(null);
      else loadTab.mockRejectedValueOnce(new Error('offline'));
      loadTab.mockResolvedValueOnce(createElement(StatefulPanel, { label: 'FRESH' }));
      const page = () =>
        createElement(VerseTabs, {
          locale: 'en',
          children: { liquidity: LIQUIDITY },
          loadTabData: dataLoader(loadTab),
        });
      const view = render(page());
      const vault = screen.getByRole('button', { name: 'Yield Vault' });
      fireEvent.click(vault);
      fireEvent.click(await screen.findByRole('button', { name: 'bump-VAULT' }));
      view.rerender(page());
      await screen.findByRole('alert');
      expect(screen.getByText('VAULT:1').closest('[hidden]')).not.toBeNull();
      fireEvent.click(vault);
      await screen.findByText('FRESH:1');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(loadTab).toHaveBeenCalledTimes(3);
    },
  );

  it('also hides a stale portaled dialog and restores its draft on successful retry', async () => {
    function Panel() {
      const [draft, setDraft] = useState('');
      return createElement(
        Dialog,
        { open: true },
        createElement(
          DialogContent,
          {},
          createElement(DialogTitle, {}, 'Vault draft'),
          createElement('input', {
            value: draft,
            onChange: (event) => setDraft(event.currentTarget.value),
          }),
          createElement('button', {}, 'Submit stale draft'),
        ),
      );
    }
    const loadTab = vi
      .fn()
      .mockResolvedValueOnce(createElement(Panel))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(createElement(Panel));
    const page = () =>
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      });
    const view = render(page());
    const vault = screen.getByRole('button', { name: 'Yield Vault' });
    fireEvent.click(vault);
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: '12.34' } });
    expect(screen.getByRole('button', { name: 'Submit stale draft' })).toBeDefined();
    view.rerender(page());
    await screen.findByText('Not available');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Submit stale draft' })).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Yield Vault' })).toBe(vault);
    fireEvent.click(vault);
    expect(((await screen.findByRole('textbox')) as HTMLInputElement).value).toBe('12.34');
  });

  it('does not expose failed data while the next server revision reloads the same tab', async () => {
    const refresh = deferred<ReactNode>();
    const loadTab = vi
      .fn()
      .mockResolvedValueOnce(createElement(StatefulPanel, { label: 'VAULT' }))
      .mockResolvedValueOnce(null)
      .mockReturnValueOnce(refresh.promise);
    const page = () =>
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      });
    const view = render(page());
    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    fireEvent.click(await screen.findByRole('button', { name: 'bump-VAULT' }));
    view.rerender(page());
    await screen.findByRole('alert');
    view.rerender(page());
    expect(loadTab).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', { name: 'bump-VAULT' })).toBeNull();
    expect(screen.getByRole('status')).toBeDefined();
    await act(async () => refresh.resolve(createElement(StatefulPanel, { label: 'FRESH' })));
    await screen.findByText('FRESH:1');
  });

  it('starts intent prefetches and the click in parallel; the click never waits behind a slow tab', async () => {
    const first = deferred<ReactNode>();
    const loadTab = vi.fn((tab: VerseTabKey) =>
      tab === 'pol' ? first.promise : Promise.resolve(`${tab}_PANEL`),
    );
    render(
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      }),
    );
    const buttons = screen.getAllByRole('button');
    fireEvent.pointerEnter(buttons[1]!);
    fireEvent.focus(buttons[2]!);
    fireEvent.touchStart(buttons[4]!);
    fireEvent.click(buttons[3]!);
    // Every intent and the click are already in flight while POL is still pending.
    expect(loadTab.mock.calls.map(([key]) => key)).toEqual(['pol', 'vault', 'claim', 'dao']);
    await screen.findByText('dao_PANEL');
    await act(async () => first.resolve('pol_PANEL'));
    await screen.findByText('dao_PANEL');
  });

  it.each([0, 1, 3])(
    'after a run of explicit clicks every selection loads in parallel and the last one wins (%s)',
    async (last) => {
      const first = deferred<ReactNode>();
      const loadTab = vi.fn((tab: VerseTabKey) =>
        tab === 'pol' ? first.promise : Promise.resolve(`${tab}_PANEL`),
      );
      render(
        createElement(VerseTabs, {
          locale: 'en',
          children: { liquidity: LIQUIDITY },
          loadTabData: dataLoader(loadTab),
        }),
      );
      const buttons = screen.getAllByRole('button');
      for (const index of [1, 2, 4, last]) fireEvent.click(buttons[index]!);
      const started: string[] = ['pol', 'vault', 'claim'];
      if (last === 3) started.push('dao');
      expect.soft(loadTab.mock.calls.map(([key]) => key)).toEqual(started);
      if (last === 1) expect(screen.getByRole('status')).toBeDefined();
      await act(async () => first.resolve('pol_PANEL'));
      expect(loadTab.mock.calls.map(([key]) => key)).toEqual(started);
      await screen.findByText(
        last === 3 ? 'dao_PANEL' : last === 1 ? 'pol_PANEL' : 'LIQUIDITY_PANEL',
      );
      fireEvent.click(buttons[2]!);
      await screen.findByText('vault_PANEL');
      expect(loadTab.mock.calls.filter(([key]) => key === 'vault')).toHaveLength(1);
    },
  );

  it('drops inactive cached panels on a fresh server render so revisiting loads fresh data', async () => {
    const loadTab = vi
      .fn()
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_BEFORE'))
      .mockResolvedValueOnce(createElement('div', {}, 'VAULT_AFTER'));
    const view = render(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(screen.getByText('VAULT_BEFORE')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'Liquidity' }));
    expect(loadTab).toHaveBeenCalledTimes(1);

    view.rerender(
      createElement(VerseTabs, {
        locale: 'en',
        cacheKey: 'scope-1',
        children: { liquidity: createElement('div', {}, 'LIQUIDITY_REFRESHED') },
        loadTabData: dataLoader(loadTab),
      }),
    );
    await waitFor(() => expect(screen.getByText('LIQUIDITY_REFRESHED')).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: 'Yield Vault' }));
    await waitFor(() => expect(screen.getByText('VAULT_AFTER')).toBeDefined());
    expect(loadTab).toHaveBeenCalledTimes(2);
  });

  it('lets an intent finish before starting idle work; does not automatically retry its failure', async () => {
    vi.useFakeTimers();
    setConnection(false);
    const first = deferred<ReactNode>();
    const loadTab = vi.fn((tab: VerseTabKey) =>
      tab === 'vault' ? first.promise : Promise.resolve(`${tab}_PANEL`),
    );
    render(
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
      }),
    );
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Yield Vault' }));
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(loadTab.mock.calls.map(([key]) => key)).toEqual(['vault']);
    await act(async () => {
      first.resolve(null);
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(loadTab.mock.calls.map(([key]) => key)).toEqual(['vault', 'pol', 'dao', 'claim']);
  });

  it('runs sequential background prefetch when Save-Data is off and first paint is fast', async () => {
    vi.useFakeTimers();
    setConnection(false);
    const loadTab = vi.fn(async (tab: VerseTabKey) => createElement('div', {}, `${tab}_PANEL`));
    render(
      createElement(VerseTabs, {
        locale: 'en',
        children: { liquidity: LIQUIDITY },
        loadTabData: dataLoader(loadTab),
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

  it('drops cached panels when the connected wallet stops matching the SSR account', async () => {
    const { AccountCenterContext } = await import('../../components/global/account-center-context');
    const A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const fakeAccount = (address: string) => ({ connected: true, address }) as never;
    const loadTabData = vi.fn(async () => asData(createElement('div', {}, 'POL_PANEL')));
    const tree = (address: string) =>
      createElement(
        AccountCenterContext.Provider,
        { value: fakeAccount(address) },
        createElement(VerseTabs, {
          locale: 'en',
          children: { liquidity: LIQUIDITY },
          tabRequest: {
            verseId: '7',
            chainId: 421614,
            locale: 'en',
            ssrAccount: A,
          },
          loadTabData,
        }),
      );

    const view = render(tree(B));
    fireEvent.click(screen.getByRole('button', { name: 'Tokenization' }));
    await waitFor(() => expect(screen.getByText('POL_PANEL')).toBeDefined());
    expect(loadTabData).toHaveBeenCalledTimes(1);

    // Wallet now matches the SSR account: the mismatch scope flips, cached panels drop,
    // and revisiting the tab loads fresh instead of reusing the mismatched-scope node.
    view.rerender(tree(A));
    fireEvent.click(screen.getByRole('button', { name: 'Liquidity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tokenization' }));
    await waitFor(() => expect(loadTabData).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('POL_PANEL')).toBeDefined());
  });
});
