'use client';

import { useSyncExternalStore } from 'react';

import { isWeb3Configured } from '@/lib/web3/active-provider';
import type { PrivyAvailability } from '@/lib/web3/privy-availability';

import { useWalletIslandStatus } from './wallet-island-loader';

/** Global selector open-state: every Connect entry point opens the same dialog. */
let selectorOpen = false;
const selectorListeners = new Set<() => void>();

function emitSelector(): void {
  selectorListeners.forEach((listener) => listener());
}

export function openWalletSelector(): void {
  selectorOpen = true;
  emitSelector();
}

export function setWalletSelectorOpen(open: boolean): void {
  if (selectorOpen === open) return;
  selectorOpen = open;
  emitSelector();
}

function subscribeSelector(listener: () => void): () => void {
  selectorListeners.add(listener);
  return () => {
    selectorListeners.delete(listener);
  };
}

export function useWalletSelectorOpen(): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore(
    subscribeSelector,
    () => selectorOpen,
    () => false,
  );
  return [open, setWalletSelectorOpen];
}

/** Only an explicit selector request makes the controls busy, never a background warm. */
export function useWalletSelectorPending(availability: PrivyAvailability): boolean {
  const [open] = useWalletSelectorOpen();
  const island = useWalletIslandStatus();
  return (
    isWeb3Configured() &&
    open &&
    island !== 'error' &&
    (island !== 'ready' || availability === 'booting')
  );
}
