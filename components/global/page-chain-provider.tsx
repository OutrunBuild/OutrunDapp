'use client';

// Global page chain: the site's single chain concept. Page data, display and transaction
// targets all follow it; the connected wallet silently tags along (wallet_switchEthereumChain
// is prompt-free for chains the wallet already knows — the user never touches a chain UI).
// Persisted in localStorage so the pick survives navigation and reloads; the verse detail
// page mirrors it into its ?chain= URL (a shared deep link seeds the pick back).
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { usePathname } from 'next/navigation';

import { getActiveEip1193Provider } from '@/lib/web3/active-provider';
import { REGISTRATION_HUB_CHAIN_ID, TESTNET_CHAIN_IDS } from '@/lib/web3/chain-ids';

import { stripZhPrefix } from './routes';
import { useAccountCenter } from './use-account-center';

const PAGE_CHAIN_KEY = 'outrun:page-chain';
// Default = the registration hub: the chain every verse is guaranteed to carry.
const DEFAULT_PAGE_CHAIN = REGISTRATION_HUB_CHAIN_ID;

function isPageChain(chainId: number): boolean {
  return (TESTNET_CHAIN_IDS as readonly number[]).includes(chainId);
}

/** /airdrop has no page-chain scope: its claim chain comes from the Claim API config and the lock. */
function isNoPageChainPath(pathname: string | null): boolean {
  if (pathname === null) return false;
  const path = stripZhPrefix(pathname);
  return path === '/airdrop' || path.startsWith('/airdrop/');
}

function readStoredPageChain(): number {
  try {
    const raw = window.localStorage.getItem(PAGE_CHAIN_KEY);
    const chainId = raw === null ? Number.NaN : Number(raw);
    return isPageChain(chainId) ? chainId : DEFAULT_PAGE_CHAIN;
  } catch {
    return DEFAULT_PAGE_CHAIN;
  }
}

function rememberPageChain(chainId: number): void {
  try {
    window.localStorage.setItem(PAGE_CHAIN_KEY, String(chainId));
  } catch {
    // Private mode: the pick cannot survive the reload; the session still works.
  }
}

export type PageChainContextValue = {
  pageChainId: number;
  setPageChain: (chainId: number) => void;
};

const PageChainContext = createContext<PageChainContextValue | null>(null);

export function PageChainProvider({ children }: { children: ReactNode }) {
  const center = useAccountCenter();
  const pathname = usePathname();
  // Server render carries no storage; hydration adopts the stored pick (default = hub).
  const [pageChainId, setPageChainState] = useState(DEFAULT_PAGE_CHAIN);
  useEffect(() => {
    setPageChainState(readStoredPageChain());
  }, []);

  const setPageChain = useMemo(
    () => (chainId: number) => {
      if (!isPageChain(chainId)) return;
      setPageChainState(chainId);
      rememberPageChain(chainId);
    },
    [],
  );

  // Silent wallet follow: the wallet tags along with the page chain. Best-effort and
  // invisible — a refusal or an embedded-track failure must never block the page;
  // transaction-time alignment (ensureExecutionChain) is the backstop. One attempt per
  // (pick × connection); the probe keeps repeated renders free of redundant switches.
  // switchChainAction rides a ref ON PURPOSE: it is re-created on every wallet-chain
  // change, and a tx-time alignment that moves the wallet to a chain other than the
  // page's (vault writes live on governance) would re-fire this effect mid-flow and
  // yank the wallet back — the exact desync this model exists to kill.
  const { connected, sessionRestoring } = center;
  const followSwitchRef = useRef(center.switchChainAction);
  followSwitchRef.current = center.switchChainAction;
  useEffect(() => {
    if (!connected || sessionRestoring || isNoPageChainPath(pathname)) return;
    const provider = getActiveEip1193Provider();
    if (!provider) return;
    let cancelled = false;
    provider
      .request({ method: 'eth_chainId' })
      .then((value) => {
        if (cancelled) return;
        const live = Number.parseInt(String(value), 16);
        if (live === pageChainId) return;
        void followSwitchRef.current(pageChainId);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pageChainId, pathname, connected, sessionRestoring]);

  const value = useMemo(() => ({ pageChainId, setPageChain }), [pageChainId, setPageChain]);
  return <PageChainContext.Provider value={value}>{children}</PageChainContext.Provider>;
}

/** Read/write the global page chain (PageChainProvider mount required). */
export function usePageChain(): PageChainContextValue {
  const shared = useContext(PageChainContext);
  if (shared === null) {
    throw new Error('outrun: usePageChain requires the PageChainProvider mount (web3-providers)');
  }
  return shared;
}
