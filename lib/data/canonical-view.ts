import { hubChainId } from '@/lib/web3/environment';
import type { VerseSummaryView } from '@/lib/data/graph/graph-repository';

/** Canonical view of one verse: the governance chain's (omnichainIds[0]) copy carries the
 *  registration truth (stage/endtime/omnichain ids). Falls back to the first copy when the
 *  governance chain's subgraph has no record of the verse. */
export function canonicalViewOf(group: VerseSummaryView[]): VerseSummaryView {
  const governanceChain = Number(group[0]!.omnichainIds[0] ?? hubChainId());
  return group.find((view) => view.chainId === governanceChain) ?? group[0]!;
}
