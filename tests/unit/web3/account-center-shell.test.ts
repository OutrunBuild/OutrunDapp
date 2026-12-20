// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  configured: true,
  openSelector: vi.fn(),
  preload: vi.fn(async () => ({})),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => hoisted.configured,
}));
vi.mock('../../../components/global/wallet-selector-state', () => ({
  openWalletSelector: hoisted.openSelector,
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
