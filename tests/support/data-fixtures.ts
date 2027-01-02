// Shared fixtures for data-layer unit tests: the graph view builder, result helpers, the
// deployment loader and explicit env provisioning. Provisioning is a called function (never
// an import side effect) so each suite keeps its own process.env timing.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export { graphVerseView, ok, unavailable } from './graph-verse';

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function loadDeployment<T = { contracts: Record<string, `0x${string}`> }>(
  chainId: number,
): T {
  return JSON.parse(
    readFileSync(join(repoRoot, `deployments/testnet/${chainId}.json`), 'utf8'),
  ) as T;
}

export function provisionDataEnv(): void {
  process.env.ALCHEMY_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
  process.env.INFURA_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
  process.env.SUBGRAPH_ENDPOINT_ETHEREUM_SEPOLIA ??= 'http://subgraph.test';
}
