// Chain filter options: the option set is static chain config, availability comes from the same
// resolver the subgraph reader uses. An unindexed chain must stay listed but disabled (brief state.data.index-unavailable),
// never silently blank.
import { describe, expect, it } from 'vitest';

import { toDiscoveryChainOptions } from '../../../lib/data/onchain-source';

describe('toDiscoveryChainOptions', () => {
  it('marks a chain available only when its subgraph endpoint is configured', () => {
    const options = toDiscoveryChainOptions([1, 2, 3], (chainId) =>
      chainId === 2
        ? { status: 'not-configured' as const, reason: 'missing subgraph env' }
        : {
            status: 'ok' as const,
            config: { subgraphEndpoint: chainId === 3 ? null : 'https://subgraph.test' },
          },
    );

    expect(options).toEqual([
      { chainId: 1, available: true },
      { chainId: 2, available: false },
      { chainId: 3, available: false },
    ]);
  });
});
