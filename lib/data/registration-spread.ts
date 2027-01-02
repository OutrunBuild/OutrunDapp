'use server';

// Per-chain registration presence for a Verse. A registration request names a target set
// (`omnichainIds`), but each target only holds the Verse once its own LayerZero delivery has
// executed `registerMemeverse` — the request set is not evidence of landing. The launcher's
// `getStageByVerseId` reverts `InvalidVerseId` until that happens, so a per-chain read is the
// direct presence check (no subgraph indexing lag).
//
// Both readers degrade to an empty answer, never a fabricated verdict: a chain whose RPC is
// unavailable reads as "not registered yet" (the panel keeps waiting rather than claiming
// completion).

import { getPublicClient } from '@/lib/web3/public-client';
import { getChainConfig } from '@/lib/web3/chains.server';
import { activeChainIds, hubChainId } from '@/lib/web3/environment';
import { parseVerseIdParam } from '@/lib/web3/verse-id';
import { launcherAbi, registrationCenterAbi } from '@/lib/web3/abis';
import type { ChainRegistrationState, HubRegistrationRecord } from '@/lib/data/types';
import { cachedConfig } from './onchain-source';
import type { Hex } from 'viem';

/** Read fan-out bound derived from the supported chain registry (not the testnet list). */
const MAX_SPREAD_READS = activeChainIds().length;

/** Presence of `verseId` on each requested chain, read from that chain's launcher. */
export async function readRegistrationSpread(
  verseId: string,
  chainIds: number[],
): Promise<ChainRegistrationState[]> {
  if (!Array.isArray(chainIds)) return [];
  // Rows stay in caller order (duplicates included — consumers map by position/chainId);
  // the read bound applies to UNIQUE chains, so a dirty subgraph row repeating a target
  // cannot trip it, and chains beyond the bound answer `registered: false` rows instead
  // of voiding the whole spread. Invalid entries drop out individually.
  const valid = chainIds.filter((chainId) => Number.isSafeInteger(chainId) && chainId > 0);
  const unique = [...new Set(valid)];
  const digits = parseVerseIdParam(verseId);
  if (digits == null) return valid.map((chainId) => ({ chainId, registered: false }));
  const id = BigInt(digits);
  const normalizedId = id.toString();
  // Resolve each unique id through the local chain registry BEFORE applying the read bound:
  // an unconfigured/undeployed id must never consume a read slot from a deployed chain.
  const readable = new Set(
    unique
      .filter((chainId) => {
        const resolved = getChainConfig(chainId);
        return (
          resolved.status === 'ok' &&
          resolved.config.contracts.status === 'deployed' &&
          resolved.config.contracts.addresses.MemeverseLauncher != null &&
          getPublicClient(chainId) != null
        );
      })
      .slice(0, MAX_SPREAD_READS),
  );
  return Promise.all(
    valid.map(async (chainId): Promise<ChainRegistrationState> => {
      if (!readable.has(chainId)) return { chainId, registered: false };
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
  // RegistrationCenter accepts 1–31 UTF-8 bytes, not 31 Unicode code points.
  if (
    typeof symbol !== 'string' ||
    symbol.length === 0 ||
    symbol.length > 31 ||
    new TextEncoder().encode(symbol).length > 31
  )
    return null;
  const resolved = getChainConfig(hubChainId());
  if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null;
  const center = resolved.config.contracts.addresses.MemeverseRegistrationCenter as Hex | undefined;
  const client = getPublicClient(hubChainId());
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
