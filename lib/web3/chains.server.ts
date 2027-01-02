// Server-only chain config resolution: the public manifest plus the server manifest's RPC and
// subgraph templates resolved against process.env at runtime. Client code must never import
// this module (the `server-only` marker fails a client build if it does).
import 'server-only';

import {
  MANIFEST_DIGEST as SERVER_MANIFEST_DIGEST,
  SERVER_MANIFEST,
} from '@/environments/active/server';
import { activeEnvironment, manifestDigest, PUBLIC_MANIFEST } from './environment';
import { viemChainForId } from './viem-chains';
import type {
  EnvLookup,
  OutrunChainConfig,
  ResolvedChain,
  ServerChainManifest,
} from './manifest-types';

export type { EnvLookup, OutrunChainConfig, ResolvedChain } from './manifest-types';

const PLACEHOLDER_RE = /\$\{([A-Z][A-Z0-9_]*)\}/g;

function resolveTemplate(template: string, env: EnvLookup): { value: string; missing: string[] } {
  const missing: string[] = [];
  const value = template.replace(PLACEHOLDER_RE, (_whole, name: string) => {
    const v = env[name];
    if (typeof v !== 'string' || v.length === 0) {
      missing.push(name);
      return _whole;
    }
    return v;
  });
  return { value, missing };
}

function serverEntryFor(chainId: number): ServerChainManifest | null {
  return SERVER_MANIFEST.chains[String(chainId)] ?? null;
}

/** Resolve one chain's config against an ENV lookup (pure: pass an explicit env in tests). */
export function resolveOutrunChain(chainId: number, env: EnvLookup = process.env): ResolvedChain {
  const pub = PUBLIC_MANIFEST.chains[String(chainId)];
  const server = serverEntryFor(chainId);
  if (!pub || !server) {
    return {
      status: 'not-configured',
      reason: `chain ${chainId} not in active ${activeEnvironment} environment`,
    };
  }
  const viemChain = viemChainForId(chainId);
  if (!viemChain || viemChain.id !== chainId) {
    return { status: 'not-configured', reason: `unknown viem chainId ${chainId}` };
  }

  // Deployed chains require both RPC endpoints; the subgraph endpoint may stay unprovisioned
  // (Graph queries degrade to not-configured while RPC keeps working).
  const primary = resolveTemplate(server.rpc.primary, env);
  const fallback = resolveTemplate(server.rpc.fallback, env);
  const missing = [...new Set([...primary.missing, ...fallback.missing])];
  if (missing.length > 0) {
    return {
      status: 'not-configured',
      reason: `chain ${chainId} missing RPC env: ${missing.join(', ')}`,
    };
  }
  const subgraph = resolveTemplate(server.subgraphEndpoint, env);

  const config: OutrunChainConfig = {
    chainId: pub.chainId,
    environment: pub.environment,
    viemChain,
    explorer: pub.explorer,
    layerZeroEid: pub.layerZeroEid,
    finalityPolicy: pub.finalityPolicy,
    contracts: {
      status: 'deployed',
      addresses: { ...pub.contracts.addresses },
      abiVersion: pub.contracts.abiVersion,
      deploymentBlock: pub.contracts.deploymentBlock,
      implementationCodehashes: { ...pub.contracts.implementationCodehashes },
    },
    kernel7702Implementation: pub.kernel7702Implementation,
    kernel7702Codehash: pub.kernel7702Codehash,
    nativeUsdFeed: pub.nativeUsdFeed,
    eip7702TxType: pub.eip7702TxType,
    authorizationPolicy: pub.authorizationPolicy,
    gasPaymentPolicy: pub.gasPaymentPolicy,
    rpc: { primary: primary.value, fallback: fallback.value },
    subgraphEndpoint: subgraph.missing.length > 0 ? null : subgraph.value,
    features: pub.features,
    capabilities: pub.capabilities,
    browserRpc: pub.browserRpc,
  };
  return { status: 'ok', config };
}

const resolvedCache = new Map<number, ResolvedChain>();

/** Process-level cached resolution (server startup semantics; tests use resolveOutrunChain). */
export function getChainConfig(chainId: number): ResolvedChain {
  let r = resolvedCache.get(chainId);
  if (!r) {
    r = resolveOutrunChain(chainId);
    if (PUBLIC_MANIFEST.chains[String(chainId)]) resolvedCache.set(chainId, r);
  }
  return r;
}

/** Runtime guard for required server bindings on the active manifest. */
export function resolveRequiredBindings(
  chainId: number,
  env: EnvLookup = process.env,
): { ok: true } | { ok: false; missing: string[] } {
  const server = serverEntryFor(chainId);
  if (!server) return { ok: false, missing: [`chain ${chainId} server manifest`] };
  const missing: string[] = [];
  for (const binding of SERVER_MANIFEST.requiredBindings) {
    if (binding === 'rpc') {
      const primary = resolveTemplate(server.rpc.primary, env);
      const fallback = resolveTemplate(server.rpc.fallback, env);
      missing.push(...primary.missing, ...fallback.missing);
    }
    if (binding === 'subgraph') {
      const subgraph = resolveTemplate(server.subgraphEndpoint, env);
      missing.push(...subgraph.missing);
    }
  }
  const unique = [...new Set(missing)];
  return unique.length === 0 ? { ok: true } : { ok: false, missing: unique };
}

/**
 * Startup assertions: the runtime environment variable (when present) must equal the build-time
 * embedded environment, both active manifests must share one digest, and a mainnet runtime must
 * have every required server binding resolvable (no half-degraded mainnet startup).
 */
export function assertRuntimeEnvironment(env: EnvLookup = process.env): void {
  const provided = env.OUTRUN_ENVIRONMENT?.trim();
  if (provided !== undefined && provided.length > 0 && provided !== activeEnvironment) {
    throw new Error(
      `runtime OUTRUN_ENVIRONMENT=${provided} does not match build environment ${activeEnvironment}`,
    );
  }
  if (manifestDigest !== SERVER_MANIFEST_DIGEST || manifestDigest !== SERVER_MANIFEST.digest) {
    throw new Error('active public/server manifest digest mismatch');
  }
  if (activeEnvironment === 'mainnet') {
    const problems: string[] = [];
    for (const chainId of PUBLIC_MANIFEST.chainIds) {
      const result = resolveRequiredBindings(chainId, env);
      if (!result.ok) problems.push(`chain ${chainId}: ${result.missing.join(', ')}`);
    }
    if (problems.length > 0) {
      throw new Error(`mainnet startup bindings incomplete: ${problems.join('; ')}`);
    }
  }
}
