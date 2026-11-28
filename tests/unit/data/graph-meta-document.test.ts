// getIndexedBlock's freshness-gate document must be a WRAPPED GraphQL query. The bare form
// (`_meta { block { number } }`) is not a valid document — the gateway rejects it at line 1
// column 1 ("Expected {, query, mutation, subscription or fragment", quoting garbage for the
// offending token), so every gate poll failed and every post-write refresh burned its full
// deadline instead of converging in one or two polls.
import { describe, expect, it, vi } from 'vitest';

import { buildGraphRepository } from '../../../lib/data/graph/graph-repository';
import type { GraphPort, GraphResponse } from '../../../lib/data/graph/graph-port';
import { resolveOutrunChain } from '../../../lib/web3/chains';

const seedMock = vi.hoisted(() => ({
  readSeed: vi.fn(() => null),
  writeSeed: vi.fn(),
  deleteSeed: vi.fn(),
  deleteSeedsMatching: vi.fn(),
}));
vi.mock('../../../lib/data/persisted-swr', () => seedMock);

const ENV = {
  ALCHEMY_KEY_ARB_SEPOLIA: 'k',
  INFURA_KEY_ARB_SEPOLIA: 'k',
  ALCHEMY_KEY_BASE_SEPOLIA: 'k',
  INFURA_KEY_BASE_SEPOLIA: 'k',
  ALCHEMY_KEY_BSC_TESTNET: 'k',
  INFURA_KEY_BSC_TESTNET: 'k',
  SUBGRAPH_ENDPOINT_ARB_SEPOLIA: 'https://api.thegraph.com/deployments/id/arb',
  SUBGRAPH_ENDPOINT_BASE_SEPOLIA: 'https://api.thegraph.com/deployments/id/base',
  SUBGRAPH_ENDPOINT_BSC_TESTNET: 'https://api.thegraph.com/deployments/id/bnb',
};

class RecordingPort implements GraphPort {
  endpoint: string | null = null;
  document: string | null = null;

  async query<T>(endpoint: string, document: string): Promise<GraphResponse<T>> {
    this.endpoint = endpoint;
    this.document = document;
    return {
      data: {},
      meta: { block: { number: 56279000, hasIndexingErrors: false } },
    } as GraphResponse<T>;
  }
}

const make = (port: GraphPort) =>
  buildGraphRepository(
    port,
    (chainId) => resolveOutrunChain(chainId, ENV),
    60_000,
    () => 0,
    null,
  );

describe('getIndexedBlock meta document', () => {
  it('sends a wrapped `query` document — the gateway rejects bare selection sets', async () => {
    const port = new RecordingPort();
    const repo = make(port);
    const block = await repo.getIndexedBlock(84532);
    expect(block).toBe(56279000);
    expect(port.endpoint).toBe('https://api.thegraph.com/deployments/id/base');
    expect(port.document).toBe('query { _meta { block { number } } }');
  });
});
