'use server';

// Post-write server refresh — the action the tx center calls when a write with a declared
// scope confirms (see write-refresh-core.ts for the mechanism). Everything on the page that
// renders server data for that verse — progress meters, participant count, thresholds, and
// any field added later — converges in the caller's router.refresh() that follows.
//
// Importing it stays side-effect-free.

import { getGraphRepository } from '@/lib/data/graph/graph-repository';
import { getOnchainRepository } from '@/lib/data/repository';
import {
  clearDiscoveryListCache,
  getVerse,
  invalidateVerseConfig,
} from '@/lib/data/onchain-source';

import { orchestrateVerseRefresh } from './write-refresh-core';

export async function refreshVerseAfterWrite(input: {
  chainId: number;
  verseId: string;
  /** The write's tx hash — gates subgraph freshness on the receipt's own block. */
  txHash?: string;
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
      invalidateVerse: (verseId) => getGraphRepository().invalidateVerse(verseId),
      invalidateLists: (chainId) => {
        getGraphRepository().invalidateLists(chainId);
        clearDiscoveryListCache();
      },
      invalidateVerseConfig,
      primeVerse: (verseId) => getVerse(verseId),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    input,
  );
}
