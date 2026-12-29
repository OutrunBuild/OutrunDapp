// Browser read-channel: display-side public RPCs per deployed
// testnet chain — first entry preferred, the rest are failover in strict order. The
// MAINNET SWAP edits this table only: key-carrying endpoints must be referer-allowlisted and
// rate-capped, bare public endpoints never reach mainnet. These URLs must never merge into
// OutrunChainConfig.rpc (server path) or any server config. Every origin here must be
// registered in docs/security/csp-origins.json connect-src.
import { createPublicClient, fallback, http, type PublicClient, type Transport } from 'viem';

import { getClientChainConfig } from './chains';
import { ENDPOINT_COOLDOWN_MS, healthGatedTransport, shouldThrow } from './rpc-health';

const BROWSER_RPC_ENDPOINTS: Record<number, readonly string[]> = {
  421614: ['https://arbitrum-sepolia-rpc.publicnode.com', 'https://sepolia-rollup.arbitrum.io/rpc'],
  84532: ['https://base-sepolia-rpc.publicnode.com', 'https://sepolia.base.org'],
  11155111: ['https://ethereum-sepolia-rpc.publicnode.com', 'https://1rpc.io/sepolia'],
};

const DEFAULT_BROWSER_RPC_TIMEOUT_MS = 8_000;

export function browserReadChainIds(): number[] {
  return Object.keys(BROWSER_RPC_ENDPOINTS).map(Number);
}

// Origins of every browser read endpoint, for the CSP registry lock in csp-registry.test.ts: the
// registry carries each of them and no other RPC origin.
export function browserRpcOrigins(): string[] {
  return Object.values(BROWSER_RPC_ENDPOINTS)
    .flat()
    .map((url) => new URL(url).origin);
}

// One chain's endpoints in failover order (empty outside the table), for a caller that must
// address them itself: the wallet e2e serves the forked chain's reads from its fork, so the
// page's wallet-independent reads see the chain its batches execute on.
export function browserRpcUrls(chainId: number): readonly string[] {
  return BROWSER_RPC_ENDPOINTS[chainId] ?? [];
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
  const urls = BROWSER_RPC_ENDPOINTS[chainId];
  if (urls == null) return null;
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
