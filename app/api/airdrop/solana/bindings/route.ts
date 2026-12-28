import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  readAirdropJsonBody,
} from '@/lib/airdrop/route';
import { bindAirdropSolana } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    enforceAirdropRateLimit(request, 'solana-bind');
    const body = await readAirdropJsonBody(request);
    return airdropJsonResponse(await bindAirdropSolana(body));
  } catch (error) {
    return airdropErrorJson(error);
  }
}
