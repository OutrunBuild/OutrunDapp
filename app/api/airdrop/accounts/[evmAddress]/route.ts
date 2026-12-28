import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
} from '@/lib/airdrop/route';
import { getAirdropAccount } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ evmAddress: string }> },
): Promise<Response> {
  try {
    const { evmAddress } = await params;
    enforceAirdropRateLimit(request, 'account');
    return airdropJsonResponse(await getAirdropAccount(evmAddress));
  } catch (error) {
    return airdropErrorJson(error);
  }
}
