'use client';

// Submission-time wallet alignment: the page chain is the transaction's chain, and the
// wallet is silently brought onto it the moment a transaction is about to be built. The
// switch is prompt-free for chains the wallet already knows (wallet_switchEthereumChain);
// a refusal or an embedded-track failure resolves false and the caller surfaces the
// wrong-network error line — there is no switch button and no second prompt anywhere.
import { useCallback } from 'react';

import { getActiveEip1193Provider } from '@/lib/web3/active-provider';

import { useAccountCenter } from './use-account-center';
import { handOffAlignedChain } from './write-session';

async function readLiveChainId(provider: NonNullable<ReturnType<typeof getActiveEip1193Provider>>) {
  try {
    const value = await provider.request({ method: 'eth_chainId' });
    return Number.parseInt(String(value), 16);
  } catch {
    return null;
  }
}

/**
 * Align the wallet to `execChain` if it is not already there. Resolves true when the
 * wallet's live chain reads back as `execChain` (already there, or the silent switch
 * confirmed); false means the caller must stop and show the wrong-network error —
 * retrying the submission re-runs the alignment.
 *
 * A confirmed alignment hands its chain to the session build that follows, so one click
 * reads `eth_chainId` once instead of twice.
 */
export function useEnsureExecutionChain() {
  const { switchChainAction } = useAccountCenter();
  return useCallback(
    async (execChain: number): Promise<boolean> => {
      const provider = getActiveEip1193Provider();
      if (!provider) return false;
      if ((await readLiveChainId(provider)) === execChain) {
        handOffAlignedChain(provider, execChain);
        return true;
      }
      if (!(await switchChainAction(execChain))) return false;
      handOffAlignedChain(provider, execChain);
      return true;
    },
    [switchChainAction],
  );
}
