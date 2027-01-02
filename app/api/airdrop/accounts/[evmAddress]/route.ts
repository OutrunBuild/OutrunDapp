import { handleAirdropParamGet } from '@/lib/airdrop/handler';
import { getAirdropAccount } from '@/lib/airdrop/server';
import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ evmAddress: string }> },
): Promise<Response> {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  return handleAirdropParamGet(
    request,
    params,
    (p) => p.evmAddress,
    (evmAddress, ctx) => getAirdropAccount(evmAddress, ctx),
  );
}
