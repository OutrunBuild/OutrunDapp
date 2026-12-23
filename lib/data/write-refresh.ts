// Post-write server refresh — run by the /api/verse-write-refresh route handler when a
// write with a declared scope confirms (see write-refresh-core.ts for the mechanism).
// Everything on the page that renders server data for that verse — progress meters,
// participant count, thresholds, and any field added later — converges in the caller's
// router.refresh() that follows. A plain fetch route (not a Server Action) so the refresh
// never queues behind an unrelated in-flight action on the same client.
//
// Importing it stays side-effect-free.

import { after } from 'next/server';

import { getGraphRepository } from '@/lib/data/graph/graph-repository';
import { invalidateRankedPages } from '@/lib/data/metrics-repository';
import { getOnchainRepository } from '@/lib/data/repository';
import {
  clearDiscoveryListCache,
  getVerse,
  invalidateVerseConfig,
} from '@/lib/data/onchain-source';

import { orchestrateVerseRefresh, type VerseRefreshInput } from './write-refresh-core';
import { recomputeVerse } from './recompute';

export async function refreshVerseAfterWrite(input: VerseRefreshInput): Promise<void> {
  // The write's own block, receipt only — null when the hash is absent or unreadable.
  const receiptBlock = async (chainId: number, txHash: string | null): Promise<number | null> => {
    if (!txHash) return null;
    const receipt = await getOnchainRepository().getTransactionReceipt(chainId, txHash);
    return receipt.status === 'ok' && receipt.data ? receipt.data.blockNumber : null;
  };
  await orchestrateVerseRefresh(
    {
      getWriteBlock: async (chainId, txHash) => {
        const exact = await receiptBlock(chainId, txHash);
        if (exact != null) return exact;
        // No hash (or receipt unreadable): the finality-lagged head is the best stand-in.
        const block = await getOnchainRepository().getSafeBlockNumber(chainId);
        return block.status === 'ok' ? block.data : null;
      },
      getReceiptBlock: receiptBlock,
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
      // Spec §7 (recompute paragraph): materialise the derived-index row now instead of waiting
      // for the lanes.
      recompute: (chainId, verseId) => recomputeVerse({ chainId, verseId }),
      invalidateRanked: () => invalidateRankedPages(),
      // The stage-only track converges the derived row after this response is sent: the
      // caller's own render must not sit on the subgraph index (see write-refresh-core).
      deferAfterResponse: (task) => {
        try {
          after(task);
        } catch {
          // No request scope to defer into (script/cron): the structure lane still covers the row.
        }
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    input,
  );
}
