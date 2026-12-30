// On-demand data for one hidden trading-desk panel. Shared by the route handler
// (app/api/verse-tab) — the only caller now: panels render on the client from this payload,
// so a slow tab can no longer serialize behind another tab's request in the Server Action
// queue. Validation and the getter fan-out are the ones the old bound action used: canonical
// id, testnet chain, locked/unlocked stage that must match the loaded verse, and only the
// selected panel's extra reads join the trade/POL round. Every field is a plain JSON value.

import {
  getAssetUsdPrice,
  getGovernanceState,
  getPendingProtocolFees,
  getPolPosition,
  getStaking,
  getVerseForPage,
  getVerseTrade,
  type GovernanceState,
  type Locale,
  type PendingProtocolFees,
  type PolPosition,
  type Staking,
  type Verse,
  type VerseTrade,
} from '@/lib/data/site-data';

import { TESTNET_CHAIN_IDS } from '@/lib/web3/chains';
import { parseVerseIdParam } from '@/lib/web3/verse-id';

export type VerseTabKey = 'liquidity' | 'pol' | 'vault' | 'dao' | 'claim';

const TAB_KEYS: readonly VerseTabKey[] = ['liquidity', 'pol', 'vault', 'dao', 'claim'];

export type VerseTabData = {
  tab: VerseTabKey;
  locale: Locale;
  verseIdParam: string;
  verse: Verse;
  trade: VerseTrade;
  polPosition: PolPosition | null;
  staking: Staking | null;
  governance: GovernanceState | null;
  pendingProtocolFees: PendingProtocolFees | null;
  uAssetUsd: number | null;
  initialView?: 'withdraw';
};

type VerseTabRequest = {
  verseId: string;
  chainId: number;
  stage?: 'locked' | 'unlocked';
  locale: Locale;
  initialView?: 'withdraw';
};

export function parseVerseTabRequest(value: unknown): VerseTabRequest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const digits = parseVerseIdParam(record.verseId);
  if (digits == null) return null;
  const verseId = digits.replace(/^0+(?=\d)/, '');
  const { chainId, stage } = record;
  if (typeof chainId !== 'number' || !(TESTNET_CHAIN_IDS as readonly number[]).includes(chainId))
    return null;
  if (stage !== undefined && stage !== 'locked' && stage !== 'unlocked') return null;
  if (record.locale !== 'en' && record.locale !== 'zh') return null;
  let initialView: 'withdraw' | undefined;
  if (record.initialView !== undefined) {
    if (record.initialView !== 'withdraw') return null;
    initialView = record.initialView;
  }
  return { verseId, chainId, stage, locale: record.locale, initialView };
}

export async function loadVerseTabData(input: unknown, tab: unknown): Promise<VerseTabData | null> {
  if (typeof tab !== 'string' || !(TAB_KEYS as readonly string[]).includes(tab)) return null;
  const parsed = parseVerseTabRequest(input);
  if (!parsed) return null;
  const { verseId, chainId, locale, initialView } = parsed;
  const key = tab as VerseTabKey;
  try {
    const verse = await getVerseForPage(verseId, chainId);
    if (!verse) return null;
    if (verse.stage !== 'locked' && verse.stage !== 'unlocked') return null;
    // A degraded lookup can fall back to another landed copy. Never mix that copy (or a
    // newly unlocked desk) with the page's original chain and stage.
    if (verse.chainId !== chainId || (parsed.stage != null && verse.stage !== parsed.stage))
      return null;
    const [trade, polPosition, staking, governance, pendingProtocolFees, uAssetUsd] =
      await Promise.all([
        getVerseTrade(verse.id, chainId, verse, { includeCandles: false }),
        getPolPosition(verse.id, chainId, verse),
        key === 'vault' ? getStaking(verse.id, chainId, verse) : null,
        key === 'dao' ? getGovernanceState(verse.id, chainId, verse) : null,
        key === 'claim' ? getPendingProtocolFees(verse.id, chainId, verse) : null,
        // The panel builder owns the USD sample (liquidity/pol/vault/claim legs); DAO has
        // no USD leg and must not pay the read.
        key === 'dao' ? null : getAssetUsdPrice(verse.raiseAsset),
      ]);
    if (!trade) return null;
    return {
      tab: key,
      locale,
      verseIdParam: verse.id,
      verse,
      trade,
      polPosition,
      staking,
      governance,
      pendingProtocolFees,
      uAssetUsd,
      initialView,
    };
  } catch {
    return null;
  }
}
