import type { AccountCenter } from '../global/use-account-center'

/** A write can execute: real connected account on a resolved verse. */
export function isExecutionReady(
  center: Pick<AccountCenter, 'source' | 'connected' | 'address'>,
  verseId: string | null,
): boolean {
  return center.source === 'real' && center.connected && center.address != null && verseId != null
}
