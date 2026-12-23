// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WalletControl } from '../../components/global/wallet-control';
import { setWalletSelectorOpen } from '../../components/global/wallet-selector-state';

let centerState: {
  connected: boolean;
  sessionRestoring: boolean;
  privyAvailability: 'ready' | 'booting' | 'unavailable';
  connectAction: () => void;
};

const loader = vi.hoisted(() => ({
  status: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
  warm: vi.fn(),
}));

vi.mock('@/components/global/use-account-center', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/global/use-account-center')>()),
  useAccountCenter: () => centerState,
}));
vi.mock('@/lib/web3/active-provider', () => ({ isWeb3Configured: () => true }));
vi.mock('@/components/global/wallet-island-loader', () => ({
  useWalletIslandStatus: () => loader.status,
  warmWalletIsland: loader.warm,
  preloadWalletIsland: vi.fn(),
}));

function renderControl() {
  return render(createElement(WalletControl, { locale: 'en', address: '0xabc' }));
}

beforeEach(() => {
  centerState = {
    connected: false,
    sessionRestoring: false,
    privyAvailability: 'ready',
    connectAction: vi.fn(),
  };
  loader.status = 'idle';
  loader.warm.mockClear();
  setWalletSelectorOpen(false);
});

afterEach(() => {
  cleanup();
  setWalletSelectorOpen(false);
});

describe('WalletControl public shell', () => {
  it.each(['idle', 'loading', 'ready', 'error'] as const)(
    'keeps anonymous Login clickable while Privy boots (island: %s)',
    (status) => {
      centerState.privyAvailability = 'booting';
      loader.status = status;
      renderControl();
      const button = screen.getByRole('button', { name: 'Login' });
      expect(button.hasAttribute('data-restoring')).toBe(false);
      expect(button.textContent).toContain('Login');
      fireEvent.click(button);
      expect(centerState.connectAction).toHaveBeenCalledTimes(1);
    },
  );

  it('shows the restore skeleton while a returning session restores', () => {
    centerState.sessionRestoring = true;
    const { container } = renderControl();
    expect(container.querySelector('[data-restoring]')).not.toBeNull();
    expect(container.querySelector('.wallet-control__label-full')).toBeNull();
  });

  it('keeps the skeleton after ready while the wallet link has not landed', () => {
    centerState.sessionRestoring = true;
    centerState.privyAvailability = 'ready';
    const { container } = renderControl();
    expect(container.querySelector('[data-restoring]')).not.toBeNull();
  });

  it('falls back to the Login button once the restore window closes unconnected', () => {
    centerState.sessionRestoring = false;
    renderControl();
    expect(screen.getByRole('button', { name: 'Login' })).toBeTruthy();
  });

  it('releases the Login button when Privy cannot initialize and no restore is pending', () => {
    centerState.sessionRestoring = false;
    centerState.privyAvailability = 'unavailable';
    renderControl();
    expect(screen.getByRole('button', { name: 'Login' })).toBeTruthy();
  });

  it('renders the portal slot (no duplicate login control) when connected', () => {
    centerState.connected = true;
    const { container } = renderControl();
    expect(container.querySelector('[data-wallet-control-slot]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Login' })).toBeNull();
    expect(container.querySelector('[data-restoring]')).toBeNull();
  });

  it('warms the wallet island on pointer, focus and touch intent', () => {
    renderControl();
    const button = screen.getByRole('button', { name: 'Login' });
    fireEvent.pointerEnter(button);
    fireEvent.focus(button);
    fireEvent.touchStart(button);
    expect(loader.warm).toHaveBeenCalledTimes(3);
  });

  it('shows the loading placeholder when clicked before the island and Privy are ready', () => {
    centerState.privyAvailability = 'booting';
    loader.status = 'loading';
    setWalletSelectorOpen(true);
    const { container, rerender } = renderControl();
    expect(container.querySelector('[data-restoring][aria-busy="true"]')).not.toBeNull();
    expect(container.querySelector('.wallet-control__label-full')).toBeNull();

    loader.status = 'ready';
    rerender(createElement(WalletControl, { locale: 'en', address: '0xabc' }));
    expect(container.querySelector('[data-restoring]')).not.toBeNull();

    centerState.privyAvailability = 'ready';
    rerender(createElement(WalletControl, { locale: 'en', address: '0xabc' }));
    expect(screen.getByRole('button', { name: 'Login' })).toBeTruthy();
    expect(container.querySelector('[data-restoring]')).toBeNull();
    expect(container.querySelector('.wallet-control__label-full')).not.toBeNull();
  });

  it('connectAction is wired to the login button', () => {
    renderControl();
    fireEvent.click(screen.getByRole('button', { name: 'Login' }));
    expect(centerState.connectAction).toHaveBeenCalledTimes(1);
  });
});

describe('isPrivyOAuthLanding detects the OAuth-return URL shape', () => {
  it('matches any privy_oauth* query param', async () => {
    const { isPrivyOAuthLanding } = await import('../../components/global/use-account-center');
    expect(isPrivyOAuthLanding('?privy_oauth_code=x&privy_oauth_state=y')).toBe(true);
    expect(isPrivyOAuthLanding('?privy_oauth_state=abc')).toBe(true);
    expect(isPrivyOAuthLanding('?foo=privy_oauth_code')).toBe(false);
    expect(isPrivyOAuthLanding('?a=1&b=2')).toBe(false);
    expect(isPrivyOAuthLanding('')).toBe(false);
  });
});

describe('resolveSessionRestoring spans the pre-authentication refresh gap', () => {
  const base = {
    authenticated: false,
    isConnected: false,
    status: 'disconnected',
    oauthLanding: false,
    storedSession: false,
    restoreWindowClosed: false,
  };

  async function resolve(overrides: Partial<typeof base>): Promise<boolean> {
    const { resolveSessionRestoring } = await import('../../components/global/use-account-center');
    return resolveSessionRestoring({ ...base, ...overrides });
  }

  it('holds the skeleton for the MetaMask path (no Privy auth, persisted wagmi link)', async () => {
    expect(
      await resolve({ authenticated: false, status: 'disconnected', storedSession: true }),
    ).toBe(true);
  });

  it('holds for the full 7s budget, not a short pre-auth timer', async () => {
    expect(await resolve({ storedSession: true })).toBe(true);
    expect(await resolve({ storedSession: true, restoreWindowClosed: true })).toBe(false);
  });

  it('never delays a visitor with no persisted wallet session', async () => {
    expect(await resolve({ storedSession: false })).toBe(false);
  });

  it('keeps the full window for authenticated-but-unlinked and wagmi reconnecting', async () => {
    expect(await resolve({ authenticated: true })).toBe(true);
    expect(await resolve({ status: 'reconnecting' })).toBe(true);
    expect(await resolve({ oauthLanding: true })).toBe(true);
  });

  it('degrades to Login after the 7s link budget', async () => {
    expect(await resolve({ authenticated: true, restoreWindowClosed: true })).toBe(false);
  });

  it('never holds once the wallet is connected', async () => {
    expect(await resolve({ isConnected: true, storedSession: true })).toBe(false);
  });
});
