'use client';

// Post-first-paint wallet island boundary: nothing here mounts Privy/wagmi or touches
// the network during SSR / before first paint. Returning sessions (server cookie or
// client marker) load right after the first frame; anonymous visitors warm in browser
// idle time and on pointer/focus/touch intent from the Login control.
import { useEffect } from 'react';

import type { Locale } from '@/lib/data/types';
import { hasClientSessionHint } from '@/lib/web3/session-hint';

import { preloadWalletIsland, useWalletIslandComponent } from './wallet-island-loader';

const IDLE_WARM_TIMEOUT_MS = 2_000;
const IDLE_WARM_FALLBACK_MS = 300;

function skipsIdleWarm(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  if (!connection) return false;
  if (connection.saveData === true) return true;
  return connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g';
}

function afterFirstPaint(run: () => void): () => void {
  if (typeof window.requestAnimationFrame === 'function') {
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(run);
    });
    return () => {
      window.cancelAnimationFrame(first);
      if (second) window.cancelAnimationFrame(second);
    };
  }
  const timer = window.setTimeout(run, 0);
  return () => window.clearTimeout(timer);
}

function inIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(run, { timeout: IDLE_WARM_TIMEOUT_MS });
    return () => window.cancelIdleCallback(id);
  }
  const timer = window.setTimeout(run, IDLE_WARM_FALLBACK_MS);
  return () => window.clearTimeout(timer);
}

export function WalletIslandBoundary({
  locale,
  initialSessionHint,
}: {
  locale: Locale;
  initialSessionHint: boolean;
}) {
  const Island = useWalletIslandComponent();

  useEffect(() => {
    const run = (): void => {
      void preloadWalletIsland().catch(() => undefined);
    };
    if (initialSessionHint || hasClientSessionHint()) {
      return afterFirstPaint(run);
    }
    if (skipsIdleWarm()) return undefined;
    return inIdle(run);
  }, [initialSessionHint]);

  return Island ? <Island locale={locale} /> : null;
}
