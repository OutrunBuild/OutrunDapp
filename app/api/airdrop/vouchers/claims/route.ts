import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  readAirdropJsonBody,
  resolveAirdropCallerKey,
  resolveAirdropRequestId,
} from '@/lib/airdrop/route';
import { reportVoucherClaim } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const requestId = resolveAirdropRequestId(request);
  try {
    await enforceAirdropRateLimit(request, 'voucher-claim', { isWrite: true, requestId });
    const body = await readAirdropJsonBody(request, requestId);
    const clientIp = resolveAirdropCallerKey(request);
    return airdropJsonResponse(
      await reportVoucherClaim(body, { requestId, clientIp }),
      200,
      {},
      requestId,
    );
  } catch (error) {
    return airdropErrorJson(error, requestId);
  }
}
