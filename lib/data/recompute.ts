// Write-after-write visibility (spec §7, the recompute paragraph): the worker's loopback
// recompute endpoint forces the just-written verse through the structure lane
// (insert-if-missing) and the price lane, so its row and market cap exist before the
// 5-minute lane cadence reaches them.
//
// WIRE CONTRACT (pinned by OutrunBackend/src/recompute.ts):
//   POST http://127.0.0.1:4176/recompute
//   headers: x-recompute-token: <RECOMPUTE_TOKEN>, content-type: application/json
//   body:    { chainId: number, verseId: "<decimal string>" }
// verseId is a uint256 and MUST be a decimal string: JSON.parse rounds any JSON number above
// 2^53 before the handler can validate it, so a number would recompute a different verse (400).
//
// Failure is a `false` result with one log line, never an exception into the write path. The
// endpoint is best-effort by design — when it is down the lanes converge within their cadence.
// Neither the token nor the URL may ever reach the client bundle: this module is server-only and
// the token is read from the process env (no NEXT_PUBLIC_ prefix).
import 'server-only';

const RECOMPUTE_ENDPOINT = 'http://127.0.0.1:4176/recompute';
/** Site-side fixed cap. The worker's own deadline defaults to 10 s and is configurable up to
 *  120 s (RECOMPUTE_TIMEOUT_MS), but the site must not hold a user's post-write refresh hostage
 *  to a slow lane: the refreshed detail page reads Graph/RPC, not the derived index, so waiting
 *  buys nothing. Past this bound the request is abandoned locally; the worker keeps processing
 *  the request it already accepted, and the lanes converge on their cadence either way. */
const RECOMPUTE_TIMEOUT_MS = 2_500;
const DECIMAL_ID = /^\d+$/;

export type RecomputeVerseInput = {
  chainId: number;
  verseId: string;
};

export async function recomputeVerse({ chainId, verseId }: RecomputeVerseInput): Promise<boolean> {
  const token = process.env.RECOMPUTE_TOKEN;
  if (!token) {
    console.warn(
      `[recompute] skipped (RECOMPUTE_TOKEN not configured) chain=${chainId} verse=${verseId}`,
    );
    return false;
  }
  // Guard the wire contract even if a JS caller passes a number: verse ids above 2^53 cannot
  // survive JSON number round-tripping, and the endpoint rejects them with 400 by design.
  if (typeof verseId !== 'string' || !DECIMAL_ID.test(verseId)) {
    console.warn(`[recompute] skipped (verseId is not a decimal string) chain=${chainId}`);
    return false;
  }

  try {
    const response = await fetch(RECOMPUTE_ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-recompute-token': token,
      },
      body: JSON.stringify({ chainId, verseId }),
      cache: 'no-store',
      signal: AbortSignal.timeout(RECOMPUTE_TIMEOUT_MS),
    });
    if (response.status !== 200) {
      // Status only — the response body is not part of the contract and may echo internals.
      console.warn(
        `[recompute] failed status=${response.status} chain=${chainId} verse=${verseId}`,
      );
      return false;
    }
    return true;
  } catch {
    // Network refusal, DNS failure, or the local timeout: the lanes will pick the verse up.
    console.warn(`[recompute] unreachable chain=${chainId} verse=${verseId}`);
    return false;
  }
}
