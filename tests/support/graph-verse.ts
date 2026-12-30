// Shared graph-repository view fixtures for data-layer unit tests. Pure factory: every call
// returns fresh arrays/objects so no test shares mutable state through it.
import type { VerseSummaryView } from '@/lib/data/graph/graph-repository';

export const ok = <T>(data: T) => ({ status: 'ok' as const, data });

export const unavailable = {
  status: 'unavailable' as const,
  reason: 'rpc-error' as const,
  detail: 'test',
};

export function graphVerseView(overrides: Partial<VerseSummaryView> = {}): VerseSummaryView {
  return {
    chainId: 11155111,
    verseId: 1n,
    name: 'Omnichain Verse',
    symbol: 'OCV',
    description: null,
    stage: 'genesis',
    flashGenesis: false,
    uAsset: '0x0000000000000000000000000000000000000uasset',
    memecoin: null,
    pol: null,
    yieldVault: null,
    governor: null,
    incentivizer: null,
    endTime: 1800000000n,
    unlockTime: 1800086400n,
    omnichainIds: [11155111n, 421614n, 84532n],
    communities: [],
    registeredAt: 1790000000n,
    raised: { genesis: 0n, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
    participantCount: 0,
    ...overrides,
  };
}
