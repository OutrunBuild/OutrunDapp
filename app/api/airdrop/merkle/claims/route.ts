import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  readAirdropJsonBody,
} from '@/lib/airdrop/route';
import { reportMerkleClaim } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    enforceAirdropRateLimit(request, 'merkle-claim');
    const body = await readAirdropJsonBody(request);
    return airdropJsonResponse(await reportMerkleClaim(body));
  } catch (error) {
    return airdropErrorJson(error);
  }
}
