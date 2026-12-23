// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  forgetSessionMarker,
  forgetWalletLink,
  hasClientSessionHint,
  hasServerSessionHint,
  readSessionMarker,
  readWalletLink,
  rememberSessionMarker,
  rememberWalletLink,
  SESSION_MARKER_COOKIE,
  SESSION_MARKER_KEY,
} from '../../../lib/web3/session-hint';

function clearSessionCookies(): void {
  document.cookie = `${SESSION_MARKER_COOKIE}=; path=/; max-age=0`;
  document.cookie = 'outrun_account=; path=/; max-age=0';
}

beforeEach(() => {
  window.localStorage.clear();
  clearSessionCookies();
  window.history.replaceState({}, '', '/');
});

describe('wallet-link marker (injected session across refresh)', () => {
  it('is absent on a clean browser', () => {
    expect(readWalletLink()).toBeNull();
  });

  it('round-trips the MetaMask link', () => {
    rememberWalletLink('metamask');
    expect(readWalletLink()).toBe('metamask');
  });

  it('clears on intentional disconnect', () => {
    rememberWalletLink('metamask');
    forgetWalletLink();
    expect(readWalletLink()).toBeNull();
  });

  it('ignores unknown or corrupted values', () => {
    window.localStorage.setItem('outrun:wallet-link', 'coinbase');
    expect(readWalletLink()).toBeNull();
    window.localStorage.setItem('outrun:wallet-link', '');
    expect(readWalletLink()).toBeNull();
  });
});

describe('session marker (post-first-paint restore hint)', () => {
  it('is absent on a clean browser', () => {
    expect(readSessionMarker()).toBe(false);
    expect(hasServerSessionHint({})).toBe(false);
    expect(hasClientSessionHint()).toBe(false);
  });

  it('round-trips through localStorage and the non-sensitive cookie', () => {
    rememberSessionMarker();
    expect(window.localStorage.getItem(SESSION_MARKER_KEY)).toBe('1');
    expect(document.cookie).toContain(`${SESSION_MARKER_COOKIE}=1`);
    expect(readSessionMarker()).toBe(true);
    expect(hasServerSessionHint({ session: '1' })).toBe(true);
  });

  it('clears on intentional disconnect/logout', () => {
    rememberSessionMarker();
    forgetSessionMarker();
    expect(readSessionMarker()).toBe(false);
    expect(window.localStorage.getItem(SESSION_MARKER_KEY)).toBeNull();
    expect(hasServerSessionHint({ session: '' })).toBe(false);
  });

  it('accepts a valid account cookie or a privy_oauth callback as a client hint', () => {
    expect(hasServerSessionHint({ account: `0x${'1'.repeat(40)}` })).toBe(true);
    expect(hasServerSessionHint({ account: '0x1' })).toBe(false);
    expect(hasClientSessionHint('?privy_oauth_code=c&privy_oauth_state=s')).toBe(true);
    expect(hasClientSessionHint('?q=privy_oauth_code')).toBe(false);
    document.cookie = 'outrun_account=0x1; path=/';
    expect(hasClientSessionHint()).toBe(false);
    document.cookie = `outrun_account=0x${'1'.repeat(40)}; path=/`;
    expect(hasClientSessionHint()).toBe(true);
  });

  it('treats a wallet-link marker as a client session hint', () => {
    rememberWalletLink('metamask');
    expect(hasClientSessionHint()).toBe(true);
  });
});
