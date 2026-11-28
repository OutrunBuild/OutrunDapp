'use client';

import { useEffect, useState } from 'react';
import { usePrivy } from '@privy-io/react-auth';

import { isWeb3Configured } from '@/lib/web3/active-provider';
import {
  PRIVY_BOOT_BUDGET_MS,
  resolvePrivyAvailability,
  type PrivyAvailability,
} from '@/lib/web3/privy-availability';

/**
 * Live Privy availability. `error` is the SDK's own initialization failure channel
 * (fetch or config errors), so it decides immediately; the boot budget only covers
 * a boot that never settles at all — no retry exists inside the SDK, so waiting
 * longer than that cannot succeed either.
 */
export function usePrivyAvailability(): PrivyAvailability {
  const { ready, error } = usePrivy();
  const failed = error !== null;
  const [bootWindowClosed, setBootWindowClosed] = useState(false);
  useEffect(() => {
    if (ready || failed) return;
    const timer = window.setTimeout(() => setBootWindowClosed(true), PRIVY_BOOT_BUDGET_MS);
    return () => window.clearTimeout(timer);
  }, [ready, failed]);
  return resolvePrivyAvailability({
    configured: isWeb3Configured(),
    ready,
    failed,
    bootWindowClosed,
  });
}
