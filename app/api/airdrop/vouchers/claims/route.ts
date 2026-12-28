import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  readAirdropJsonBody,
} from '@/lib/airdrop/route';
import { reportVoucherClaim } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    enforceAirdropRateLimit(request, 'voucher-claim');
    const body = await readAirdropJsonBody(request);
    return airdropJsonResponse(await reportVoucherClaim(body));
  } catch (error) {
    return airdropErrorJson(error);
  }
}
