import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
} from '@/lib/airdrop/route';
import { getAirdropConfig } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    enforceAirdropRateLimit(request, 'config');
    return airdropJsonResponse(await getAirdropConfig());
  } catch (error) {
    return airdropErrorJson(error);
  }
}
