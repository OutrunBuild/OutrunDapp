// @vitest-environment jsdom
// PageChainProvider contract: the persisted pick adopts on mount (invalid/garbage storage
// falls back to the registration hub), setPageChain validates against the testnet registry,
// and the connected wallet silently follows the page chain (one eth_chainId probe; a move
// is a fire-and-forget switchChainAction, skipped while the session is still restoring).
import { createElement, type ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PageChainProvider, usePageChain } from '../../components/global/page-chain-provider';

const mocks = vi.hoisted(() => ({
  connected: false,
  sessionRestoring: false,
  switchChainAction: vi.fn(async () => true),
  providerRequest: vi.fn(async ({ method }: { method: string }) => {
    if (method !== 'eth_chainId') throw new Error(`unexpected ${method}`);
    return `0x${BigInt(mocks.liveChainId).toString(16)}`;
  }),
  liveChainId: 11155111,
}));

const navigation = vi.hoisted(() => ({ pathname: '/' }));

vi.mock('next/navigation', () => ({
  usePathname: () => navigation.pathname,
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    connected: mocks.connected,
    sessionRestoring: mocks.sessionRestoring,
    switchChainAction: mocks.switchChainAction,
  }),
}));

vi.mock('../../lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: mocks.providerRequest }),
  useActiveEip1193Provider: () => null,
}));

const PICK_KEY = 'outrun:page-chain';

/** Reads the live context value and offers a re-pick button driven by setPageChain. */
let latest: { pageChainId: number; setPageChain: (id: number) => void } | undefined;
function Probe(): ReactElement {
  const value = usePageChain();
  latest = value;
  return createElement(
    'button',
    { type: 'button', onClick: () => value.setPageChain(84532) },
    `chain-${value.pageChainId}`,
  );
}

function renderProvider() {
  return render(
    createElement(
      PageChainProvider,
      null,
      createElement(Probe),
      createElement('button', { type: 'button', onClick: () => latest!.setPageChain(137) }, 'bad'),
    ),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  navigation.pathname = '/';
  mocks.connected = false;
  mocks.sessionRestoring = false;
  mocks.liveChainId = 11155111;
  mocks.switchChainAction.mockClear();
  mocks.providerRequest.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('PageChainProvider persisted pick', () => {
  it('adopts the stored pick after mount', async () => {
    window.localStorage.setItem(PICK_KEY, '84532');
    renderProvider();

    // The mount effect runs inside render's act: the storage pick replaces the hub default.
    expect(screen.getByText('chain-84532')).toBeTruthy();
  });

  it('falls back to the hub when the stored value is not a testnet chain', async () => {
    window.localStorage.setItem(PICK_KEY, '137');
    renderProvider();
    await act(async () => {});
    expect(screen.getByText('chain-11155111')).toBeTruthy();
    expect(window.localStorage.getItem(PICK_KEY)).toBe('137');
  });

  it('persists a valid pick and ignores an id outside the testnet registry', async () => {
    renderProvider();
    await act(async () => {});

    fireEvent.click(screen.getByText('chain-11155111'));
    await act(async () => {});
    expect(screen.getByText('chain-84532')).toBeTruthy();
    expect(window.localStorage.getItem(PICK_KEY)).toBe('84532');

    fireEvent.click(screen.getByText('bad'));
    await act(async () => {});
    expect(screen.getByText('chain-84532')).toBeTruthy();
    expect(window.localStorage.getItem(PICK_KEY)).toBe('84532');
  });
});

describe('PageChainProvider wallet follow', () => {
  it('silently moves a connected wallet onto the page chain', async () => {
    mocks.connected = true;
    mocks.liveChainId = 84532; // the wallet sits on another testnet chain
    renderProvider();
    await act(async () => {});

    await waitFor(() => expect(mocks.switchChainAction).toHaveBeenCalledTimes(1));
    expect(mocks.switchChainAction).toHaveBeenCalledWith(11155111);
  });

  it('skips the probe when the wallet is already on the page chain', async () => {
    mocks.connected = true;
    mocks.liveChainId = 11155111;
    renderProvider();
    await act(async () => {});

    expect(mocks.providerRequest).toHaveBeenCalledTimes(1);
    expect(mocks.switchChainAction).not.toHaveBeenCalled();
  });

  it('holds the follow while the session is still restoring', async () => {
    mocks.connected = true;
    mocks.sessionRestoring = true;
    mocks.liveChainId = 84532;
    renderProvider();
    await act(async () => {});

    expect(mocks.providerRequest).not.toHaveBeenCalled();
    expect(mocks.switchChainAction).not.toHaveBeenCalled();
  });

  it('never follows for a disconnected visitor', async () => {
    mocks.liveChainId = 84532;
    renderProvider();
    await act(async () => {});

    expect(mocks.providerRequest).not.toHaveBeenCalled();
    expect(mocks.switchChainAction).not.toHaveBeenCalled();
  });

  it('skips silent wallet switching on /airdrop while keeping the stored page chain', async () => {
    window.localStorage.setItem(PICK_KEY, '421614');
    mocks.connected = true;
    mocks.liveChainId = 84532;
    navigation.pathname = '/airdrop';
    renderProvider();
    await act(async () => {});

    expect(screen.getByText('chain-421614')).toBeTruthy();
    expect(mocks.providerRequest).not.toHaveBeenCalled();
    expect(mocks.switchChainAction).not.toHaveBeenCalled();
  });
});
