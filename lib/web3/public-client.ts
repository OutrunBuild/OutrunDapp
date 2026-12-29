// Read-side RPC client (architecture.md §5): request-driven primary -> fallback failover with
// transport-failure cooldown and multicall batching. Wallet-side wiring (Privy/Kernel/Type-4)
// lives elsewhere -- this module must stay free of wallet concerns. Chains that resolve to
// not-configured (or undeployed without RPC) return null; callers map that to the structured
// unavailable state, never to a public RPC.
import 'server-only';

import { createPublicClient, fallback, http, type PublicClient } from 'viem';
import { getChainConfig } from './chains';
import { redactingTransport } from './redact';
import { healthGatedTransport, shouldThrow } from './rpc-health';

/** Re-export the transport wrapper for the tests that pin the redaction contract. */
export { redactingTransport };

const clients = new Map<number, PublicClient>();

export function getPublicClient(chainId: number): PublicClient | null {
  const resolved = getChainConfig(chainId);
  if (resolved.status !== 'ok' || !resolved.config.rpc) return null;
  let client = clients.get(chainId);
  if (!client) {
    client = createPublicClient({
      chain: resolved.config.viemChain,
      transport: redactingTransport(
        fallback(
          [
            healthGatedTransport(http(resolved.config.rpc.primary)),
            http(resolved.config.rpc.fallback),
          ],
          // No background rank probe loop. Requests try the primary first; a transport failure
          // cools it down so later requests go straight to the fallback, and one real request
          // after the cooldown probes the primary (any answer clears the gate). Default+revert
          // shouldThrow keeps application reverts on the endpoint that answered them.
          // retryCount: 0 disables fallback's own default (3) outer retries; without it a
          // request where both endpoints fail would silently repeat both endpoints with backoff.
          { rank: false, shouldThrow, retryCount: 0 },
        ),
      ),
      // readContract calls issued in the same tick aggregate into one multicall3 batch
      batch: { multicall: true },
    });
    clients.set(chainId, client);
  }
  return client;
}
