import type { Hex } from 'viem'

import { resolveBrowserVerseSession } from '@/lib/web3/execution-reads'

/** Resolve the browser verse session and the swap router address it exposes; null when the
 *  session has no router. Lives outside execution-reads so unit tests mocking that module's
 *  exports still intercept the session read. */
export async function resolveVerseRouterSession(chainId: number, verseId: bigint) {
  const session = await resolveBrowserVerseSession({ chainId, verseId })
  const router = session.contracts.MemeverseSwapRouter as Hex | undefined
  if (!router) return null
  return { session, router }
}
