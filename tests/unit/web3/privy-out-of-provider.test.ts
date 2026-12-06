// The no-App-ID tree (lib/web3/README.md · 无 App ID 退化) never mounts PrivyProvider, yet
// components there still call the SDK's hooks. That tree stays whole on two SDK behaviours — the
// state hooks answer from the context default, and only useWallets (plus the hook that reaches
// it) warns — so both are pinned against the real SDK: an upgrade that changes either turns this
// red before an unprovisioned preview does. Each probe renders one hook: a shared probe would
// attribute a warning to whichever hook ran first.
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useExportWallet,
  useLogout,
  usePrivy,
  useSign7702Authorization,
  useWallets,
} from '@privy-io/react-auth';

const OUTSIDE_PROVIDER = '`useWallets` was called outside the PrivyProvider component';
const ADDRESS = `0x${'11'.repeat(20)}`;

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

/** Renders the hook once with no provider above it and returns what it handed back. */
function renderAlone<T>(hook: () => T): T {
  let value: T | undefined;
  const Probe = () => {
    value = hook();
    return null;
  };
  renderToString(createElement(Probe));
  return value as T;
}

describe('Privy hooks outside PrivyProvider', () => {
  it('usePrivy answers from the SDK context default, silently', () => {
    const privy = renderAlone(usePrivy);
    expect(privy).toMatchObject({
      ready: false,
      authenticated: false,
      user: null,
      error: null,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('useWallets answers an empty list and warns on every render', () => {
    const first = renderAlone(useWallets);
    renderAlone(useWallets);
    expect(first.wallets).toEqual([]);
    expect(first.ready).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(OUTSIDE_PROVIDER);
  });

  it('useSign7702Authorization warns through useWallets', () => {
    const authorization = renderAlone(useSign7702Authorization);
    expect(typeof authorization.signAuthorization).toBe('function');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(OUTSIDE_PROVIDER);
  });

  it('useLogout and useExportWallet hand back callables, silently', () => {
    expect(typeof renderAlone(useLogout).logout).toBe('function');
    expect(typeof renderAlone(useExportWallet).exportWallet).toBe('function');
    expect(warn).not.toHaveBeenCalled();
  });

  it('SDK actions reached from that tree reject instead of running', async () => {
    const { logout } = renderAlone(useLogout);
    const { exportWallet } = renderAlone(useExportWallet);
    await expect(async () => logout()).rejects.toThrow(/PrivyProvider/);
    await expect(async () => exportWallet({ address: ADDRESS })).rejects.toThrow(/authenticated/);
  });
});
