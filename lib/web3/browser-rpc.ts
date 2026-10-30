// Browser read-channel (decision-log.md 2026-10-31): display-side public RPCs per deployed
// testnet chain — first entry preferred, the rest are failover (viem ranks by latency). The
// MAINNET SWAP edits this table only: key-carrying endpoints must be referer-allowlisted and
// rate-capped, bare public endpoints never reach mainnet. These URLs must never merge into
// OutrunChainConfig.rpc (server path) or any server config. Every origin here must be
// registered in docs/security/csp-origins.json connect-src (the CSP commit follows this one).
import { createPublicClient, fallback, http, type PublicClient } from 'viem';

import { getClientChainConfig } from './chains';

const BROWSER_RPC_ENDPOINTS: Record<number, readonly string[]> = {
  421614: ['https://arbitrum-sepolia-rpc.publicnode.com', 'https://sepolia-rollup.arbitrum.io/rpc'],
  84532: ['https://base-sepolia-rpc.publicnode.com', 'https://sepolia.base.org'],
  97: ['https://bsc-testnet-rpc.publicnode.com', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545'],
};

export function browserReadChainIds(): number[] {
  return Object.keys(BROWSER_RPC_ENDPOINTS).map(Number);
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
      // viem probes the endpoints and ranks by latency/stability
      { rank: true },
    ),
    // same-tick readContract calls aggregate into one multicall3 batch
    batch: { multicall: true },
  });
  clients.set(chainId, client);
  return client;
}
