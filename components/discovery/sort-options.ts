import type { VerseStage } from '@/lib/data/site-data'

/** Sort options differ per stage: locked includes Unlock Time, unlocked does not */
export const SORT_OPTIONS_BY_STAGE: Record<VerseStage, string[]> = {
  genesis: ['createtime', 'endtime', 'size', 'participants', 'progress'],
  locked: ['createtime', 'unlocktime', 'volume', 'marketcap', 'stakingapr', 'treasury'],
  unlocked: ['createtime', 'volume', 'marketcap', 'stakingapr', 'treasury'],
  refund: [],
}

/** Inbound `?sort=stakingapy` links resolve to the `stakingapr` key. */
const SORT_KEY_ALIASES: Record<string, string> = { stakingapy: 'stakingapr' }

/** Sort normalization: keeps the sort if legal for the target stage, otherwise falls back to
 *  createtime (the only option shared by the three browsing stages, and the universal fallback;
 *  the refund stage's option list is empty). Shared by discovery-page (URL parse side)
 *  and discovery-browser (tab-switch emit side) to prevent drift between the two */
export function legalSortForStage(stage: VerseStage, sort: string) {
  const key = SORT_KEY_ALIASES[sort] ?? sort
  return SORT_OPTIONS_BY_STAGE[stage].includes(key) ? key : 'createtime'
}

export { SUBGRAPH_NATIVE_SORTS, sortVerses } from '@/lib/data/verse-sort'
