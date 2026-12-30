import { isEvmAddress } from './evm-address';

// First-party marker for an injected (MetaMask) wallet link that must survive refresh.
//
// Why not `wagmi.store`: the Privy wagmi wrapper builds its config with `ssr: true`,
// and @wagmi/core's createConfig ends with `store.setState(getInitialState())` right
// after creating the persisted store. zustand/persist rewrites storage on every
// setState with no hydration guard, so that call overwrites the persisted
// connections with an empty map at config-creation time — before any effect can read
// them and before wagmi's own reconnect can rehydrate. Persisted wagmi connections
// are therefore unusable across loads; a first-party marker is the only durable
// signal. Privy (Google/X) does not need this: its session lives in Privy's storage.
const KEY = 'outrun:wallet-link';

/**
 * First-party session marker: non-sensitive boolean written with the live session and
 * cleared on explicit logout. It lets the server pick the returning-session skeleton
 * before the lazy wallet island loads; the wallet-link marker above covers the injected
 * track, which has no Privy session.
 */
export const SESSION_MARKER_COOKIE = 'outrun_session';
export const SESSION_MARKER_KEY = 'outrun:session';
const ACCOUNT_COOKIE = 'outrun_account';
const SESSION_MARKER_MAX_AGE_S = 60 * 60 * 24 * 30;

export type WalletLink = 'metamask';

function isWalletLink(value: string | null): value is WalletLink {
  return value === 'metamask';
}

export function readWalletLink(): WalletLink | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    return isWalletLink(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function rememberWalletLink(link: WalletLink): void {
  try {
    window.localStorage.setItem(KEY, link);
  } catch {
    // Private mode: the link cannot be restored after refresh; current page still works.
  }
}

/** Clear on intentional disconnect: the next load must not silently re-attach. */
export function forgetWalletLink(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing persisted, nothing to clear.
  }
}

function readCookie(name: string): string | null {
  try {
    if (typeof document === 'undefined') return null;
    for (const entry of document.cookie.split(/;\s*/)) {
      if (entry.startsWith(`${name}=`)) return entry.slice(name.length + 1);
    }
    return null;
  } catch {
    return null;
  }
}

function writeCookie(name: string, value: string, maxAge: number): void {
  try {
    if (typeof document === 'undefined') return;
    document.cookie = `${name}=${value}; path=/; max-age=${maxAge}; samesite=lax; secure`;
  } catch {
    // Private mode: the marker is a best-effort hint; the idempotent restore path still runs.
  }
}

/** Account propagation cookie read (the onchain adapter's account-scoped reads follow it). */
export function readAccountCookie(): string | null {
  return readCookie(ACCOUNT_COOKIE);
}

/** Write the session-scoped account cookie (no max-age) and verify it round-trips. */
export function writeAccountCookie(address: string): boolean {
  try {
    if (typeof document === 'undefined') return false;
    // `secure` on both writes: the address must only travel over HTTPS.
    document.cookie = `${ACCOUNT_COOKIE}=${address}; path=/; samesite=lax; secure`;
  } catch {
    return false;
  }
  return readAccountCookie() === address;
}

/** Clear the account cookie and verify it is gone. */
export function clearAccountCookie(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    document.cookie = `${ACCOUNT_COOKIE}=; path=/; max-age=0; samesite=lax; secure`;
  } catch {
    return false;
  }
  return readAccountCookie() === null;
}

/** Whether a live-wallet hint exists in the first-party marker storage. */
export function readSessionMarker(): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (window.localStorage.getItem(SESSION_MARKER_KEY) === '1') return true;
    }
  } catch {
    // Storage unavailable: fall through to the cookie.
  }
  return readCookie(SESSION_MARKER_COOKIE) === '1';
}

export function rememberSessionMarker(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SESSION_MARKER_KEY, '1');
    }
  } catch {
    // Storage unavailable: the cookie carries the marker alone.
  }
  writeCookie(SESSION_MARKER_COOKIE, '1', SESSION_MARKER_MAX_AGE_S);
}

/** Clear on intentional disconnect/logout so the next load does not promise a session. */
export function forgetSessionMarker(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(SESSION_MARKER_KEY);
    }
  } catch {
    // Nothing persisted, nothing to clear.
  }
  writeCookie(SESSION_MARKER_COOKIE, '', 0);
}

/** Server-side hint from the request cookies: a live marker or an account address cookie. */
export function hasServerSessionHint(cookies: {
  session?: string | null;
  account?: string | null;
}): boolean {
  if (cookies.session === '1') return true;
  return isEvmAddress(cookies.account);
}

/** Client-side hint used by the post-paint loader when the server cookie is absent. */
export function hasClientSessionHint(search?: string): boolean {
  if (typeof window === 'undefined') return false;
  if (readSessionMarker() || readWalletLink() !== null) return true;
  const account = readCookie(ACCOUNT_COOKIE);
  if (isEvmAddress(account)) return true;
  try {
    const query = search ?? window.location.search;
    for (const key of new URLSearchParams(query).keys()) {
      if (key.startsWith('privy_oauth')) return true;
    }
  } catch {
    // Unparsable location: no OAuth callback hint.
  }
  return false;
}
