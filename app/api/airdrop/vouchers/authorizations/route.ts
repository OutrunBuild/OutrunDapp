import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  readAirdropJsonBody,
} from '@/lib/airdrop/route';
import { authorizeAirdropVoucher } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    enforceAirdropRateLimit(request, 'voucher-authorize');
    const body = await readAirdropJsonBody(request);
    return airdropJsonResponse(await authorizeAirdropVoucher(body));
  } catch (error) {
    return airdropErrorJson(error);
  }
}
