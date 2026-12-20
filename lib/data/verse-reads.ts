'use server';

// Pure server-side reads the Verse page cannot do through the wallet provider: per-chain
// genesis funds for sibling legs, settlement/unlock timestamps and claim records for log-range
// reads, plus the lightweight metadata title lookup. All stay on the existing RPC/Graph
// repositories (never a second data source) and validate ids before touching a chain.

import { getOnchainRepository } from '@/lib/data/repository';
import { getGraphRepository, type VerseSummaryView } from '@/lib/data/graph/graph-repository';
import { CHAIN_IDS, MAINNET_CHAIN_IDS, REGISTRATION_HUB_CHAIN_ID } from '@/lib/web3/chains';
import { getVerseLockedAt, getVerseUnlockedAt } from './onchain-source';

// Same indexed chain set and order as onchain-source's readVerseCopies (TESTNETS): the first
// landed copy's omnichainIds[0] selects the governance chain below.
const TESTNETS = (CHAIN_IDS as readonly number[]).filter(
  (id) => !(MAINNET_CHAIN_IDS as readonly number[]).includes(id),
);

/** Lightweight title read for generateMetadata: the canonical copy's name without loadVerse's
 *  stage/financials/market-cap overlay. Resolves the copy with the same rule as
 *  `getVerse(verseId, undefined)` (governance-chain copy first, else the first landed copy) and
 *  hits the same per-chain Graph detail cache key, so it shares the page's in-flight query and
 *  never adds a second data source or freshness tier. Null for an unknown/unreadable verse. */
export async function readVerseTitle(verseId: string): Promise<string | null> {
  const match = /^(?:verse-)?(\d+)$/i.exec(verseId);
  if (!match) return null;
  const digits = match[1].replace(/^0+(?=\d)/, '');
  const id = BigInt(digits);
  const graph = getGraphRepository();
  const details = await Promise.all(
    TESTNETS.map(async (chainId) => ({
      chainId,
      result: await graph.getVerseDetail(chainId, id),
    })),
  );
  const landed: Array<{ chainId: number; view: VerseSummaryView }> = [];
  for (const entry of details) {
    if (entry.result.status === 'ok' && entry.result.data != null) {
      landed.push({ chainId: entry.chainId, view: entry.result.data });
    }
  }
  if (landed.length === 0) return null;
  const governanceChain = Number(landed[0]!.view.omnichainIds[0] ?? REGISTRATION_HUB_CHAIN_ID);
  const canonical = landed.find((entry) => entry.chainId === governanceChain) ?? landed[0]!;
  return canonical.view.name;
}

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
