// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ search: '' }));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => '/',
}));
vi.mock('@/components/global/wallet-island-loader', () => ({
  preloadWalletIsland: vi.fn(async () => ({})),
  useWalletIslandComponent: () => null,
  useWalletIslandStatus: () => 'idle',
  warmWalletIsland: () => undefined,
}));
vi.mock('@/lib/web3/active-provider', () => ({ isWeb3Configured: () => false }));

import { Web3Providers } from '@/components/global/web3-providers';
import {
  REFERRAL_STORAGE_KEY,
  getStoredReferrer,
  storeReferrer,
} from '@/lib/web3/referral-storage';

const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const OTHER = '0x1111111111111111111111111111111111111111';

function renderCapture() {
  return render(createElement(Web3Providers, { locale: 'en', children: null }));
}

describe('ReferralUrlCapture', () => {
  beforeEach(() => {
    window.localStorage.clear();
    nav.search = '';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('resolves ?ref=<CODE> once and stores the checksummed address', async () => {
    nav.search = 'ref=k9x2m7p4';
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ address: ACCOUNT }), { status: 200 }));
    renderCapture();
    await waitFor(() => {
      expect(getStoredReferrer()).toBe(ACCOUNT);
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/referral/resolve/K9X2M7P4',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('keeps first-touch: an already stored referrer is never overwritten', async () => {
    nav.search = 'ref=K9X2M7P4';
    storeReferrer(OTHER as `0x${string}`);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderCapture();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(REFERRAL_STORAGE_KEY)).toBe(OTHER);
  });

  it('ignores address-shaped refs and invalid resolved addresses', async () => {
    nav.search = `ref=${ACCOUNT}`;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderCapture();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getStoredReferrer()).toBeNull();
    cleanup();

    nav.search = 'ref=K9X2M7P4';
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ address: '0x0000000000000000000000000000000000000000' }), {
        status: 200,
      }),
    );
    renderCapture();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getStoredReferrer()).toBeNull();
  });
});
