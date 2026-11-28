// @vitest-environment jsdom
// Restore runs through real timers (900ms provider fallback, 2500ms discovery window, 300ms
// retry sleeps). Fake timers pin each window to virtual time so a loaded host cannot starve
// them; the mock promises still resolve through the microtask drain inside the same act.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

import { InjectedSessionRestore } from '../../components/global/injected-session-restore';
import { beginDisconnect, endDisconnect } from '../../lib/web3/disconnect-guard';

/** Advances the fake clock and drains the restore's promise chain. */
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const hookState = vi.hoisted(() => ({
  reconnectAsync: vi.fn().mockResolvedValue([{ accounts: ['0x1'] }]),
  status: 'disconnected' as string,
  privyReady: true,
  privyError: null as Error | null,
}));

vi.mock('wagmi', () => ({
  useAccount: () => ({ status: hookState.status }),
  useConfig: () => ({ _internal: { store: { persist: { hasHydrated: () => true } } } }),
  useReconnect: () => ({ reconnectAsync: hookState.reconnectAsync }),
}));
vi.mock('wagmi/connectors', () => ({
  injected: (args: unknown) => ({ args }),
}));
vi.mock('@privy-io/react-auth', () => ({
  usePrivy: () => ({ ready: hookState.privyReady, error: hookState.privyError }),
}));
// The availability verdict only consults Privy when an app id is configured.
vi.mock('@/lib/web3/active-provider', () => ({ isWeb3Configured: () => true }));

function installEthereum(): void {
  (window as { ethereum?: unknown }).ethereum = { isMetaMask: true, request: vi.fn() };
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  delete (window as { ethereum?: unknown }).ethereum;
  hookState.reconnectAsync.mockReset().mockResolvedValue([{ accounts: ['0x1'] }]);
  hookState.status = 'disconnected';
  hookState.privyReady = true;
  hookState.privyError = null;
  endDisconnect();
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  endDisconnect();
  delete (window as { ethereum?: unknown }).ethereum;
});

describe('InjectedSessionRestore', () => {
  it('restores MetaMask through the isMetaMask fallback without a 6963 announcement', async () => {
    window.localStorage.setItem('outrun:wallet-link', 'metamask');
    installEthereum();
    render(createElement(InjectedSessionRestore));
    // The 900ms fallback probe reads window.ethereum.isMetaMask and resolves the connector.
    await settle(900);
    expect(hookState.reconnectAsync).toHaveBeenCalledTimes(1);
    expect(hookState.reconnectAsync.mock.calls[0][0].connectors).toHaveLength(1);
  });

  it('does nothing without the durable wallet-link marker', async () => {
    installEthereum();
    render(createElement(InjectedSessionRestore));
    await settle(1100);
    expect(hookState.reconnectAsync).not.toHaveBeenCalled();
  });

  // A Privy that cannot initialize must not hold this path: MetaMask restore carries
  // no Privy auth and never calls Privy's servers, so the gate waits only while the
  // SDK may still claim the session (booting), not forever.
  it('still restores when Privy cannot initialize', async () => {
    window.localStorage.setItem('outrun:wallet-link', 'metamask');
    installEthereum();
    hookState.privyReady = false;
    hookState.privyError = new Error('Failed to fetch');
    render(createElement(InjectedSessionRestore));
    await settle(900);
    expect(hookState.reconnectAsync).toHaveBeenCalledTimes(1);
  });

  it('never reconnects while an intentional disconnect is in flight', async () => {
    window.localStorage.setItem('outrun:wallet-link', 'metamask');
    installEthereum();
    beginDisconnect();
    render(createElement(InjectedSessionRestore));
    await settle(900);
    expect(hookState.reconnectAsync).not.toHaveBeenCalled();
  });
});
