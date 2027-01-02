import { handleAirdropGet } from '@/lib/airdrop/handler';
import { getCachedAirdropConfig } from '@/lib/airdrop/server';
import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  return handleAirdropGet(request, (ctx) => getCachedAirdropConfig(ctx));
}
