import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';
import { refreshVerseAfterWrite } from '@/lib/data/write-refresh';
import { activeChainIds } from '@/lib/web3/environment';
import { parseVerseIdParam } from '@/lib/web3/verse-id';

// Post-write convergence trigger. Runs the same orchestration the old bound Server Action
// ran, over a plain POST fetch: independent of the per-client Server Action queue, so a
// slow tab read in flight cannot delay invalidation past the write. Parameters are
// validated before any cache is touched (registered chain, canonical verse id, hash shape,
// stage-only enum); the handler itself only ever invalidates/primes public verse caches
// and recomputes that verse's derived row. The client refreshes its route once this
// answers — success or failure alike (the .finally in use-tx-center).
export const dynamic = 'force-dynamic';

// Single-flight per verse: this endpoint is unauthenticated by design (it only ever
// invalidates/primes public caches and recomputes a derived row from chain/graph reads),
// so repeated POSTs must not amplify into repeated gate polls + cache drops + recompute
// fan-outs. Concurrent triggers for the same verse share one run; a short cooldown after
// it settles absorbs duplicate deliveries (double-tap writes, retry storms).
const REFRESH_COOLDOWN_MS = 5_000;
const MAX_RUNS = 512;
const runs = new Map<string, { run: Promise<void>; settledAt: number }>();

/** Keep the map bounded with O(1) typical work: only evict when a new key would exceed the cap,
 *  dropping the oldest settled entry (in-flight entries are never dropped, so duplicate POSTs
 *  still coalesce). Returns false when the map is full of in-flight entries so the caller skips
 *  caching the overflow run instead of exceeding the cap. Expired entries need no eager sweep —
 *  hits treat them as absent and the entry is overwritten when that verse runs again. */
function pruneRuns(): boolean {
  if (runs.size < MAX_RUNS) return true;
  for (const [key, entry] of runs) {
    if (entry.settledAt === 0) continue;
    runs.delete(key);
    return true;
  }
  return false;
}

async function runRefreshOnce(key: string, input: Parameters<typeof refreshVerseAfterWrite>[0]) {
  const nowMs = Date.now();
  const hit = runs.get(key);
  if (hit && (hit.settledAt === 0 || nowMs - hit.settledAt < REFRESH_COOLDOWN_MS)) {
    await hit.run;
    return true;
  }
  const track = runs.has(key) || pruneRuns();
  const run = refreshVerseAfterWrite(input).finally(() => {
    if (!track) return;
    const current = runs.get(key);
    if (current?.run === run) current.settledAt = Date.now();
  });
  if (track) {
    runs.delete(key);
    runs.set(key, { run, settledAt: 0 });
  }
  await run;
  return false;
}

const TX_HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;

function badRequest(message: string) {
  return Response.json({ error: message }, { status: 400 });
}

export async function POST(request: Request) {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest('invalid json');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return badRequest('invalid body');
  }
  const record = body as Record<string, unknown>;
  const digits = parseVerseIdParam(record.verseId);
  if (digits == null) return badRequest('invalid verseId');
  const verseId = digits.replace(/^0+(?=\d)/, '');
  const { chainId, txHash, stageOnly } = record;
  if (typeof chainId !== 'number' || !activeChainIds().includes(chainId)) {
    return badRequest('invalid chainId');
  }
  if (txHash != null && (typeof txHash !== 'string' || !TX_HASH_PATTERN.test(txHash))) {
    return badRequest('invalid txHash');
  }
  if (stageOnly != null && stageOnly !== 'locked' && stageOnly !== 'refund') {
    return badRequest('invalid stageOnly');
  }
  const coalesced = await runRefreshOnce(`${chainId}:${verseId}`, {
    chainId,
    verseId,
    ...(typeof txHash === 'string' ? { txHash } : {}),
    ...(stageOnly === 'locked' || stageOnly === 'refund' ? { stageOnly } : {}),
  });
  return Response.json({ ok: true, ...(coalesced ? { coalesced: true } : {}) });
}
