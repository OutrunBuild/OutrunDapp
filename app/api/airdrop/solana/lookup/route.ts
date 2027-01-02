import { handleAirdropPost } from '@/lib/airdrop/handler';
import { lookupAirdropSolanaBinding } from '@/lib/airdrop/server';
import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  return handleAirdropPost(request, (body, ctx) => lookupAirdropSolanaBinding(body, ctx));
}
