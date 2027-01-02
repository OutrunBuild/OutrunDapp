import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';
import { loadVerseTabData } from '@/lib/data/verse-tab-load';

// Hidden trading-desk panels load through this JSON route instead of a bound Server Action:
// Next dispatches Server Actions one at a time per client, so a slow tab's request queued
// every later click behind it. Fetches are independent here. The payload is the same public
// reads SSR uses; parameters pass the loader's canonical validation (verse id, testnet
// chain, stage/chain binding) before any read runs. A miss answers 404 — the client keeps
// its existing unavailable panel state, never invented data.
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  const params = new URL(request.url).searchParams;
  const chain = params.get('chain');
  const data = await loadVerseTabData(
    {
      verseId: params.get('verseId') ?? '',
      chainId: chain == null ? NaN : Number(chain),
      stage: params.get('stage') ?? undefined,
      locale: params.get('locale') ?? '',
      initialView: params.get('initialView') ?? undefined,
    },
    params.get('tab') ?? '',
  );
  if (!data) return Response.json({ error: 'unavailable' }, { status: 404 });
  return Response.json(data);
}
