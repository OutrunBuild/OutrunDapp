import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  resolveAirdropCallerKey,
  resolveAirdropRequestId,
} from '@/lib/airdrop/route';
import { getAirdropAccount } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ evmAddress: string }> },
): Promise<Response> {
  const requestId = resolveAirdropRequestId(request);
  try {
    const { evmAddress } = await params;
    await enforceAirdropRateLimit(request, 'account', { isWrite: false, requestId });
    const clientIp = resolveAirdropCallerKey(request);
    return airdropJsonResponse(
      await getAirdropAccount(evmAddress, { requestId, clientIp }),
      200,
      {},
      requestId,
    );
  } catch (error) {
    return airdropErrorJson(error, requestId);
  }
}
