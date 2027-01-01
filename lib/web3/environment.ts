// Client-safe view over the generated active environment manifest. This is the only place
// application code learns which environment, chains and capabilities are active; it never
// contains server bindings (RPC templates / subgraph endpoints).

import {
  ACTIVE_ENVIRONMENT,
  MANIFEST_DIGEST,
  PUBLIC_MANIFEST as RAW_PUBLIC_MANIFEST,
} from '@/environments/active/public';
import type { Capability, Environment, PublicManifest } from './manifest-types';

export const PUBLIC_MANIFEST = RAW_PUBLIC_MANIFEST as unknown as PublicManifest;
export const activeEnvironment: Environment = ACTIVE_ENVIRONMENT;
export const manifestDigest: string = MANIFEST_DIGEST;
export const ACTIVE_MANIFEST_DIGEST: string = MANIFEST_DIGEST;

export function activeChainIds(): readonly number[] {
  return PUBLIC_MANIFEST.chainIds;
}

export function hubChainId(): number {
  return PUBLIC_MANIFEST.hubChainId;
}

export function defaultPageChainId(): number {
  return PUBLIC_MANIFEST.defaultPageChainId;
}

/** Wallet-execution chain for a verse governed on `governanceChainId`: environment topology
 *  aliases map logical governance ids to the twin chain when the environment carries one;
 *  testnet ids (and mainnet ids on mainnet) are their own. */
export function executionChainId(governanceChainId: number): number {
  return PUBLIC_MANIFEST.chainAliases[String(governanceChainId)] ?? governanceChainId;
}

export function isActiveChain(chainId: number): boolean {
  return activeChainIds().includes(chainId);
}

export function hasEnvironmentCapability(capability: Capability): boolean {
  return PUBLIC_MANIFEST.capabilities.includes(capability);
}

export function hasChainCapability(chainId: number, capability: Capability): boolean {
  const chain = PUBLIC_MANIFEST.chains[String(chainId)];
  return chain?.capabilities.includes(capability) ?? false;
}

export function browserRpcUrls(chainId: number): readonly string[] {
  return PUBLIC_MANIFEST.chains[String(chainId)]?.browserRpc ?? [];
}

export function browserRpcOrigins(): string[] {
  const origins = new Set<string>();
  for (const chainId of activeChainIds()) {
    for (const url of browserRpcUrls(chainId)) {
      origins.add(new URL(url).origin);
    }
  }
  return [...origins];
}

export function browserGraphOrigins(): readonly string[] {
  return PUBLIC_MANIFEST.browserGraphOrigins;
}

export function registrationValueHeadroom(): { num: bigint; den: bigint } {
  return {
    num: BigInt(PUBLIC_MANIFEST.registrationValueHeadroom.num),
    den: BigInt(PUBLIC_MANIFEST.registrationValueHeadroom.den),
  };
}
