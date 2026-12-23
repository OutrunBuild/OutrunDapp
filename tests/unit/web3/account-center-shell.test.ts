// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  configured: true,
  openSelector: vi.fn(),
  closeSelector: vi.fn(),
  preload: vi.fn(async () => ({})),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => hoisted.configured,
}));
vi.mock('../../../components/global/wallet-selector-state', () => ({
  openWalletSelector: hoisted.openSelector,
  setWalletSelectorOpen: hoisted.closeSelector,
}));
vi.mock('../../../components/global/wallet-island-loader', () => ({
  preloadWalletIsland: hoisted.preload,
}));

import { AccountCenterProvider } from '../../../components/global/account-center-provider';
import {
  useAccountCenter,
  type AccountCenter,
} from '../../../components/global/use-account-center';

let latest: AccountCenter | undefined;
function Probe(): null {
  latest = useAccountCenter();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  hoisted.configured = true;
  hoisted.openSelector.mockClear();
  hoisted.closeSelector.mockClear();
  hoisted.preload.mockClear();
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('AccountCenterProvider public shell', () => {
  it('renders disconnected with a clickable connect action before the island loads', async () => {
    render(
      createElement(AccountCenterProvider, {
        initialSessionHint: false,
        children: createElement(Probe),
      }),
    );
    expect(latest!.connected).toBe(false);
    expect(latest!.sessionRestoring).toBe(false);
    expect(latest!.privyAvailability).toBe('booting');
    await expect(latest!.switchChainAction(84532)).resolves.toBe(false);
    act(() => latest!.connectAction());
    expect(hoisted.openSelector).toHaveBeenCalledTimes(1);
    expect(hoisted.preload).toHaveBeenCalledTimes(1);
  });

  it('closes the pending selector when the island chunk fails so a later preload cannot auto-open it', async () => {
    hoisted.preload.mockRejectedValueOnce(new Error('chunk failed'));
    render(
      createElement(AccountCenterProvider, {
        initialSessionHint: false,
        children: createElement(Probe),
      }),
    );
    act(() => latest!.connectAction());
    await act(async () => {
      await Promise.resolve();
    });
    expect(hoisted.openSelector).toHaveBeenCalledTimes(1);
    expect(hoisted.closeSelector).toHaveBeenCalledWith(false);
  });

  it('keeps the restore skeleton for a server session hint, bounded by the 7s budget', async () => {
    render(
      createElement(AccountCenterProvider, {
        initialSessionHint: true,
        children: createElement(Probe),
      }),
    );
    expect(latest!.sessionRestoring).toBe(true);
    await advance(6_999);
    expect(latest!.sessionRestoring).toBe(true);
    await advance(2);
    expect(latest!.sessionRestoring).toBe(false);
  });

  it('adopts a local-only hint after hydration, with the same restore budget', async () => {
    window.localStorage.setItem('outrun:session', '1');
    try {
      render(createElement(AccountCenterProvider, { children: createElement(Probe) }));
      expect(latest!.sessionRestoring).toBe(true);
      await advance(7_000);
      expect(latest!.sessionRestoring).toBe(false);
    } finally {
      window.localStorage.removeItem('outrun:session');
    }
  });

  it('ignores a session hint when the wallet layer is unconfigured', () => {
    hoisted.configured = false;
    render(
      createElement(AccountCenterProvider, {
        initialSessionHint: true,
        children: createElement(Probe),
      }),
    );
    expect(latest!.sessionRestoring).toBe(false);
    expect(latest!.privyAvailability).toBe('ready');
  });
});
