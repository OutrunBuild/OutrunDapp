// Read-side RPC client (architecture.md §5): request-driven primary -> fallback failover and
// multicall batching. Wallet-side wiring (Privy/Kernel/Type-4) lives elsewhere -- this module must stay
// free of wallet concerns. Chains that resolve to not-configured (or undeployed without RPC)
// return null; callers map that to the structured unavailable state, never to a public RPC.
import 'server-only';

import {
  createPublicClient,
  ExecutionRevertedError,
  fallback,
  http,
  shouldThrow as viemShouldThrow,
  type PublicClient,
} from 'viem';
import { getChainConfig } from './chains';
import { redactingTransport } from './redact';

/** Re-export the transport wrapper for the tests that pin the redaction contract. */
export { redactingTransport };

const clients = new Map<number, PublicClient>();

/** Application reverts are valid chain answers, not endpoint failures: keep viem's default
 *  shouldThrow and also catch revert shapes that carry code 3 or a bare revert message. */
function shouldThrow(error: Error): boolean {
  if (viemShouldThrow(error)) return true;
  if (ExecutionRevertedError.nodeMessage.test(error.message)) return true;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'number' && code === ExecutionRevertedError.code;
}

export function getPublicClient(chainId: number): PublicClient | null {
  const resolved = getChainConfig(chainId);
  if (resolved.status !== 'ok' || !resolved.config.rpc) return null;
  let client = clients.get(chainId);
  if (!client) {
    client = createPublicClient({
      chain: resolved.config.viemChain,
      transport: redactingTransport(
        fallback(
          [http(resolved.config.rpc.primary), http(resolved.config.rpc.fallback)],
          // Request-driven strict order only: no background rank probe loop. Each request tries
          // primary first, fails over for that request on a network/timeout error, and the next
          // request retries primary so a recovered primary is used again. Default+revert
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
