// Shared graph-repository test harness: RPC/subgraph env table, the hoistable seed mock and
// the buildGraphRepository wrapper every suite used to keep locally. The repository builder
// is passed in by the suite (not imported here) so importing this module never loads the
// repository before a suite's vi.mock factory can see the shared seed mock.
import { vi } from 'vitest';
import type { GraphPort } from '@/lib/data/graph/graph-port';
import { resolveOutrunChain } from '@/lib/web3/chains.server';

export const GRAPH_TEST_ENV = {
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

export const seedMock = {
  readSeed: vi.fn(() => null),
  writeSeed: vi.fn(),
  deleteSeed: vi.fn(),
  deleteSeedsMatching: vi.fn(),
};

type BuildGraphRepository = typeof import('@/lib/data/graph/graph-repository').buildGraphRepository;

export function makeGraphRepo(
  build: BuildGraphRepository,
  port: GraphPort,
  {
    env = GRAPH_TEST_ENV,
    namespace = null,
  }: { env?: Record<string, string | undefined>; namespace?: string | null } = {},
) {
  return build(
    port,
    (chainId) => resolveOutrunChain(chainId, env),
    60_000,
    () => 0,
    namespace,
  );
}
