/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { assertRuntimeEnvironment, resolveRequiredBindings } from '../../../lib/web3/chains.server';
import {
  ACTIVE_MANIFEST_DIGEST,
  activeEnvironment,
  manifestDigest,
} from '../../../lib/web3/environment';
import {
  deriveActiveManifests,
  loadEnvironmentSources,
  buildNetworkManifest,
} from '../../../scripts/environment-manifest-lib.mjs';

const repo = join(__dirname, '..', '..', '..');

describe('environment identity and runtime guards', () => {
  it('embeds one manifest digest in both generated halves', () => {
    const server = readFileSync(join(repo, 'environments/active/server.ts'), 'utf8');
    const publicSource = readFileSync(join(repo, 'environments/active/public.ts'), 'utf8');
    const digest = (text: string) => /MANIFEST_DIGEST = "([0-9a-f]{64})"/.exec(text)?.[1];
    expect(manifestDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(ACTIVE_MANIFEST_DIGEST).toBe(manifestDigest);
    expect(digest(server)).toBe(manifestDigest);
    expect(digest(publicSource)).toBe(manifestDigest);
  });

  it('accepts an absent runtime OUTRUN_ENVIRONMENT and rejects a mismatched one', () => {
    expect(() => assertRuntimeEnvironment({})).not.toThrow();
    expect(() => assertRuntimeEnvironment({ OUTRUN_ENVIRONMENT: 'testnet' })).not.toThrow();
    expect(() => assertRuntimeEnvironment({ OUTRUN_ENVIRONMENT: 'mainnet' })).toThrow(
      /does not match build environment testnet/,
    );
  });

  it('reports unresolved required bindings without failing closed on testnet degradation', () => {
    expect(resolveRequiredBindings(11155111, {})).toMatchObject({ ok: false });
    expect(resolveRequiredBindings(11155111, {})).toMatchObject({
      missing: expect.arrayContaining(['ALCHEMY_KEY_ETHEREUM_SEPOLIA']),
    });
    expect(
      resolveRequiredBindings(11155111, {
        ALCHEMY_KEY_ETHEREUM_SEPOLIA: 'a',
        INFURA_KEY_ETHEREUM_SEPOLIA: 'i',
      }),
    ).toEqual({ ok: true });
    // Testnet allows half-degraded chains (existing per-chain fail-closed resolution).
    expect(() => assertRuntimeEnvironment({})).not.toThrow();
  });

  it('keeps the public active manifest free of server templates', () => {
    const publicSource = readFileSync(join(repo, 'environments/active/public.ts'), 'utf8');
    expect(publicSource).not.toContain('ALCHEMY_KEY_');
    expect(publicSource).not.toContain('SUBGRAPH_ENDPOINT_');
    expect(publicSource).not.toContain('${');
  });

  it('mainnet fixture derives without leaking testnet chains or origins', () => {
    const base = JSON.parse(readFileSync(join(repo, 'deployments/testnet/11155111.json'), 'utf8'));
    const deployments = [1, 8453, 56].map((chainId) => ({
      ...structuredClone(base),
      chainId,
      environment: 'mainnet',
      rpc: {
        primary: `https://rpc-${chainId}.example/v2/\${ALCHEMY_KEY_MAINNET}`,
        fallback: `https://fb-${chainId}.example/v3/\${INFURA_KEY_MAINNET}`,
      },
      subgraphEndpoint: '${SUBGRAPH_ENDPOINT_MAINNET}',
      browserRpc: [`https://browser-${chainId}.example/v2/\${BROWSER_RPC_MAINNET}`],
      features: base.features.filter((f: string) => f !== 'faucet' && f !== 'airdrop'),
    }));
    const topology = {
      environment: 'mainnet',
      chainIds: [1, 8453, 56],
      hubChainId: 1,
      defaultPageChainId: 1,
      chainAliases: {},
      writableChainIds: [1, 8453, 56],
      capabilities: [],
      requiredBindings: ['rpc', 'subgraph'],
      browserGraphOrigins: [],
      registrationValueHeadroom: { num: '12', den: '10' },
      certification: {
        hubChainIdSource: 'Memeverse mainnet deployment output (test fixture)',
        securityReview: 'independent security review reference (test fixture)',
        gates: {
          layerZeroNativeDrop: { verified: true, evidence: 'EXP-mainnet-1' },
          privyEmbeddedWallet: { verified: true, evidence: 'privy-mainnet-smoke' },
          cspLive: { verified: true, evidence: 'csp-live-mainnet' },
        },
      },
    };
    const payload = deriveActiveManifests(buildNetworkManifest('mainnet', topology, deployments), {
      ALCHEMY_KEY_MAINNET: 'a',
      INFURA_KEY_MAINNET: 'i',
      SUBGRAPH_ENDPOINT_MAINNET: 'https://gateway.thegraph.com/api/x',
      BROWSER_RPC_MAINNET: 'browser-key',
    }) as any;
    expect(payload.publicManifest.chainIds).toEqual([1, 8453, 56]);
    expect(payload.publicManifest.hubChainId).toBe(1);
    expect(payload.publicManifest.capabilities).toEqual([]);
    expect(JSON.stringify(payload.publicManifest)).not.toContain('11155111');
    expect(JSON.stringify(payload.publicManifest)).not.toContain('studio.thegraph.com');
  });

  it('the committed testnet manifest is not mistaken for a mainnet source', () => {
    const sources = loadEnvironmentSources(repo, 'testnet');
    expect(sources.topology.environment).toBe(activeEnvironment);
    expect(buildNetworkManifest('testnet', sources.topology, sources.deployments).environment).toBe(
      'testnet',
    );
  });
});
