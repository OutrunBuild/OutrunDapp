// Browser read-channel (decision-log.md 2026-10-31): display-side public RPCs per deployed
// testnet chain — first entry preferred, the rest are failover in strict order. The
// MAINNET SWAP edits this table only: key-carrying endpoints must be referer-allowlisted and
// rate-capped, bare public endpoints never reach mainnet. These URLs must never merge into
// OutrunChainConfig.rpc (server path) or any server config. Every origin here must be
// registered in docs/security/csp-origins.json connect-src.
import { createPublicClient, fallback, http, type PublicClient } from 'viem';

import { getClientChainConfig } from './chains';

const BROWSER_RPC_ENDPOINTS: Record<number, readonly string[]> = {
  421614: ['https://arbitrum-sepolia-rpc.publicnode.com', 'https://sepolia-rollup.arbitrum.io/rpc'],
  84532: ['https://base-sepolia-rpc.publicnode.com', 'https://sepolia.base.org'],
  11155111: ['https://ethereum-sepolia-rpc.publicnode.com', 'https://1rpc.io/sepolia'],
};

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
    transport: fallback(
      urls.map((url) => http(url, { timeout: 8_000 })),
      // Strict order (first entry preferred, later entries failover): a latency rank
      // let a rate-limited endpoint outrank the reliable one and serve the failures.
      { rank: false },
    ),
    // same-tick readContract calls aggregate into one multicall3 batch
    batch: { multicall: true },
  });
  clients.set(chainId, client);
  return client;
}
