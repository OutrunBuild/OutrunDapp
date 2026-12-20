// @vitest-environment jsdom
// Wallet island assembly: providers wrap the restore bridge + wallet UI, and the connected
// AccountMenu is portaled into the header WalletControl slot (the public shell never has to
// call SDK hooks). Rendered with SDK/provider stubs so only the island wiring is under test.
import { cleanup, render, screen } from '@testing-library/react';
import { createElement, useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setWalletControlSlot } from '../../../components/global/wallet-control-slot';

const state = vi.hoisted(() => ({
  connected: true,
  address: '0x1234567890abcdef1234567890abcdef12345678' as string | null,
  activeAddress: '0x1234567890abcdef1234567890abcdef12345678' as string | null,
}));

vi.mock('@privy-io/react-auth', () => ({
  PrivyProvider: ({ children }: { children: unknown }) => children,
  usePrivy: () => ({ user: null, authenticated: false }),
  useWallets: () => ({ wallets: [], ready: true }),
  useSign7702Authorization: () => ({ signAuthorization: async () => null }),
}));
vi.mock('@privy-io/wagmi', () => ({
  WagmiProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('wagmi', () => ({
  useAccount: () => ({ address: state.activeAddress }),
}));
vi.mock('@/lib/web3/active-provider', () => ({ getPrivyAppId: () => 'test-app' }));
vi.mock('@/lib/web3/wallet-provider-config', () => ({
  buildPrivyConfig: () => ({}),
  buildWagmiConfig: () => ({}),
}));
vi.mock('@/lib/web3/chain-preference', () => ({ readChainPreference: () => null }));
vi.mock('../../../components/global/account-center-runtime', () => ({
  AccountCenterBridge: () => null,
}));
vi.mock('../../../components/global/account-menu', () => ({
  AccountMenu: ({ display }: { display: string }) =>
    createElement('button', { 'data-testid': 'account-menu-stub' }, display),
}));
vi.mock('../../../components/global/injected-session-restore', () => ({
  InjectedSessionRestore: () => null,
}));
vi.mock('../../../components/global/login-session-restore', () => ({
  LoginSessionRestore: () => null,
}));
vi.mock('../../../components/global/wallet-selector-dialog', () => ({
  WalletSelectorHost: () => null,
}));
vi.mock('../../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({ connected: state.connected, address: state.address }),
}));
vi.mock('../../../components/global/use-privy-wallet', () => ({
  usePublishWalletRuntime: () => () => undefined,
}));

import { Web3WalletIsland } from '../../../components/global/web3-wallet-island';

function SlotHost() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setWalletControlSlot(ref.current);
    return () => setWalletControlSlot(null);
  }, []);
  return createElement('div', { ref, id: 'wallet-slot' });
}

beforeEach(() => {
  state.connected = true;
  state.address = '0x1234567890abcdef1234567890abcdef12345678';
  state.activeAddress = '0x1234567890abcdef1234567890abcdef12345678';
});

afterEach(() => {
  cleanup();
  setWalletControlSlot(null);
});

describe('Web3WalletIsland', () => {
  it('portals the connected account menu into the header slot', async () => {
    render(
      createElement(
        'div',
        null,
        createElement(SlotHost),
        createElement(Web3WalletIsland, { locale: 'en' }),
      ),
    );
    const menu = await screen.findByTestId('account-menu-stub');
    expect(document.getElementById('wallet-slot')?.contains(menu)).toBe(true);
    expect(menu.textContent).toContain('0x1234');
  });

  it('renders no account menu while disconnected', async () => {
    state.connected = false;
    state.activeAddress = null;
    render(
      createElement(
        'div',
        null,
        createElement(SlotHost),
        createElement(Web3WalletIsland, { locale: 'zh' }),
      ),
    );
    expect(screen.queryByTestId('account-menu-stub')).toBeNull();
  });
});
