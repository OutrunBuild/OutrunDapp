// @vitest-environment jsdom
import { createElement, Fragment, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

import { AccountCenterProvider } from '../../../components/global/account-center-provider';
import { AccountCenterBridge } from '../../../components/global/account-center-runtime';
import {
  forgetSessionMarker,
  readSessionMarker,
  rememberSessionMarker,
  rememberWalletLink,
} from '../../../lib/web3/session-hint';
import { beginDisconnect, endDisconnect } from '../../../lib/web3/disconnect-guard';
import {
  useAccountCenter,
  type AccountCenter,
} from '../../../components/global/use-account-center';
import {
  setActiveEip1193Provider,
  type Eip1193ProviderLike,
} from '../../../lib/web3/active-provider';

// Controllable wagmi state for the connected effect under test. Only the fields
// the account center reads are exposed; the connector stub carries getProvider
// because the provider-registry effect consumes it on every connect.
const wagmiState = vi.hoisted(() => {
  // Stable connector identity: the registry effect keys on `connector`, so a fresh
  // literal per render would re-run it (getProvider → null) and clobber a provider
  // a deadline test injected into the registry.
  const connectors = new Map<string, { id: string; getProvider: () => Promise<null> }>();
  return {
    address: undefined as string | undefined,
    chainId: undefined as number | undefined,
    connectorId: undefined as string | undefined,
    isConnected: false,
    status: 'disconnected' as string,
    connectorFor: (id: string) => {
      let connector = connectors.get(id);
      if (!connector) {
        connector = { id, getProvider: async () => null };
        connectors.set(id, connector);
      }
      return connector;
    },
  };
});

// Controllable wagmi switch seam: the deadline race under test wraps switchChainAsync,
// so each test swaps the settle behavior (never / resolve / reject / late reject).
const switchControl = vi.hoisted(() => ({
  impl: (_chainId: number) => Promise.resolve(undefined) as Promise<unknown>,
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('wagmi', () => ({
  useAccount: () => ({
    address: wagmiState.address,
    chainId: wagmiState.chainId,
    connector: wagmiState.connectorId ? wagmiState.connectorFor(wagmiState.connectorId) : undefined,
    isConnected: wagmiState.isConnected,
    status: wagmiState.status,
  }),
  useBytecode: () => ({ data: undefined }),
  useSwitchChain: () => ({
    switchChainAsync: (args: { chainId: number }) => switchControl.impl(args.chainId),
  }),
}));
const privyState = vi.hoisted(() => ({
  authenticated: false,
  ready: true,
  error: null as Error | null,
}));
vi.mock('@privy-io/react-auth', () => ({ usePrivy: () => privyState }));
vi.mock('@/components/global/wallet-selector-state', () => ({
  openWalletSelector: vi.fn(),
}));

const WALLET_LINK_KEY = 'outrun:wallet-link';
const LAST_LOGIN_KEY = 'outrun:last-login';
const ADDRESS = '0x1234abcd5678ef9012345678ef9012345678ef90';

function Probe(): null {
  useAccountCenter();
  return null;
}

/** Real-hook mounts go through the shell provider: useAccountCenter is context-backed. */
function withProvider(node: ReactElement, initialSessionHint = false) {
  return createElement(AccountCenterProvider, {
    initialSessionHint,
    children: createElement(Fragment, null, createElement(AccountCenterBridge), node),
  });
}

function connectMetamask(): void {
  wagmiState.address = ADDRESS;
  wagmiState.chainId = 11155111;
  wagmiState.connectorId = 'io.metamask';
  wagmiState.isConnected = true;
  wagmiState.status = 'connected';
}

beforeEach(() => {
  privyState.authenticated = false;
  privyState.ready = true;
  privyState.error = null;
  wagmiState.address = undefined;
  wagmiState.chainId = undefined;
  wagmiState.connectorId = undefined;
  wagmiState.isConnected = false;
  wagmiState.status = 'disconnected';
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  window.history.replaceState({}, '', '/');
  forgetSessionMarker();
  document.cookie = 'outrun_account=; path=/; max-age=0';
});

describe('useAccountCenter injected-link persistence effect', () => {
  it('records the link and last-used badge once a MetaMask connection is live', () => {
    connectMetamask();
    render(withProvider(createElement(Probe)));
    expect(window.localStorage.getItem(WALLET_LINK_KEY)).toBe('metamask');
    expect(window.localStorage.getItem(LAST_LOGIN_KEY)).toBe('metamask');
  });

  it('does not record for a non-MetaMask connector', () => {
    connectMetamask();
    wagmiState.connectorId = 'io.privy';
    render(withProvider(createElement(Probe)));
    expect(window.localStorage.getItem(WALLET_LINK_KEY)).toBeNull();
    expect(window.localStorage.getItem(LAST_LOGIN_KEY)).toBeNull();
  });

  it('does not rewrite the session marker during an explicit disconnect', async () => {
    privyState.authenticated = true;
    connectMetamask();
    const { rerender } = render(withProvider(createElement(Probe)));
    try {
      expect(readSessionMarker()).toBe(true);
      beginDisconnect();
      forgetSessionMarker();
      // wagmi disconnect has landed, Privy logout is still resolving (authenticated stays true).
      wagmiState.address = undefined;
      wagmiState.connectorId = undefined;
      wagmiState.isConnected = false;
      wagmiState.status = 'disconnected';
      rerender(withProvider(createElement(Probe)));
      expect(readSessionMarker()).toBe(false);
    } finally {
      endDisconnect();
      forgetSessionMarker();
    }
  });

  it('leaves an existing marker untouched when the connection drops', () => {
    connectMetamask();
    const { rerender } = render(withProvider(createElement(Probe)));
    expect(window.localStorage.getItem(WALLET_LINK_KEY)).toBe('metamask');
    wagmiState.address = undefined;
    wagmiState.connectorId = undefined;
    wagmiState.isConnected = false;
    wagmiState.status = 'disconnected';
    rerender(withProvider(createElement(Probe)));
    // Involuntary disconnects must not clear: only the explicit-exit call
    // sites (account-menu leave, OAuth link flows) own forgetWalletLink.
    expect(window.localStorage.getItem(WALLET_LINK_KEY)).toBe('metamask');
    expect(window.localStorage.getItem(LAST_LOGIN_KEY)).toBe('metamask');
  });
});

// Captures the live hook value so tests drive the real switchChainAction, not a mock.
let latest: AccountCenter | undefined;
function Capture(): null {
  latest = useAccountCenter();
  return null;
}

/** EIP-1193 fake whose eth_chainId readback is the deadline's classification source. */
function providerReportingChain(chainId: number | null): Eip1193ProviderLike {
  return {
    request: async ({ method }) => {
      if (method !== 'eth_chainId') throw new Error(`unexpected ${method}`);
      if (chainId === null) throw new Error('readback refused');
      return `0x${chainId.toString(16)}`;
    },
  };
}

describe('useAccountCenter chain preference', () => {
  const CHAIN_KEY = 'outrun:wallet-chain';

  it('records a confirmed pick for the next session', async () => {
    switchControl.impl = () => Promise.resolve(undefined);
    connectMetamask();
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    // Success is gated on the live provider chain confirming the target.
    setActiveEip1193Provider(providerReportingChain(84532));
    await act(async () => {
      expect(await latest!.switchChainAction(84532)).toBe(true);
    });
    setActiveEip1193Provider(null);
    expect(window.localStorage.getItem(CHAIN_KEY)).toBe('84532');
  });

  it('never moves an external wallet on load', async () => {
    window.localStorage.setItem(CHAIN_KEY, '84532');
    const calls: number[] = [];
    switchControl.impl = (chainId) => {
      calls.push(chainId);
      return Promise.resolve(undefined);
    };
    connectMetamask();
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    expect(calls).toEqual([]);
  });
});

describe('useAccountCenter switchChainAction live confirmation', () => {
  const DEADLINE_MS = 15_000;
  const POLL_MS = 300;
  const POLL_BUDGET_MS = 12 * POLL_MS;

  beforeEach(() => {
    switchControl.impl = (_chainId: number) => Promise.resolve(undefined);
    setActiveEip1193Provider(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    setActiveEip1193Provider(null);
  });

  it('confirms via the live provider chain before reporting success and re-aligns the wagmi cache', async () => {
    const calls: number[] = [];
    switchControl.impl = (chainId) => {
      calls.push(chainId);
      return Promise.resolve(undefined);
    };
    connectMetamask(); // wagmi cache reports 11155111 while the wallet moved to 84532
    render(withProvider(createElement(Capture)));
    await act(async () => {}); // flush the provider-registry effect before injecting
    setActiveEip1193Provider(providerReportingChain(84532));
    let outcome: boolean | undefined;
    await act(async () => {
      outcome = await latest!.switchChainAction(84532);
    });
    expect(outcome).toBe(true);
    expect(latest!.switchChainError).toBeNull();
    // Initial switch + the convergence switch that makes the wedged wagmi cache emit.
    expect(calls).toEqual([84532, 84532]);
    expect(window.localStorage.getItem('outrun:wallet-chain')).toBe('84532');
  });

  it('maps a 4001 rejection to false immediately without consulting the provider', async () => {
    const rejection = Object.assign(new Error('user refused'), { code: 4001 });
    switchControl.impl = () => Promise.reject(rejection);
    const provider = providerReportingChain(84532);
    const readSpy = vi.spyOn(provider, 'request');
    setActiveEip1193Provider(provider);
    connectMetamask();
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    let outcome: boolean | undefined;
    await act(async () => {
      outcome = await latest!.switchChainAction(84532);
    });
    expect(outcome).toBe(false);
    expect(latest!.switchChainError).toBe('switch-failed');
    expect(readSpy).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('outrun:wallet-chain')).toBeNull();
  });

  it('keeps polling until a lagging embedded wallet reflects the new chain', async () => {
    vi.useFakeTimers();
    connectMetamask();
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    // The Privy embedded track resolves the switch while its eth_chainId reflection
    // still lags; the provider flips to the target after three polls.
    let polls = 0;
    setActiveEip1193Provider({
      request: async ({ method }) => {
        if (method !== 'eth_chainId') throw new Error(`unexpected ${method}`);
        polls += 1;
        return `0x${(polls < 4 ? 11155111 : 84532).toString(16)}`;
      },
    });
    let outcome: boolean | undefined;
    await act(async () => {
      const settled = latest!.switchChainAction(84532).then((value) => {
        outcome = value;
      });
      await vi.advanceTimersByTimeAsync(3 * POLL_MS);
      await settled;
    });
    expect(outcome).toBe(true);
    expect(latest!.switchChainError).toBeNull();
    expect(window.localStorage.getItem('outrun:wallet-chain')).toBe('84532');
  });

  it('resolves false with switch-failed when the live chain never reaches the target', async () => {
    vi.useFakeTimers();
    connectMetamask();
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    setActiveEip1193Provider(providerReportingChain(11155111)); // the wallet never moved
    let outcome: boolean | undefined;
    await act(async () => {
      const settled = latest!.switchChainAction(84532).then((value) => {
        outcome = value;
      });
      await vi.advanceTimersByTimeAsync(POLL_BUDGET_MS + POLL_MS);
      await settled;
    });
    expect(outcome).toBe(false);
    expect(latest!.switchChainError).toBe('switch-failed');
    expect(window.localStorage.getItem('outrun:wallet-chain')).toBeNull();
  });

  it('treats an unreadable live readback as a failure, not a success', async () => {
    vi.useFakeTimers();
    connectMetamask();
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    setActiveEip1193Provider(providerReportingChain(null));
    let outcome: boolean | undefined;
    await act(async () => {
      const settled = latest!.switchChainAction(84532).then((value) => {
        outcome = value;
      });
      await vi.advanceTimersByTimeAsync(POLL_BUDGET_MS + POLL_MS);
      await settled;
    });
    expect(outcome).toBe(false);
    expect(latest!.switchChainError).toBe('switch-failed');
  });

  it('classifies a never-settling connector by the live chain, not by the timeout', async () => {
    vi.useFakeTimers();
    connectMetamask();
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    setActiveEip1193Provider(providerReportingChain(84532));
    switchControl.impl = () => new Promise(() => {}); // the connector never settles
    let outcome: boolean | undefined;
    await act(async () => {
      const settled = latest!.switchChainAction(84532).then((value) => {
        outcome = value;
      });
      await vi.advanceTimersByTimeAsync(DEADLINE_MS);
      await settled;
    });
    expect(outcome).toBe(true);
    expect(latest!.switchChainError).toBeNull();
    // The deadline timer fired; nothing may leak past the finally-cleanup. The
    // success path also records the chain preference, whose jsdom storage write
    // queues a microtask that fake timers count — flush it before asserting.
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a late rejection handled after the deadline already settled', async () => {
    vi.useFakeTimers();
    connectMetamask();
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    setActiveEip1193Provider(providerReportingChain(84532));
    switchControl.impl = () =>
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('late wallet answer')), DEADLINE_MS + 1_000);
      });
    let outcome: boolean | undefined;
    await act(async () => {
      const settled = latest!.switchChainAction(84532).then((value) => {
        outcome = value;
      });
      await vi.advanceTimersByTimeAsync(DEADLINE_MS); // the deadline hands over to the live poll
      await settled;
      await vi.advanceTimersByTimeAsync(1_000); // the late rejection fires; the race keeps it handled
    });
    expect(outcome).toBe(true);
  });
});

describe('AccountCenter session recovery', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_PRIVY_APP_ID', 'test-app');
  });

  it.each([true, false])('retires a stale marker only after ready (server hint: %s)', (server) => {
    if (server) rememberSessionMarker();
    else window.localStorage.setItem('outrun:session', '1');
    privyState.ready = false;
    const tree = () => withProvider(createElement(Capture), server);
    const { rerender } = render(tree());
    expect(latest!.sessionRestoring).toBe(true);
    expect(readSessionMarker()).toBe(true);
    privyState.ready = true;
    rerender(tree());
    expect(latest!.sessionRestoring).toBe(false);
    expect(window.localStorage.getItem('outrun:session')).toBeNull();
    expect(document.cookie).not.toContain('outrun_session=1');
  });

  it('retires a marker if a previously authenticated session expires in this tab', () => {
    privyState.authenticated = true;
    const { rerender } = render(withProvider(createElement(Capture)));
    expect(readSessionMarker()).toBe(true);
    privyState.authenticated = false;
    rerender(withProvider(createElement(Capture)));
    expect(latest!.sessionRestoring).toBe(false);
    expect(readSessionMarker()).toBe(false);
  });

  it.each([false, true])('preserves session markers on SDK error (ready: %s)', (ready) => {
    rememberSessionMarker();
    privyState.ready = ready;
    privyState.error = new Error('offline');
    render(withProvider(createElement(Capture), true));
    expect(latest!.sessionRestoring).toBe(false);
    expect(readSessionMarker()).toBe(true);
  });

  it('does not retire a pending injected link on an anonymous Privy verdict', () => {
    rememberSessionMarker();
    rememberWalletLink('metamask');
    render(withProvider(createElement(Capture), true));
    expect(latest!.sessionRestoring).toBe(true);
    expect(readSessionMarker()).toBe(true);
  });

  it('does not erase a fresh OAuth redirect marker when it replaces an injected link', () => {
    rememberWalletLink('metamask');
    const { rerender } = render(withProvider(createElement(Capture), true));
    window.localStorage.removeItem(WALLET_LINK_KEY);
    rememberSessionMarker();
    rerender(withProvider(createElement(Capture), true));
    expect(readSessionMarker()).toBe(true);
  });

  it('consumes the OAuth landing once so disconnect cannot restore it again', () => {
    window.history.replaceState({}, '', '/?privy_oauth_state=callback');
    rememberSessionMarker();
    const tree = () => withProvider(createElement(Capture), true);
    const { rerender } = render(tree());
    expect(latest!.sessionRestoring).toBe(true);
    expect(readSessionMarker()).toBe(true);
    window.history.replaceState({}, '', '/');
    privyState.authenticated = true;
    rerender(tree());
    expect(latest!.sessionRestoring).toBe(true);
    wagmiState.isConnected = true;
    wagmiState.address = ADDRESS;
    wagmiState.status = 'connected';
    rerender(tree());
    expect(latest!.connected).toBe(true);
    beginDisconnect();
    try {
      forgetSessionMarker();
      wagmiState.isConnected = false;
      wagmiState.address = undefined;
      wagmiState.status = 'disconnected';
      rerender(tree());
      expect(latest!.sessionRestoring).toBe(false);
    } finally {
      endDisconnect();
    }
    privyState.authenticated = false;
    rerender(tree());
    expect(latest!.sessionRestoring).toBe(false);
    expect(readSessionMarker()).toBe(false);
  });

  it.each(['get', 'set'] as const)('publishes the live account when cookie %s throws', (access) => {
    const blocked = () => {
      throw new DOMException('Blocked', 'SecurityError');
    };
    if (access === 'get') vi.spyOn(document, 'cookie', 'get').mockImplementation(blocked);
    else vi.spyOn(document, 'cookie', 'set').mockImplementation(blocked);
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(blocked);
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(blocked);
    connectMetamask();
    render(withProvider(createElement(Capture)));
    expect(latest!.connected).toBe(true);
    expect(latest!.address).toBe(ADDRESS);
  });
});

describe('useAccountCenter anonymous background warm', () => {
  it('does not flip an anonymous visitor into restoring on a transient wagmi reconnect', async () => {
    wagmiState.address = undefined;
    wagmiState.connectorId = undefined;
    wagmiState.isConnected = false;
    wagmiState.status = 'reconnecting';
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    expect(latest!.sessionRestoring).toBe(false);
    expect(latest!.connected).toBe(false);
  });
});
