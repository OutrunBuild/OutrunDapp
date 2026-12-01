'use server';

// Post-write server refresh — the action the tx center calls when a write with a declared
// scope confirms (see write-refresh-core.ts for the mechanism). Everything on the page that
// renders server data for that verse — progress meters, participant count, thresholds, and
// any field added later — converges in the caller's router.refresh() that follows.
//
// Importing it stays side-effect-free.

import { getGraphRepository } from '@/lib/data/graph/graph-repository';
import { invalidateRankedPages } from '@/lib/data/metrics-repository';
import { getOnchainRepository } from '@/lib/data/repository';
import {
  clearDiscoveryListCache,
  getVerse,
  invalidateVerseConfig,
} from '@/lib/data/onchain-source';

import { orchestrateVerseRefresh } from './write-refresh-core';
import { recomputeVerse } from './recompute';

export async function refreshVerseAfterWrite(input: {
  chainId: number;
  verseId: string;
  /** The write's tx hash — gates subgraph freshness on the receipt's own block. */
  txHash?: string;
  /** Stage-advance write (changeStage): no subgraph-aggregated value moves, so the refresh
   *  gates on the launcher's served stage instead of the subgraph index and skips the graph
   *  tier. The value is the stage the write is expected to have entered (latency hint only —
   *  a misprediction burns the bounded gate; the render always shows the true head read). */
  stageOnly?: 'locked' | 'refund';
}): Promise<void> {
  await orchestrateVerseRefresh(
    {
      getWriteBlock: async (chainId, txHash) => {
        if (txHash) {
          const receipt = await getOnchainRepository().getTransactionReceipt(chainId, txHash);
          if (receipt.status === 'ok' && receipt.data) return receipt.data.blockNumber;
        }
        // No hash (or receipt unreadable): the finality-lagged head is the best stand-in.
        const block = await getOnchainRepository().getSafeBlockNumber(chainId);
        return block.status === 'ok' ? block.data : null;
      },
      getIndexedBlock: (chainId) => getGraphRepository().getIndexedBlock(chainId),
      getStageHead: async (chainId, verseId) => {
        const stage = await getOnchainRepository().getVerseStage(chainId, verseId);
        return stage.status === 'ok' ? stage.data : null;
      },
      invalidateVerse: (verseId) => getGraphRepository().invalidateVerse(verseId),
      invalidateLists: (chainId) => {
        getGraphRepository().invalidateLists(chainId);
        clearDiscoveryListCache();
        // the ranked discovery page has its own 10 s LRU; without this the recomputed row
        // stays invisible until the TTL expires
        invalidateRankedPages();
      },
      invalidateVerseConfig,
      // Prime the write chain's view as well as the governance canonical: the detail page
      // renders the ?chain= view chain, so a spoke write must warm that chain's row too.
      primeVerse: (verseId) => Promise.all([getVerse(verseId), getVerse(verseId, input.chainId)]),
      // Spec §7.4: materialise the derived-index row now instead of waiting for the lanes.
      recompute: (chainId, verseId) => recomputeVerse({ chainId, verseId }),
      invalidateRanked: () => invalidateRankedPages(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    input,
  );
}
