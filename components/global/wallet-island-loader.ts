'use client';

import { useSyncExternalStore, type ComponentType } from 'react';

import type { Locale } from '@/lib/data/types';

export type WalletIslandStatus = 'idle' | 'loading' | 'ready' | 'error';

export type WalletIslandComponent = ComponentType<{ locale: Locale }>;

let status: WalletIslandStatus = 'idle';
let loaded: WalletIslandComponent | null = null;
let pending: Promise<{ Web3WalletIsland: WalletIslandComponent }> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

function setStatus(next: WalletIslandStatus): void {
  if (status === next) return;
  status = next;
  emit();
}

/**
 * Load the wallet island chunk once (the module carries Privy/wagmi/React Query and the wallet
 * UI). Intended call sites: session hint after first paint, pointer/focus/touch intent on a
 * connect control, and an explicit connect click. Anonymous visitors do not auto-warm the
 * chunk. A failed load resets so the next intent can retry; the current shell stays usable
 * without it.
 */
export function preloadWalletIsland(): Promise<{ Web3WalletIsland: WalletIslandComponent }> {
  if (pending) return pending;
  setStatus('loading');
  pending = import('./web3-wallet-island')
    .then((module) => {
      loaded = module.Web3WalletIsland;
      setStatus('ready');
      return module;
    })
    .catch((error: unknown) => {
      pending = null;
      setStatus('error');
      throw error;
    });
  return pending;
}

export function warmWalletIsland(): void {
  void preloadWalletIsland().catch(() => undefined);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWalletIslandStatus(): WalletIslandStatus {
  return useSyncExternalStore(
    subscribe,
    () => status,
    () => 'idle',
  );
}

export function useWalletIslandComponent(): WalletIslandComponent | null {
  useSyncExternalStore(
    subscribe,
    () => status,
    () => 'idle',
  );
  return loaded;
}
