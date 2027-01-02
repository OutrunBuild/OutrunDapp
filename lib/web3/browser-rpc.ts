// Browser read-channel: display-side RPC endpoints come from the active public environment
// manifest (`browserRpc`, build-time resolved). First entry preferred, the rest failover in
// strict order. Server RPC templates never merge into this table, and every origin here is
// emitted into the CSP connect-src by proxy.ts from the same manifest.
import { createPublicClient, fallback, http, type PublicClient, type Transport } from 'viem';

import { getClientChainConfig } from './chains';
import {
  activeChainIds,
  browserRpcOrigins as manifestBrowserRpcOrigins,
  browserRpcUrls as manifestBrowserRpcUrls,
} from './environment';
import { ENDPOINT_COOLDOWN_MS, healthGatedTransport, shouldThrow } from './rpc-health';

const DEFAULT_BROWSER_RPC_TIMEOUT_MS = 8_000;

export function browserReadChainIds(): number[] {
  return activeChainIds().filter((chainId) => manifestBrowserRpcUrls(chainId).length > 0);
}

// Origins of every browser read endpoint in the active environment, for CSP assembly/tests.
export function browserRpcOrigins(): string[] {
  return manifestBrowserRpcOrigins();
}

// One chain's endpoints in failover order (empty outside the active manifest), for a caller
// that must address them itself: the wallet e2e serves the forked chain's reads from its fork.
export function browserRpcUrls(chainId: number): readonly string[] {
  return manifestBrowserRpcUrls(chainId);
}

export function buildBrowserRpcTransport(
  urls: readonly string[],
  options: { timeoutMs?: number; cooldownMs?: number } = {},
): Transport {
  const timeoutMs = options.timeoutMs ?? DEFAULT_BROWSER_RPC_TIMEOUT_MS;
  const cooldownMs = options.cooldownMs ?? ENDPOINT_COOLDOWN_MS;
  return fallback(
    urls.map((url) =>
      healthGatedTransport(http(url, { timeout: timeoutMs, retryCount: 0 }), cooldownMs),
    ),
    // Strict order (first entry preferred, later entries failover): a latency rank
    // let a rate-limited endpoint outrank the reliable one and serve the failures.
    // retryCount: 0 disables fallback's default (3) outer retries; otherwise a dual outage
    // repeats both endpoints 4x with backoff instead of one bounded pass.
    { rank: false, shouldThrow, retryCount: 0 },
  );
}

const clients = new Map<number, PublicClient>();

export function getBrowserReadClient(chainId: number): PublicClient | null {
  const urls = manifestBrowserRpcUrls(chainId);
  if (urls.length === 0) return null;
  const existing = clients.get(chainId);
  if (existing) return existing;
  const resolved = getClientChainConfig(chainId);
  if (resolved.status !== 'ok') return null;
  const client = createPublicClient({
    chain: resolved.config.viemChain,
    transport: buildBrowserRpcTransport(urls),
    // same-tick readContract calls aggregate into one multicall3 batch
    batch: { multicall: true },
  });
  clients.set(chainId, client);
  return client;
}
