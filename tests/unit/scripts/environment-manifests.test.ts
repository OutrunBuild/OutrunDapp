/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildNetworkManifest,
  deriveActiveManifests,
  loadEnvironmentSources,
  stableStringify,
  validateNetworkManifest,
  validateNetworkPublicProjection,
} from '../../../scripts/environment-manifest-lib.mjs';

const repo = join(__dirname, '..', '..', '..');

function testnetSources() {
  return loadEnvironmentSources(repo, 'testnet');
}

function mainnetDeployments() {
  const base = JSON.parse(readFileSync(join(repo, 'deployments/testnet/11155111.json'), 'utf8'));
  return [1, 8453, 56].map((chainId) => ({
    ...structuredClone(base),
    chainId,
    environment: 'mainnet',
    features: base.features.filter((f: string) => f !== 'faucet' && f !== 'airdrop'),
    explorer: `https://explorer-${chainId}.example`,
    layerZeroEid: 30000 + chainId,
    rpc: {
      primary: `https://rpc-${chainId}.example/v2/\${ALCHEMY_KEY_MAINNET}`,
      fallback: `https://fb-${chainId}.example/v3/\${INFURA_KEY_MAINNET}`,
    },
    subgraphEndpoint: `\${SUBGRAPH_ENDPOINT_MAINNET}`,
    browserRpc: [`https://browser-${chainId}.example/v2/\${BROWSER_RPC_MAINNET}`],
  }));
}

function mainnetTopology(overrides: Record<string, unknown> = {}) {
  return {
    environment: 'mainnet' as const,
    chainIds: [1, 8453, 56],
    hubChainId: 1,
    defaultPageChainId: 1,
    chainAliases: {},
    writableChainIds: [1, 8453, 56],
    capabilities: [],
    requiredBindings: ['rpc', 'subgraph'],
    browserGraphOrigins: [],
    registrationValueHeadroom: { num: '11', den: '10' },
    certification: {
      hubChainIdSource: 'Memeverse mainnet deployment output (test fixture)',
      securityReview: 'independent security review reference (test fixture)',
      gates: {
        layerZeroNativeDrop: { verified: true, evidence: 'EXP-mainnet-1' },
        privyEmbeddedWallet: { verified: true, evidence: 'privy-mainnet-smoke' },
        cspLive: { verified: true, evidence: 'csp-live-mainnet' },
      },
    },
    ...overrides,
  };
}

describe('environment manifests', () => {
  it('builds the committed testnet manifest from topology + deployments', () => {
    const sources = testnetSources();
    const built = buildNetworkManifest('testnet', sources.topology, sources.deployments);
    const committed = JSON.parse(
      readFileSync(join(repo, 'environments/testnet/network.json'), 'utf8'),
    );
    expect(built).toEqual(committed);
  });

  it('derives testnet chain capabilities including read + write and preserves legacy features', () => {
    const sources = testnetSources();
    const network = buildNetworkManifest('testnet', sources.topology, sources.deployments);
    for (const chain of Object.values(network.chains) as Array<Record<string, unknown>>) {
      const caps = chain.capabilities as string[];
      expect(caps).toContain('read');
      expect(caps).toContain('write');
      expect(caps).toContain('swap');
      expect(new Set(caps).size).toBe(caps.length);
    }
    expect(network.capabilities).toEqual(['faucet', 'airdrop']);
  });

  it('rejects a manifest whose deployment environment disagrees with the target environment', () => {
    const sources = testnetSources();
    const deployments = structuredClone(sources.deployments);
    deployments[0]!.environment = 'mainnet';
    expect(() => buildNetworkManifest('testnet', sources.topology, deployments)).toThrow(
      /environment/i,
    );
  });

  it('rejects a hub chain outside the chain set', () => {
    const sources = testnetSources();
    expect(() =>
      buildNetworkManifest('testnet', { ...sources.topology, hubChainId: 1 }, sources.deployments),
    ).toThrow(/hubChainId/);
  });

  it('rejects zero addresses', () => {
    const sources = testnetSources();
    const deployments = structuredClone(sources.deployments);
    deployments[0]!.contracts.MemeverseLauncher = '0x0000000000000000000000000000000000000000';
    expect(() => buildNetworkManifest('testnet', sources.topology, deployments)).toThrow(
      /zero address|MemeverseLauncher/i,
    );
  });

  it('rejects unknown capability names', () => {
    const sources = testnetSources();
    const deployments = structuredClone(sources.deployments);
    deployments[0]!.features = [...deployments[0]!.features, 'not-a-capability'];
    expect(() => buildNetworkManifest('testnet', sources.topology, deployments)).toThrow(
      /capabilit/i,
    );
  });

  it('rejects a mainnet manifest unless every chain is certified writable', () => {
    expect(() =>
      buildNetworkManifest(
        'mainnet',
        mainnetTopology({ writableChainIds: [1, 8453] }),
        mainnetDeployments(),
      ),
    ).toThrow(/write/i);
    expect(
      buildNetworkManifest('mainnet', mainnetTopology(), mainnetDeployments()).environment,
    ).toBe('mainnet');
  });

  it('requires mainnet browser RPC endpoints to be build-time templates, never bare public URLs', () => {
    const deployments = mainnetDeployments();
    deployments[0]!.browserRpc = ['https://eth-mainnet.publicnode.com'];
    expect(() => buildNetworkManifest('mainnet', mainnetTopology(), deployments)).toThrow(
      /browser RPC/i,
    );
  });

  it('derives public and server manifests with no server fields in the public half', () => {
    const network = buildNetworkManifest(
      'testnet',
      testnetSources().topology,
      testnetSources().deployments,
    );
    const active = deriveActiveManifests(network, {}) as any as any;
    expect(active.publicManifest.chains['11155111']).toBeDefined();
    const pub = JSON.stringify(active.publicManifest);
    expect(pub).not.toContain('ALCHEMY_KEY_');
    expect(pub).not.toContain('SUBGRAPH_ENDPOINT_');
    expect(pub).not.toContain('subgraphEndpoint');
    expect(pub).not.toContain('${');
    expect(active.serverManifest.chains['11155111'].rpc.primary).toContain('${ALCHEMY_KEY_');
    expect(active.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(active.publicManifest.digest).toBe(active.digest);
    expect(active.serverManifest.digest).toBe(active.digest);
  });

  it('resolves browser RPC templates from the environment lookup for mainnet', () => {
    const network = buildNetworkManifest('mainnet', mainnetTopology(), mainnetDeployments());
    const active = deriveActiveManifests(network, {
      ALCHEMY_KEY_MAINNET: 'alchemy-key',
      INFURA_KEY_MAINNET: 'infura-key',
      SUBGRAPH_ENDPOINT_MAINNET: 'https://gateway.thegraph.com/api/x',
      BROWSER_RPC_MAINNET: 'browser-key',
    }) as any;
    expect(active.publicManifest.chains['1'].browserRpc).toEqual([
      'https://browser-1.example/v2/browser-key',
    ]);
    expect(() => deriveActiveManifests(network, {})).toThrow(/BROWSER_RPC_MAINNET/);
  });

  it('fails mainnet derivation when a required server binding cannot resolve', () => {
    const network = buildNetworkManifest('mainnet', mainnetTopology(), mainnetDeployments());
    expect(() =>
      deriveActiveManifests(
        network,
        {
          ALCHEMY_KEY_MAINNET: 'alchemy-key',
          INFURA_KEY_MAINNET: 'infura-key',
          SUBGRAPH_ENDPOINT_MAINNET: 'https://gateway.thegraph.com/api/x',
          BROWSER_RPC_MAINNET: 'browser-key',
        },
        { requireMainnetBindings: true },
      ),
    ).not.toThrow();
    const strictNetwork = structuredClone(network);
    (strictNetwork.chains as Record<string, any>)['1'].server.rpc.primary =
      'https://rpc-1.example/v2/${MISSING_KEY}';
    expect(() =>
      deriveActiveManifests(
        strictNetwork,
        {
          ALCHEMY_KEY_MAINNET: 'alchemy-key',
          INFURA_KEY_MAINNET: 'infura-key',
          SUBGRAPH_ENDPOINT_MAINNET: 'https://gateway.thegraph.com/api/x',
          BROWSER_RPC_MAINNET: 'browser-key',
        },
        { requireMainnetBindings: true },
      ),
    ).toThrow(/MISSING_KEY/);
  });

  it('keeps server templates raw so runtime resolves bindings (testnet allows unprovisioned subgraph)', () => {
    const network = buildNetworkManifest(
      'testnet',
      testnetSources().topology,
      testnetSources().deployments,
    );
    const active = deriveActiveManifests(network, {}) as any as any;
    expect(active.serverManifest.chains['11155111'].subgraphEndpoint).toContain(
      '${SUBGRAPH_ENDPOINT_',
    );
    expect(active.serverManifest.chains['11155111'].rpc.primary).toContain('${ALCHEMY_KEY_');
  });

  it('validates committed network.json against its topology and deployments', () => {
    const sources = testnetSources();
    const network = buildNetworkManifest('testnet', sources.topology, sources.deployments);
    expect(() => validateNetworkManifest('testnet', network, sources)).not.toThrow();
    const broken = structuredClone(network);
    broken.chainIds = [421614, 84532];
    expect(() => validateNetworkManifest('testnet', broken, sources)).toThrow();
  });

  it('refuses mainnet publication without every certification gate verified', () => {
    const missing = structuredClone(mainnetTopology() as any);
    delete missing.certification;
    expect(() => buildNetworkManifest('mainnet', missing, mainnetDeployments())).toThrow(
      /certification block/,
    );

    for (const gate of ['layerZeroNativeDrop', 'privyEmbeddedWallet', 'cspLive']) {
      const bad = structuredClone(mainnetTopology() as any);
      bad.certification.gates[gate] = { verified: false, evidence: '' };
      expect(() => buildNetworkManifest('mainnet', bad, mainnetDeployments())).toThrow(
        new RegExp(`certification gate ${gate}`),
      );
    }

    const noHubSource = structuredClone(mainnetTopology() as any);
    noHubSource.certification.hubChainIdSource = '';
    expect(() => buildNetworkManifest('mainnet', noHubSource, mainnetDeployments())).toThrow(
      /hubChainIdSource/,
    );
  });

  it('refuses mainnet publication without explicit headroom and with testnet-only features', () => {
    const noHeadroom = structuredClone(mainnetTopology() as any);
    delete noHeadroom.registrationValueHeadroom;
    expect(() => buildNetworkManifest('mainnet', noHeadroom, mainnetDeployments())).toThrow(
      /registrationValueHeadroom/,
    );

    const withFaucet = mainnetDeployments();
    withFaucet[0]!.features = [...withFaucet[0]!.features, 'faucet'];
    expect(() => buildNetworkManifest('mainnet', mainnetTopology(), withFaucet)).toThrow(
      /testnet-only feature: faucet/,
    );

    expect(() =>
      buildNetworkManifest(
        'mainnet',
        mainnetTopology({ capabilities: ['airdrop'] }),
        mainnetDeployments(),
      ),
    ).toThrow(/testnet-only capability: airdrop/);
  });

  it('rejects a public projection carrying server fields or missing server bindings', () => {
    const sources = testnetSources();
    const network = buildNetworkManifest('testnet', sources.topology, sources.deployments);
    expect(validateNetworkPublicProjection(network)).toBe(true);
    const leaked = structuredClone(network) as any;
    leaked.chains['11155111'].subgraphEndpoint = 'https://leak.example';
    expect(() => validateNetworkPublicProjection(leaked)).toThrow(
      /public projection carries server fields/,
    );
    const noServer = structuredClone(network) as any;
    delete noServer.chains['11155111'].server;
    expect(() => validateNetworkPublicProjection(noServer)).toThrow(/server bindings section/);
  });

  it('rejects mainnet browser RPC reusing the server RPC variable namespace', () => {
    const deployments = mainnetDeployments();
    deployments[0]!.browserRpc = ['https://browser-1.example/v2/${ALCHEMY_KEY_MAINNET}'];
    expect(() => buildNetworkManifest('mainnet', mainnetTopology(), deployments)).toThrow(
      /BROWSER_RPC_\* namespace/,
    );
    const deployments2 = mainnetDeployments();
    deployments2[0]!.browserRpc = ['https://browser-1.example/v2/${BROWSER_RPC_MAINNET}'];
    const network = buildNetworkManifest('mainnet', mainnetTopology(), deployments2);
    expect(() =>
      deriveActiveManifests(
        network,
        {
          ALCHEMY_KEY_MAINNET: 'shared-secret',
          INFURA_KEY_MAINNET: 'infura-key',
          SUBGRAPH_ENDPOINT_MAINNET: 'https://gateway.thegraph.com/api/x',
          BROWSER_RPC_MAINNET: 'shared-secret',
        },
        { requireMainnetBindings: true },
      ),
    ).toThrow(/must not reuse a server-only RPC credential value/);
  });

  it('rejects empty contracts, empty subgraph endpoints and invalid browser RPC URLs', () => {
    const sources = testnetSources();
    const noContracts = structuredClone(sources.deployments) as any[];
    noContracts[0].contracts = {};
    expect(() => buildNetworkManifest('testnet', sources.topology, noContracts)).toThrow(
      /contracts must not be empty|rejected/,
    );
    const noSubgraph = structuredClone(sources.deployments) as any[];
    noSubgraph[0].subgraphEndpoint = '';
    expect(() => buildNetworkManifest('testnet', sources.topology, noSubgraph)).toThrow(/rejected/);
    const badBrowser = structuredClone(sources.deployments) as any[];
    badBrowser[0].browserRpc = ['not-a-url'];
    expect(() => buildNetworkManifest('testnet', sources.topology, badBrowser)).toThrow(/rejected/);
  });

  it('requires mainnet topology to include both rpc and subgraph bindings', () => {
    expect(() =>
      buildNetworkManifest(
        'mainnet',
        mainnetTopology({ requiredBindings: ['rpc'] }),
        mainnetDeployments(),
      ),
    ).toThrow(/must require the subgraph binding/);
  });

  it('stableStringify is key-order independent', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(
      stableStringify({ a: { c: 3, d: 2 }, b: 1 }),
    );
  });
});
