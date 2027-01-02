// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { AccountMenu } from '../../components/global/account-menu';
import {
  __resetTxActivityStoreForTest,
  attachTxActivityHash,
  settleTxActivity,
  startTxActivity,
} from '../../components/global/tx-activity';
import { endDisconnect } from '../../lib/web3/disconnect-guard';
import { readSessionMarker, rememberSessionMarker } from '../../lib/web3/session-hint';
import { TX_ACTIVITY_JOURNAL_KEY } from '../../lib/web3/tx-activity-journal';

// Privy/wagmi state: authenticated Google user with an embedded wallet linked.
const hookState = vi.hoisted(() => ({
  user: {
    id: 'did:privy:abc123',
    google: { name: 'Casey', email: 'casey@example.com' },
  } as unknown,
  wallets: [
    { walletClientType: 'privy', connectorType: 'embedded', address: '0x1234abcd5678' },
  ] as unknown[],
  connections: [{ connector: { id: 'io.privy.wallet.0x1234abcd5678' } }] as unknown[],
  disconnectAsync: vi.fn().mockResolvedValue(undefined),
  logout: vi.fn().mockResolvedValue(undefined),
  exportWallet: vi.fn().mockResolvedValue(undefined),
  authenticated: true,
}));

vi.mock('@privy-io/react-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@privy-io/react-auth')>();
  return {
    ...actual,
    usePrivy: () => ({ user: hookState.user, authenticated: hookState.authenticated }),
    useWallets: () => ({ wallets: hookState.wallets }),
    useDisconnect: () => ({ disconnectAsync: hookState.disconnectAsync }),
    useLogout: () => ({ logout: hookState.logout }),
    useExportWallet: () => ({ exportWallet: hookState.exportWallet }),
  };
});

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: '0x1234abcd5678' }),
  useConnections: () => hookState.connections,
  useDisconnect: () => ({ disconnectAsync: hookState.disconnectAsync }),
}));

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  hookState.disconnectAsync.mockReset().mockResolvedValue(undefined);
  hookState.logout.mockReset().mockResolvedValue(undefined);
  hookState.connections = [{ connector: { id: 'io.privy.wallet.0x1234abcd5678' } }] as unknown[];
  hookState.authenticated = true;
  window.localStorage.removeItem('outrun:last-login');
  window.localStorage.removeItem('outrun:wallet-link');
  window.localStorage.removeItem('outrun:session');
  window.localStorage.removeItem(TX_ACTIVITY_JOURNAL_KEY);
  __resetTxActivityStoreForTest();
  document.cookie = 'outrun_session=; path=/; max-age=0';
  endDisconnect();
});

describe('AccountMenu (connected account dropdown)', () => {
  it('trigger shows the login identity, menu opens on click', async () => {
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey' }));
    expect(await screen.findByRole('menuitem', { name: 'Account' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Portfolio' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Disconnect' })).toBeDefined();
  });

  it('Account opens the account dialog with username + full address + export', async () => {
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Account/ }));
    const dialog = await screen.findByRole('dialog');
    // Username section label + name, wallet group, backup button without title.
    expect(dialog.textContent).toContain('Username');
    expect(dialog.textContent).toContain('Casey');
    // X handle renders without the @ prefix.
    expect(dialog.textContent).not.toContain('@');
    const groupsNow = Array.from(
      dialog.querySelectorAll('[data-testid="account-dialog-group"]'),
    ).map((el) => el.getAttribute('data-group'));
    expect(groupsNow).toEqual(['wallet', 'activity', 'backup']);
    expect(screen.getByText('Wallet')).toBeDefined();
    expect(screen.getByText('Recent Activity')).toBeDefined();
    expect(dialog.querySelector('[data-testid="tx-activity-empty"]')).not.toBeNull();
    expect(dialog.querySelector('[data-group="backup"]')!.textContent).not.toContain('Backup');
    // Full address, no truncation, no box.
    expect(dialog.textContent).toContain('0x1234abcd5678');
    expect(dialog.textContent).not.toContain('\u2026');
    const copyBtn = dialog.querySelector('.token-strip__copy');
    expect(copyBtn?.getAttribute('title')).toBe('0x1234abcd5678');
    expect(dialog.textContent).toContain('Export wallet');
  });

  it('menu lists actions left-aligned with no identity header', async () => {
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey' }));
    const menu = await screen.findByTestId('account-menu');
    // No identity header, no username/email in the menu itself ...
    expect(menu.querySelector('[data-testid="account-menu-identity"]')).toBeNull();
    expect(menu.textContent).not.toContain('casey@example.com');
    // ... three left-aligned action rows.
    expect(menu.querySelectorAll('.account-menu__item').length).toBe(3);
  });

  it('action rows carry icons and disconnect is the danger row', async () => {
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey' }));
    const menu = await screen.findByTestId('account-menu');
    // Every action row has an icon.
    for (const name of ['Account', 'Portfolio', 'Disconnect']) {
      const row = await screen.findByRole('menuitem', { name: new RegExp(name) });
      expect(row.querySelector('svg')).not.toBeNull();
    }
    // Disconnect is the danger row.
    const danger = menu.querySelector('[data-tone="danger"]');
    expect(danger).not.toBeNull();
    expect(danger!.textContent).toContain('Disconnect');
  });

  it('X handle renders without the @ prefix', async () => {
    hookState.user = {
      id: 'did:privy:xyz789',
      twitter: { username: 'ralewon', name: 'ralewon' },
    } as unknown;
    render(createElement(AccountMenu, { locale: 'en', display: 'ralewon' }));
    fireEvent.click(screen.getByRole('button', { name: 'ralewon' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Account/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('ralewon');
    expect(dialog.textContent).not.toContain('@ralewon');
    // Restore the Google mock for the remaining tests.
    hookState.user = {
      id: 'did:privy:abc123',
      google: { name: 'Casey', email: 'casey@example.com' },
    } as unknown;
  });

  it('ignores a lingering Privy user once the session is logged out', () => {
    // The user object can outlive the session for a beat; a MetaMask login right
    // after logout must not be labelled with the previous social handle.
    hookState.authenticated = false;
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    const trigger = screen.getByRole('button');
    expect(trigger.getAttribute('aria-label')).not.toContain('Casey');
    expect(trigger.getAttribute('aria-label')).toContain('0x1234');
  });

  it('a MetaMask-only exit skips Privy logout and clears the wallet link', async () => {
    hookState.authenticated = false;
    window.localStorage.setItem('outrun:wallet-link', 'metamask');
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Disconnect/ }));
    await waitFor(() => expect(hookState.disconnectAsync).toHaveBeenCalledTimes(1));
    // No Privy session to revoke: /sessions/logout would return 400.
    expect(hookState.logout).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('outrun:wallet-link')).toBeNull();
  });

  it('Disconnect clears the first-party session marker', async () => {
    rememberSessionMarker();
    expect(readSessionMarker()).toBe(true);
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Disconnect/ }));
    expect(readSessionMarker()).toBe(false);
    expect(window.localStorage.getItem('outrun:session')).toBeNull();
  });

  it('Disconnect calls disconnect + logout', async () => {
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Disconnect/ }));
    expect(hookState.disconnectAsync).toHaveBeenCalledTimes(1);
    expect(hookState.disconnectAsync).toHaveBeenCalledWith({
      connector: { id: 'io.privy.wallet.0x1234abcd5678' },
    });
    await waitFor(() => expect(hookState.logout).toHaveBeenCalledTimes(1));
  });

  it('Disconnect clears the last-login badge so logout exits the social path', async () => {
    window.localStorage.setItem('outrun:last-login', 'x');
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Disconnect/ }));
    expect(window.localStorage.getItem('outrun:last-login')).toBeNull();
  });

  it('Disconnect waits for every live connection before logout', async () => {
    const second = { id: 'io.metamask' };
    hookState.connections = [
      { connector: { id: 'io.privy.wallet.0x1234abcd5678' } },
      { connector: second },
    ] as unknown[];
    const order: string[] = [];
    hookState.disconnectAsync.mockImplementation(() => {
      order.push('disconnect');
      return Promise.resolve(undefined);
    });
    hookState.logout.mockImplementation(() => {
      order.push('logout');
      return Promise.resolve(undefined);
    });
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Disconnect/ }));
    await waitFor(() => expect(hookState.logout).toHaveBeenCalledTimes(1));
    expect(hookState.disconnectAsync).toHaveBeenCalledTimes(2);
    expect(hookState.disconnectAsync).toHaveBeenCalledWith({ connector: second });
    expect(order).toEqual(['disconnect', 'disconnect', 'logout']);
    hookState.connections = [{ connector: { id: 'io.privy.wallet.0x1234abcd5678' } }] as unknown[];
  });

  it('Disconnect keeps the guard when logout rejects (stale session must not re-link)', async () => {
    hookState.logout.mockRejectedValueOnce(new Error('logout down'));
    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Disconnect/ }));
    await waitFor(() => expect(hookState.logout).toHaveBeenCalledTimes(1));
    // The rejection is absorbed, but the Privy session is still live: releasing
    // the guard here would let the auto-link effects attach the old wallet again.
    expect(window.sessionStorage.getItem('outrun:disconnecting')).not.toBeNull();
  });

  it('shows top-bar pending indicator and menu badge when transactions are in flight', async () => {
    const hash = `0x${'ab'.repeat(32)}`;
    const id = startTxActivity({
      account: '0x1234abcd5678',
      chainId: 11155111,
      action: 'swap',
      summary: '100 UUSD',
    });
    attachTxActivityHash(id, hash);

    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    const trigger = screen.getByRole('button', { name: 'Casey · 1 pending' });
    expect(trigger.getAttribute('data-pending')).toBe('true');
    expect(trigger.textContent).toContain('1 Pending');

    fireEvent.click(trigger);
    const accountItem = await screen.findByRole('menuitem', { name: /Account/ });
    expect(accountItem.querySelector('.account-menu__badge')?.textContent).toContain('1');
  });

  it('renders pending, confirmed, and failed transactions and clears only completed items', async () => {
    const hashOk = `0x${'11'.repeat(32)}`;
    const hashFail = `0x${'22'.repeat(32)}`;
    const hashPending = `0x${'33'.repeat(32)}`;

    const okId = startTxActivity({
      account: '0x1234abcd5678',
      chainId: 11155111,
      action: 'mint',
      summary: '50 USDC',
    });
    settleTxActivity(okId, { status: 'confirmed', txHash: hashOk });

    const failId = startTxActivity({
      account: '0x1234abcd5678',
      chainId: 84532,
      action: 'swap',
      summary: '200 UUSD',
    });
    settleTxActivity(failId, {
      status: 'failed',
      txHash: hashFail,
      errorKind: 'reverted',
    });

    const pendingId = startTxActivity({
      account: '0x1234abcd5678',
      chainId: 421614,
      action: 'bridge',
      summary: '75 UUSD',
    });
    attachTxActivityHash(pendingId, hashPending);

    // Unrelated account must not leak into this dialog.
    const otherId = startTxActivity({
      account: '0x9999999999999999999999999999999999999999',
      chainId: 11155111,
      action: 'launch',
      summary: 'Other (OTH)',
    });
    settleTxActivity(otherId, { status: 'confirmed', txHash: hashOk });

    render(createElement(AccountMenu, { locale: 'en', display: 'Casey' }));
    fireEvent.click(screen.getByRole('button', { name: 'Casey · 1 pending' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Account/ }));
    const dialog = await screen.findByRole('dialog');

    expect(dialog.textContent).toContain('Bridge');
    expect(dialog.textContent).toContain('75 UUSD');
    expect(dialog.textContent).toContain('Pending');
    expect(dialog.textContent).toContain('Swap');
    expect(dialog.textContent).toContain('Failed');
    expect(dialog.textContent).toContain('Transaction reverted on-chain. Adjust and retry.');
    expect(dialog.textContent).toContain('Mint');
    expect(dialog.textContent).toContain('Confirmed');
    expect(dialog.textContent).not.toContain('Other (OTH)');

    const links = Array.from(dialog.querySelectorAll('a.tx-hash__value'));
    expect(links.length).toBe(3);

    // Clear removes settled items while preserving the live pending row.
    const clearBtn = screen.getByRole('button', { name: 'Clear completed transactions' });
    fireEvent.click(clearBtn);
    expect(dialog.querySelectorAll('.tx-activity__item').length).toBe(1);
    expect(dialog.textContent).toContain('Bridge');
    expect(dialog.textContent).not.toContain('Mint');
    expect(screen.queryByRole('button', { name: 'Clear completed transactions' })).toBeNull();
  });

  it('renders localized Chinese copy in both top-bar pending state and AccountDialog activity', async () => {
    const id = startTxActivity({
      account: '0x1234abcd5678',
      chainId: 11155111,
      action: 'swap',
      summary: '100 UUSD',
    });
    settleTxActivity(id, { status: 'failed', errorKind: 'gas' });
    startTxActivity({
      account: '0x1234abcd5678',
      chainId: 11155111,
      action: 'stake',
      summary: '500 PEPE',
    });

    render(createElement(AccountMenu, { locale: 'zh', display: 'Casey' }));
    const trigger = screen.getByRole('button', { name: 'Casey · 1 笔进行中' });
    expect(trigger.textContent).toContain('1 笔进行中');

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: /账户/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('最近交易');
    expect(dialog.textContent).toContain('质押');
    expect(dialog.textContent).toContain('进行中');
    expect(dialog.textContent).toContain('兑换');
    expect(dialog.textContent).toContain('失败');
    expect(dialog.textContent).toContain('Gas 余额不足，请补充后重试。');
    expect(dialog.textContent).toContain('清空');
  });
});
