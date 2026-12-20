'use server';

// Per-chain registration presence for a Verse. A registration request names a target set
// (`omnichainIds`), but each target only holds the Verse once its own LayerZero delivery has
// executed `registerMemeverse` — the request set is not evidence of landing. The launcher's
// `getMemeverseByVerseId` reverts `InvalidVerseId` until that happens, so a per-chain read is the
// direct presence check (no subgraph indexing lag).
//
// Both readers degrade to an empty answer, never a fabricated verdict: a chain whose RPC is
// unavailable reads as "not registered yet" (the panel keeps waiting rather than claiming
// completion).

import { getPublicClient } from '@/lib/web3/public-client';
import { getChainConfig, REGISTRATION_HUB_CHAIN_ID } from '@/lib/web3/chains';
import { launcherAbi, registrationCenterAbi } from '@/lib/web3/abis';
import type { ChainRegistrationState, HubRegistrationRecord } from '@/lib/data/types';
import { cachedConfig } from './onchain-source';
import type { Hex } from 'viem';

/** Presence of `verseId` on each requested chain, read from that chain's launcher. */
export async function readRegistrationSpread(
  verseId: string,
  chainIds: number[],
): Promise<ChainRegistrationState[]> {
  let id: bigint;
  try {
    id = BigInt(verseId);
  } catch {
    return chainIds.map((chainId) => ({ chainId, registered: false }));
  }
  const normalizedId = id.toString();
  return Promise.all(
    chainIds.map(async (chainId): Promise<ChainRegistrationState> => {
      const resolved = getChainConfig(chainId);
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        return { chainId, registered: false };
      }
      const launcher = resolved.config.contracts.addresses.MemeverseLauncher as Hex | undefined;
      const client = getPublicClient(chainId);
      if (launcher == null || client == null) return { chainId, registered: false };
      // Only a positive landing is cached (30s config tier, dropped by invalidateVerseConfig);
      // a revert/unavailable chain returns null and retries on the next poll, never fabricating
      // a landed verdict.
      const landed = await cachedConfig<true>(
        `verse-stage-${chainId}-registration-${normalizedId}`,
        async () => {
          try {
            // Stage getter (uint8) over the full struct getter: same `_versIdValidate` revert
            // (`InvalidVerseId` when the verse never landed here) with a one-byte return.
            await client.readContract({
              address: launcher,
              abi: launcherAbi,
              functionName: 'getStageByVerseId',
              args: [id],
            });
            return true;
          } catch {
            return null;
          }
        },
      );
      return { chainId, registered: landed === true };
    }),
  );
}

/** Latest hub registration record for a symbol: the uniqueId the hub derived on-chain. */
export async function readHubSymbolRegistration(
  symbol: string,
): Promise<HubRegistrationRecord | null> {
  const resolved = getChainConfig(REGISTRATION_HUB_CHAIN_ID);
  if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null;
  const center = resolved.config.contracts.addresses.MemeverseRegistrationCenter as Hex | undefined;
  const client = getPublicClient(REGISTRATION_HUB_CHAIN_ID);
  if (center == null || client == null) return null;
  try {
    const tuple = (await client.readContract({
      address: center,
      abi: registrationCenterAbi,
      functionName: 'symbolRegistry',
      args: [symbol],
    })) as readonly [bigint, bigint, bigint];
    return {
      uniqueId: tuple[0].toString(),
      endTime: tuple[1].toString(),
      nonce: tuple[2].toString(),
    };
  } catch {
    return null;
  }
}
