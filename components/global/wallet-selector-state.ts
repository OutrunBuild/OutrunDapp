'use client';

import { useSyncExternalStore } from 'react';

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
