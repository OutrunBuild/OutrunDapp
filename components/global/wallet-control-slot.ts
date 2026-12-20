'use client';

import { useSyncExternalStore } from 'react';

/** The header WalletControl slot the wallet island portals the connected account menu into. */
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function setWalletControlSlot(element: HTMLElement | null): void {
  if (slot === element) return;
  slot = element;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWalletControlSlot(): HTMLElement | null {
  return useSyncExternalStore(
    subscribe,
    () => slot,
    () => null,
  );
}
