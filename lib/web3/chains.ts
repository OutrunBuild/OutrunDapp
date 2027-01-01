// Client-safe chain registry for the active deployment environment. Everything here derives
// from the generated public manifest (`environments/active/public.ts`): chain ids, contract
// addresses, capabilities and browser read endpoints. Server RPC / subgraph resolution lives
// in `chains.server.ts` (server-only) so no server binding can enter a client bundle.

import { activeEnvironment, executionChainId, PUBLIC_MANIFEST } from './environment';
import { viemChainForId } from './viem-chains';
import type { OutrunChainConfig, ResolvedChain } from './manifest-types';

export type { EnvLookup, OutrunChainConfig, ResolvedChain } from './manifest-types';
export { executionChainId } from './environment';

/** Chains where a verse can execute locally: the landed set (chains whose subgraph actually
 * holds the verse) when the source carries per-chain presence, otherwise the governance
 * chain's execution twin. The registration request (`omnichainIds`) is not evidence — a target
 * can be requested and never receive the LayerZero delivery. Ascending id order is part of the
 * contract: the switch target below is "the first landed chain", so callers cannot reorder it. */
export function verseExecutionChains(
  governanceChainId: number,
  deployedChainIds: readonly number[] | null,
): number[] {
  const ids =
    deployedChainIds && deployedChainIds.length > 0 ? deployedChainIds : [governanceChainId];
  return [...new Set(ids.map(executionChainId))].sort((a, b) => a - b);
}

/** Network-switch target for a wallet outside the verse's execution set: the governance chain
 * when it actually landed, otherwise the first landed chain (never a registration-only id). */
export function verseSwitchChainId(
  governanceChainId: number,
  deployedChainIds: readonly number[] | null,
): number {
  const chains = verseExecutionChains(governanceChainId, deployedChainIds);
  const governanceChain = executionChainId(governanceChainId);
  return chains.includes(governanceChain) ? governanceChain : chains[0]!;
}

function clientConfigFor(chainId: number): ResolvedChain {
  const chain = PUBLIC_MANIFEST.chains[String(chainId)];
  if (!chain) {
    return {
      status: 'not-configured',
      reason: `chain ${chainId} not in active ${activeEnvironment} environment`,
    };
  }
  const viemChain = viemChainForId(chain.chainId);
  if (!viemChain || viemChain.id !== chain.chainId) {
    return { status: 'not-configured', reason: `unknown viem chainId ${chain.chainId}` };
  }
  const config: OutrunChainConfig = {
    chainId: chain.chainId,
    environment: chain.environment,
    viemChain,
    explorer: chain.explorer,
    layerZeroEid: chain.layerZeroEid,
    finalityPolicy: chain.finalityPolicy,
    contracts: {
      status: 'deployed',
      addresses: { ...chain.contracts.addresses },
      abiVersion: chain.contracts.abiVersion,
      deploymentBlock: chain.contracts.deploymentBlock,
      implementationCodehashes: { ...chain.contracts.implementationCodehashes },
    },
    kernel7702Implementation: chain.kernel7702Implementation,
    kernel7702Codehash: chain.kernel7702Codehash,
    nativeUsdFeed: chain.nativeUsdFeed,
    eip7702TxType: chain.eip7702TxType,
    authorizationPolicy: chain.authorizationPolicy,
    gasPaymentPolicy: chain.gasPaymentPolicy,
    rpc: null,
    subgraphEndpoint: null,
    features: chain.features,
    capabilities: chain.capabilities,
    browserRpc: chain.browserRpc,
  };
  return { status: 'ok', config };
}

/**
 * Client-safe chain resolution (browser-safe): addresses + kernel + viemChain only, no ENV
 * lookup. Wallet-provider reads/sends use this; server RPC stays on
 * resolveOutrunChain/getChainConfig with fail-closed RPC gating.
 */
export function resolveClientChain(chainId: number): ResolvedChain {
  return clientConfigFor(chainId);
}

const clientResolvedCache = new Map<number, ResolvedChain>();

/** Cached client-safe resolution (browser + unit-test safe, no ENV dependence). */
export function getClientChainConfig(chainId: number): ResolvedChain {
  let r = clientResolvedCache.get(chainId);
  if (!r) {
    r = resolveClientChain(chainId);
    if (PUBLIC_MANIFEST.chains[String(chainId)]) clientResolvedCache.set(chainId, r);
  }
  return r;
}
