import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  readAirdropJsonBody,
} from '@/lib/airdrop/route';
import { authorizeAirdropMerkle } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    enforceAirdropRateLimit(request, 'merkle-authorize');
    const body = await readAirdropJsonBody(request);
    return airdropJsonResponse(await authorizeAirdropMerkle(body));
  } catch (error) {
    return airdropErrorJson(error);
  }
}
