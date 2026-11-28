'use server';

// On-demand cross-chain account reads. Genesis settles per chain, and the wallet provider
// only serves the wallet's CURRENT chain — an all-chain personal figure therefore needs the
// server's per-chain RPC access for the sibling legs. This is an explicit client-initiated
// action (never part of the SSR tree), reading exactly the accounts' genesis funds for the
// verse's landed chains, nothing else.

import { getOnchainRepository } from '@/lib/data/repository';
import { getVerseLockedAt, getVerseUnlockedAt } from './onchain-source';

/** Per-chain equivalent genesis funds (uAsset 18-dec base units, string-serialized) for one
 *  account across the verse's landed chains. A chain whose read fails is absent from the map —
 *  the caller degrades that leg to '--', never to a fabricated zero. */
export async function readGenesisFundsByChain(input: {
  verseId: string;
  chains: number[];
  account: string;
}): Promise<Record<string, string>> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(input.account) || !/^\d+$/.test(input.verseId)) return {};
  const rpc = getOnchainRepository();
  const rows = await Promise.all(
    input.chains.map(async (chainId) => ({
      chainId,
      result: await rpc.getAccountGenesisFunds(chainId, BigInt(input.verseId), input.account),
    })),
  );
  const out: Record<string, string> = {};
  for (const { chainId, result } of rows) {
    if (result.status === 'ok') out[String(chainId)] = result.data.toString();
  }
  return out;
}

/** Settlement (Locked) timestamp for the claim center's vesting progress slot: the RPC
 *  ChangeStage event log at head first, subgraph stage-change log fallback (see
 *  onchain-source.getVerseLockedAt). It cross-checks the client's storage-slot vesting clock
 *  (±1h agreement gate) — a null keeps the progress slot hidden, never a fabricated percent. */
export async function readVerseLockedAt(input: {
  chainId: number;
  verseId: string;
}): Promise<number | null> {
  if (!/^\d+$/.test(input.verseId)) return null;
  return getVerseLockedAt(input.chainId, BigInt(input.verseId));
}

/** Unlock (Unlocked) timestamp — the start of the 24-hour liquidity protection window (see
 *  onchain-source.getVerseUnlockedAt). It rides the server's per-chain RPC: the transition can
 *  sit far behind the head, beyond what a credential-free browser RPC serves for log reads. */
export async function readVerseUnlockedAt(input: {
  chainId: number;
  verseId: string;
}): Promise<number | null> {
  if (!/^\d+$/.test(input.verseId)) return null;
  return getVerseUnlockedAt(input.chainId, BigInt(input.verseId));
}

/** Whether the account already claimed its leverage-interest refund on the verse: POLend's
 *  claim flag is private, so the ClaimRefund / CreditRefunded logs are the only on-chain
 *  record (read server-side for the same log-range reason as readVerseUnlockedAt). null = the
 *  read failed; the caller then leaves the leg out rather than arming a batch that could revert
 *  one-shot. */
export async function readInterestRefundClaimed(input: {
  chainId: number;
  verseId: string;
  account: string;
}): Promise<boolean | null> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(input.account) || !/^\d+$/.test(input.verseId)) return null;
  const result = await getOnchainRepository().getInterestRefundClaimed(
    input.chainId,
    BigInt(input.verseId),
    input.account,
  );
  return result.status === 'ok' ? result.data : null;
}
