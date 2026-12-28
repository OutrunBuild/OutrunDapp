import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  resolveAirdropCallerKey,
  resolveAirdropRequestId,
} from '@/lib/airdrop/route';
import { getAirdropConfig } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveAirdropRequestId(request);
  try {
    await enforceAirdropRateLimit(request, 'config', { isWrite: false, requestId });
    const clientIp = resolveAirdropCallerKey(request);
    return airdropJsonResponse(await getAirdropConfig({ requestId, clientIp }), 200, {}, requestId);
  } catch (error) {
    return airdropErrorJson(error, requestId);
  }
}
