// @vitest-environment jsdom
// Unconnected→connected transition on /portfolio: the server returns the public shell only
// (zero personal reads, no hidden subtree); once the wallet connects client-side, the handoff
// shows the loading skeleton while the cookie-gated refresh lands, retries a missing cookie
// once, and falls back to the on-demand connected view when the cookie cannot be stored —
// without duplicating the normal account-center refresh.
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Locale } from '../../lib/data/site-data';

const state = vi.hoisted(() => ({
  connected: false,
  address: null as string | null,
  refresh: vi.fn(),
  fallback: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: state.refresh }),
}));
vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => createElement('a', props),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: state.connected,
    address: state.address,
    connectAction: vi.fn(),
  }),
}));
vi.mock('../../components/portfolio/portfolio-connect-fallback', () => ({
  loadPortfolioConnectedView: (locale: Locale) => state.fallback(locale),
}));

import { PortfolioConnectHandoff } from '../../components/portfolio/portfolio-connect-handoff';
import { getCopy } from '../../components/global/copy';

const ADDRESS = '0xAbC0000000000000000000000000000000000001';

function clearCookie(): void {
  document.cookie = 'outrun_account=; path=/; max-age=0; samesite=lax; secure';
}

function setCookie(address: string): void {
  document.cookie = `outrun_account=${address}; path=/; samesite=lax; secure`;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  state.connected = false;
  state.address = null;
  state.refresh.mockReset();
  state.fallback.mockReset();
  state.fallback.mockResolvedValue(
    createElement('div', { 'data-testid': 'fallback-view' }, 'connected view'),
  );
  clearCookie();
});

afterEach(() => {
  cleanup();
  clearCookie();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('PortfolioConnectHandoff', () => {
  it('disconnected: renders the page head + connect CTA and no loading or fallback face', async () => {
    render(createElement(PortfolioConnectHandoff, { locale: 'en' }));
    expect(document.querySelector('.page-intro')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Login' })).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('.empty-state')).toBeNull();
    await advance(10_000);
    expect(state.fallback).not.toHaveBeenCalled();
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it('connected while the cookie refresh lands: shows the loading skeleton and no empty-state', async () => {
    setCookie(ADDRESS);
    state.connected = true;
    state.address = ADDRESS;
    const view = render(createElement(PortfolioConnectHandoff, { locale: 'en' }));

    expect(screen.queryByRole('button', { name: 'Login' })).toBeNull();
    expect(view.container.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(getCopy('en').common.loading);
    expect(screen.getByRole('status').closest('[aria-busy="true"]')).toBeNull();
    expect(view.container.querySelector('.wallet-control__placeholder-bar')).toBeTruthy();
    expect(view.container.querySelector('.empty-state')).toBeNull();

    // The account-center effect already wrote the cookie and owns the refresh: this bridge must
    // not issue a duplicate refresh.
    await advance(500);
    expect(state.refresh).not.toHaveBeenCalled();
    expect(state.fallback).not.toHaveBeenCalled();
    view.unmount();
    await advance(10_000);
    expect(state.fallback).not.toHaveBeenCalled();
  });

  it('falls back to the on-demand connected view when the RSC refresh does not land', async () => {
    setCookie(ADDRESS);
    state.connected = true;
    state.address = ADDRESS;
    render(createElement(PortfolioConnectHandoff, { locale: 'en' }));

    await advance(5000);
    expect(state.refresh).not.toHaveBeenCalled();
    expect(state.fallback).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('fallback-view').textContent).toBe('connected view');
  });

  it('preserves a draft when the slower connected RSC tree replaces the fallback', async () => {
    setCookie(ADDRESS);
    state.connected = true;
    state.address = ADDRESS;
    const form = (label: string) => createElement('input', { 'aria-label': label });
    state.fallback.mockResolvedValue(form('fallback'));
    const view = render(createElement(PortfolioConnectHandoff, { locale: 'en' }));
    await advance(5000);
    const draft = screen.getByRole('textbox', { name: 'fallback' });
    fireEvent.change(draft, { target: { value: '12.34' } });
    view.rerender(createElement(PortfolioConnectHandoff, { locale: 'en' }, form('server')));
    expect(screen.getByRole('textbox', { name: 'server' })).toBe(draft);
    expect((draft as HTMLInputElement).value).toBe('12.34');
  });

  it('retries a missing account cookie once and refreshes the server tree', async () => {
    // No cookie: the normal account-center effect did not land (or was skipped).
    state.connected = true;
    state.address = ADDRESS;
    render(createElement(PortfolioConnectHandoff, { locale: 'en' }));

    await advance(500);
    expect(document.cookie).toContain(`outrun_account=${ADDRESS}`);
    expect(state.refresh).toHaveBeenCalledTimes(1);
    expect(state.fallback).not.toHaveBeenCalled();

    // If the refreshed shell still does not swap in, the fallback recovers the content.
    await advance(5000);
    expect(state.fallback).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('fallback-view')).toBeTruthy();
  });

  it('uses the fallback immediately when the account cookie cannot be stored', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('');
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => undefined);
    state.connected = true;
    state.address = ADDRESS;
    render(createElement(PortfolioConnectHandoff, { locale: 'en' }));

    await advance(500);
    // A refresh without a readable cookie cannot open the server gate; recover without one.
    expect(state.refresh).not.toHaveBeenCalled();
    expect(state.fallback).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('fallback-view')).toBeTruthy();
  });

  it('shows an inline error with retry when the fallback action fails', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('');
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => undefined);
    state.connected = true;
    state.address = ADDRESS;
    state.fallback
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(createElement('div', { 'data-testid': 'fallback-view' }, 'recovered'));
    render(createElement(PortfolioConnectHandoff, { locale: 'en' }));

    await advance(500);
    expect(screen.getByRole('alert').textContent).toContain(getCopy('en').common.degrade.errorBody);
    fireEvent.click(screen.getByRole('button', { name: getCopy('en').common.routeFallback.retry }));
    await advance(500);
    expect(state.fallback).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('fallback-view').textContent).toBe('recovered');
  });

  it('starts a fresh wallet subtree immediately while revalidating the public fallback', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('');
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => undefined);
    state.connected = true;
    state.address = ADDRESS;
    const form = (label: string) => createElement('input', { 'aria-label': label });
    const delayed = Promise.withResolvers<ReturnType<typeof form>>();
    state.fallback.mockResolvedValueOnce(form('public')).mockReturnValueOnce(delayed.promise);
    const renderPage = (locale: Locale = 'en') =>
      createElement(PortfolioConnectHandoff, { locale });
    const page = render(renderPage());
    await advance(500);
    const old = screen.getByRole('textbox');
    fireEvent.change(old, { target: { value: '12.34' } });
    state.address = '0xAbC0000000000000000000000000000000000002';
    page.rerender(renderPage());
    const fresh = screen.getByRole('textbox') as HTMLInputElement;
    expect(fresh).not.toBe(old);
    expect(fresh.value).toBe('');
    fireEvent.change(fresh, { target: { value: '56' } });
    await advance(500);
    expect(state.fallback).toHaveBeenCalledTimes(2);
    await act(async () => delayed.resolve(form('updated')));
    expect(screen.getByRole('textbox', { name: 'updated' })).toBe(fresh);
    expect(fresh.value).toBe('56');
    page.rerender(renderPage('zh'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(getCopy('zh').common.loading);
  });

  it('never resurrects an old fallback after SSR, disconnect, or a failed refresh', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('');
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => undefined);
    state.connected = true;
    state.address = ADDRESS;
    const renderPage = (child?: string) =>
      createElement(PortfolioConnectHandoff, { locale: 'en' }, child);
    const page = render(renderPage());
    await advance(500);
    expect(screen.getByTestId('fallback-view')).toBeTruthy();
    page.rerender(renderPage('SSR'));
    page.rerender(renderPage());
    expect(screen.queryByTestId('fallback-view')).toBeNull();
    await advance(500);
    state.connected = false;
    page.rerender(renderPage());
    state.connected = true;
    page.rerender(renderPage());
    expect(screen.queryByTestId('fallback-view')).toBeNull();
    await advance(500);
    state.address = '0xAbC0000000000000000000000000000000000002';
    state.fallback.mockRejectedValueOnce(new Error('offline'));
    page.rerender(renderPage());
    await advance(500);
    expect(screen.queryByTestId('fallback-view')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('does not commit the previous wallet error on a switch or wait another grace period to revalidate a blocked cookie', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('');
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => undefined);
    state.connected = true;
    state.address = ADDRESS;
    const renderPage = () => createElement(PortfolioConnectHandoff, { locale: 'en' });
    const page = render(renderPage());
    await advance(500);
    state.fallback.mockRejectedValueOnce(new Error('offline'));
    state.address = '0xAbC0000000000000000000000000000000000002';
    page.rerender(renderPage());
    await advance(0);
    expect.soft(state.fallback).toHaveBeenCalledTimes(2);
    await advance(500);
    expect(screen.getByRole('alert')).toBeTruthy();
    state.address = ADDRESS;
    page.rerender(renderPage());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toBeTruthy();
    await advance(500);
    expect(screen.getByTestId('fallback-view')).toBeTruthy();
  });

  it('localizes the loading status', async () => {
    setCookie(ADDRESS);
    state.connected = true;
    state.address = ADDRESS;
    render(createElement(PortfolioConnectHandoff, { locale: 'zh' }));
    expect(screen.getByRole('status').textContent).toBe(getCopy('zh').common.loading);
  });
});
