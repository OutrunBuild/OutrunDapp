// Verse scan heads shared by the portfolio ledger probe (live-balances.ts) and the
// participations scan (participations-zone.tsx). Plain module — no 'use client' — so the
// server component can shape the heads at RSC time and hand them to the client scans as props.
import type { Verse, VerseHead } from '@/lib/data/site-data';
import { executionChainId } from '@/lib/web3/chains';

export type { VerseHead };

/** Scan heads from the chain-scoped verse rows: one head per (verse, chain) row, execChain =
 *  the row's own chain. User ledgers (genesis amounts, vouchers, vault shares) are chain-local
 *  — each launcher holds only its own users' funds — so a verse head pinned to the governance
 *  chain (omnichainIds[0] = the registration hub, not the landed chain) makes the scans read a
 *  zeroed ledger on the hub and never scan the chain holding the funds. Collapsing the rows per
 *  verse id is exactly that pin; keep every row. */
export function verseScanHeads(rows: Verse[]): VerseHead[] {
  return rows.map((verse) => ({
    id: verse.id,
    symbol: verse.symbol,
    name: verse.name,
    stage: verse.stage,
    raiseAsset: verse.raiseAsset,
    endsAt: verse.endsAt,
    unlockAt: verse.unlockTimeAt,
    unlockedAt: verse.unlockedAt,
    execChain: executionChainId(verse.chainId),
  }));
}
