// Active-environment chain registry contract tests:
// - active environment chains come from the generated public manifest (testnet: three chains)
// - server resolution resolves RPC templates against an explicit env lookup and fails closed
// - client resolution mirrors the server field mapping with null transports
// - environment aliases map logical governance ids to the active execution chains
import { describe, expect, it } from 'vitest';
import {
  executionChainId,
  resolveClientChain,
  verseExecutionChains,
  verseSwitchChainId,
  type EnvLookup,
  type OutrunChainConfig,
} from '../../../lib/web3/chains';
import { getChainConfig, resolveOutrunChain } from '../../../lib/web3/chains.server';
import {
  activeChainIds,
  activeEnvironment,
  defaultPageChainId,
  hubChainId,
  isActiveChain,
} from '../../../lib/web3/environment';
import { WALLET_CHAINS } from '../../../lib/web3/wallet-chains';

const FULL_ENV = {
  ALCHEMY_KEY_ARB_SEPOLIA: 'alchemy-arb',
  INFURA_KEY_ARB_SEPOLIA: 'infura-arb',
  ALCHEMY_KEY_BASE_SEPOLIA: 'alchemy-base',
  INFURA_KEY_BASE_SEPOLIA: 'infura-base',
  ALCHEMY_KEY_ETHEREUM_SEPOLIA: 'alchemy-eth',
  INFURA_KEY_ETHEREUM_SEPOLIA: 'infura-eth',
  SUBGRAPH_ENDPOINT_ARB_SEPOLIA: 'https://api.thegraph.com/deployments/id/arb',
  SUBGRAPH_ENDPOINT_BASE_SEPOLIA: 'https://api.thegraph.com/deployments/id/base',
  SUBGRAPH_ENDPOINT_ETHEREUM_SEPOLIA: 'https://api.thegraph.com/deployments/id/sep',
};
const RPC_ENV = {
  ALCHEMY_KEY_ARB_SEPOLIA: FULL_ENV.ALCHEMY_KEY_ARB_SEPOLIA,
  INFURA_KEY_ARB_SEPOLIA: FULL_ENV.INFURA_KEY_ARB_SEPOLIA,
  ALCHEMY_KEY_BASE_SEPOLIA: FULL_ENV.ALCHEMY_KEY_BASE_SEPOLIA,
  INFURA_KEY_BASE_SEPOLIA: FULL_ENV.INFURA_KEY_BASE_SEPOLIA,
  ALCHEMY_KEY_ETHEREUM_SEPOLIA: FULL_ENV.ALCHEMY_KEY_ETHEREUM_SEPOLIA,
  INFURA_KEY_ETHEREUM_SEPOLIA: FULL_ENV.INFURA_KEY_ETHEREUM_SEPOLIA,
};

const okConfig = (chainId: number, env: EnvLookup = FULL_ENV): OutrunChainConfig => {
  const r = resolveOutrunChain(chainId, env);
  if (r.status !== 'ok')
    throw new Error(`chain ${chainId} unexpectedly not-configured: ${r.reason}`);
  return r.config;
};

describe('active environment registry', () => {
  it('exposes the testnet manifest chain set, hub and default chain', () => {
    expect(activeEnvironment).toBe('testnet');
    expect([...activeChainIds()].sort((a, b) => a - b)).toEqual([84532, 421614, 11155111]);
    expect(hubChainId()).toBe(11155111);
    expect(defaultPageChainId()).toBe(11155111);
    expect(isActiveChain(1)).toBe(false);
    expect(isActiveChain(11155111)).toBe(true);
  });

  it('resolves the three active testnets as deployed with capabilities', () => {
    const arb = okConfig(421614);
    expect(arb.environment).toBe('testnet');
    expect(arb.viemChain.id).toBe(421614);
    expect(arb.explorer).toBe('https://sepolia.arbiscan.io');
    expect(arb.layerZeroEid).toBe(40231);
    expect(arb.finalityPolicy).toEqual({ safeBlockLag: 24 });
    expect(arb.contracts).toMatchObject({
      status: 'deployed',
      abiVersion: 'v1-rc8',
      deploymentBlock: 342076954,
    });
    expect(Object.keys(arb.contracts.addresses)).toHaveLength(35);
    expect(arb.eip7702TxType).toBe('0x04');
    expect(arb.authorizationPolicy).toBe('chain-specific');
    expect(arb.gasPaymentPolicy).toBe('user-pays-native');
    expect(arb.kernel7702Implementation).toBe('0xd6CEDDe84be40893d153Be9d467CD6aD37875b28');
    expect(arb.kernel7702Codehash).toBe(
      '0xbf56eb9abfca858cf7aef8c86b97b93fe776547de7793b0dc25d801ae26fc9ac',
    );
    expect(arb.rpc).toEqual({
      primary: 'https://arb-sepolia.g.alchemy.com/v2/alchemy-arb',
      fallback: 'https://arbitrum-sepolia.infura.io/v3/infura-arb',
    });
    expect(arb.subgraphEndpoint).toBe('https://api.thegraph.com/deployments/id/arb');
    expect(arb.features).toHaveLength(13);
    expect(arb.capabilities).toContain('write');
    expect(arb.capabilities).toContain('read');

    const sep = okConfig(11155111);
    expect(Object.keys(sep.contracts.addresses)).toHaveLength(41);
    expect(sep.finalityPolicy).toEqual({ safeBlockLag: 12 });
    const base = okConfig(84532);
    expect(Object.keys(base.contracts.addresses)).toHaveLength(39);
    expect(base.finalityPolicy).toEqual({ safeBlockLag: 12 });
  });

  it('names the Ethereum testnet "Ethereum Sepolia" wherever a chain name renders', () => {
    const server = okConfig(11155111);
    expect(server.viemChain.name).toBe('Ethereum Sepolia');
    const client = resolveClientChain(11155111);
    expect(client.status === 'ok' ? client.config.viemChain.name : null).toBe('Ethereum Sepolia');
    expect(WALLET_CHAINS.find((chain) => chain.id === 11155111)?.name).toBe('Ethereum Sepolia');
    expect(WALLET_CHAINS.map((chain) => chain.id).sort((a, b) => a - b)).toEqual([
      84532, 421614, 11155111,
    ]);
  });

  it('does not expose mainnet chains inside the testnet environment (no placeholders)', () => {
    for (const id of [1, 8453, 56]) {
      expect(resolveOutrunChain(id, FULL_ENV).status).toBe('not-configured');
      expect(resolveClientChain(id).status).toBe('not-configured');
      expect(getChainConfig(id).status).toBe('not-configured');
    }
  });
});

describe('ENV placeholder resolution', () => {
  it('fails closed when a deployed chain lacks RPC env', () => {
    const r = resolveOutrunChain(421614, {});
    expect(r.status).toBe('not-configured');
    if (r.status === 'not-configured') {
      expect(r.reason).toContain('ALCHEMY_KEY_ARB_SEPOLIA');
      expect(r.reason).toContain('INFURA_KEY_ARB_SEPOLIA');
    }
  });

  it('nulls only the subgraph endpoint when its env is missing (RPC keeps working)', () => {
    const c = okConfig(84532, RPC_ENV);
    expect(c.rpc?.primary).toBe('https://base-sepolia.g.alchemy.com/v2/alchemy-base');
    expect(c.subgraphEndpoint).toBeNull();
  });

  it('resolves all active chains against the full env', () => {
    for (const id of activeChainIds()) {
      const c = okConfig(id);
      expect(c.rpc?.primary).toMatch(/^https:\/\//);
      expect(c.subgraphEndpoint).toMatch(/^https:\/\/api\.thegraph\.com\//);
    }
  });

  it('unknown chain ids fail closed', () => {
    expect(resolveOutrunChain(31337, FULL_ENV)).toMatchObject({ status: 'not-configured' });
  });
});

// Participation gate semantics: the executable set is the landed set (chains whose subgraph
// holds the verse), never the registration request. The switch target prefers the governance
// chain but must fall back to a chain that actually landed.
describe('verse execution chains', () => {
  it('uses the landed set and prefers the landed governance chain', () => {
    expect(verseExecutionChains(11155111, [421614, 84532, 11155111])).toEqual([
      84532, 421614, 11155111,
    ]);
    expect(verseSwitchChainId(11155111, [421614, 84532, 11155111])).toBe(11155111);
  });

  it('sorts the landed set so the fallback target cannot depend on caller order', () => {
    expect(verseExecutionChains(11155111, [84532, 421614])).toEqual([84532, 421614]);
    expect(verseSwitchChainId(11155111, [84532, 421614])).toBe(84532);
  });

  it('falls back to the first landed chain when the governance chain never landed', () => {
    expect(verseSwitchChainId(11155111, [421614, 84532])).toBe(84532);
  });

  it('maps logical mainnet governance ids through the testnet manifest aliases', () => {
    expect(executionChainId(1)).toBe(11155111);
    expect(executionChainId(8453)).toBe(84532);
    expect(verseExecutionChains(11155111, [8453, 1])).toEqual([84532, 11155111]);
    expect(verseSwitchChainId(11155111, [8453, 1])).toBe(11155111);
  });

  it('maps a mainnet governance id to its testnet twin and dedupes (1 -> Ethereum Sepolia)', () => {
    expect(verseExecutionChains(1, [11155111, 11155111, 84532])).toEqual([84532, 11155111]);
    expect(verseSwitchChainId(1, [11155111, 11155111, 84532])).toBe(11155111);
    expect(verseSwitchChainId(1, [421614, 84532])).toBe(84532);
  });

  it('keeps a mainnet id with no twin in the chain set undeployed-side (56)', () => {
    expect(verseExecutionChains(56, [11155111, 84532])).toEqual([84532, 11155111]);
    expect(verseSwitchChainId(56, [11155111, 84532])).toBe(84532);
  });

  it('keeps the governance chain when the source carries no presence data (sample)', () => {
    expect(verseExecutionChains(1, null)).toEqual([11155111]);
    expect(verseSwitchChainId(1, null)).toBe(11155111);
  });

  it('treats an empty landed set like no data instead of allowing nothing', () => {
    expect(verseExecutionChains(8453, [])).toEqual([84532]);
    expect(verseSwitchChainId(8453, [])).toBe(84532);
  });
});

describe('client-safe resolution mirrors the server field mapping', () => {
  const fields = (config: OutrunChainConfig) =>
    Object.fromEntries(
      Object.entries(config).filter(([key]) => key !== 'rpc' && key !== 'subgraphEndpoint'),
    );

  it('deployed chains carry every server field except the transport', () => {
    const server = okConfig(421614);
    const client = resolveClientChain(421614);
    if (client.status !== 'ok') {
      throw new Error(`client 421614 unexpectedly not-configured: ${client.reason}`);
    }
    expect(fields(client.config)).toEqual(fields(server));
    expect(client.config.rpc).toBeNull();
    expect(client.config.subgraphEndpoint).toBeNull();
  });

  it('unknown chain ids fail closed on the client path too', () => {
    expect(resolveClientChain(12345)).toEqual({
      status: 'not-configured',
      reason: 'chain 12345 not in active testnet environment',
    });
  });
});
