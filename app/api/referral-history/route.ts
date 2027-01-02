import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';
import { loadReferralHistory } from '@/lib/data/graph/referral-history';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  const params = new URL(request.url).searchParams;
  const address = params.get('address') ?? '';
  const chainRaw = params.get('chain')?.trim();
  const chainId = chainRaw ? Number(chainRaw) : NaN;
  const result = await loadReferralHistory({ address, chainId });
  if (result.status === 'invalid') {
    return Response.json({ error: 'invalid_params' }, { status: 400 });
  }
  if (result.status === 'not-found') {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  if (result.status === 'unavailable') {
    return Response.json({ error: 'unavailable' }, { status: 502 });
  }
  return Response.json(result.data, {
    headers: {
      'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=60',
    },
  });
}
