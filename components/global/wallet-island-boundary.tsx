'use client';

// Post-first-paint wallet island boundary: nothing here mounts Privy/wagmi or touches
// the network during SSR / before first paint. Returning sessions (server cookie or
// client marker) load right after the first frame; anonymous visitors stay on the
// lightweight shell until pointer/focus/touch intent or a click on a connect control warms
// the island chunk.
import { useEffect } from 'react';

import type { Locale } from '@/lib/data/types';
import { hasClientSessionHint } from '@/lib/web3/session-hint';

import { preloadWalletIsland, useWalletIslandComponent } from './wallet-island-loader';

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
    // Anonymous visitors keep the 1.38 MB Privy/wagmi SDK off the initial load: warm the chunk
    // only on explicit connect intent (pointer/focus/touch/click on the Login control).
    return undefined;
  }, [initialSessionHint]);

  return Island ? <Island locale={locale} /> : null;
}
