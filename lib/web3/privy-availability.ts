/**
 * Privy boot availability, kept framework-free so both the account center and the
 * injected restore effect share one verdict and unit tests pin the branches.
 *
 * Why a failed boot needs a first-class state: Privy gates everything it owns
 * (OAuth exchange, embedded wallets), but it must not gate the injected track —
 * MetaMask signs locally and its transport is the wallet's own provider. The SDK
 * reports initialization failures through `usePrivy().error` and never retries
 * within a page lifetime, so a failed boot has to surface as a degraded mode
 * instead of an endless skeleton.
 */

/**
 * Backstop for a boot that settles neither way: the SDK sets `error` on fetch and
 * configuration failures, but a hung transport can leave `ready` false with no
 * error. Past this window the account UI degrades instead of holding the skeleton.
 */
export const PRIVY_BOOT_BUDGET_MS = 15_000;

/** `booting` = still initializing; `unavailable` = Privy cannot serve this page. */
export type PrivyAvailability = 'ready' | 'booting' | 'unavailable';

export type PrivyAvailabilitySignals = {
  configured: boolean;
  ready: boolean;
  failed: boolean;
  bootWindowClosed: boolean;
};

export function resolvePrivyAvailability(signals: PrivyAvailabilitySignals): PrivyAvailability {
  // No app id: the Privy layer is absent by design and must hold nothing back.
  if (!signals.configured) return 'ready';
  if (signals.ready) return 'ready';
  return signals.failed || signals.bootWindowClosed ? 'unavailable' : 'booting';
}
