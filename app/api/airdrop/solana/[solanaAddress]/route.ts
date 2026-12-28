import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  resolveAirdropCallerKey,
  resolveAirdropRequestId,
} from '@/lib/airdrop/route';
import { getAirdropSolanaAccount } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ solanaAddress: string }> },
): Promise<Response> {
  const requestId = resolveAirdropRequestId(request);
  try {
    const { solanaAddress } = await params;
    await enforceAirdropRateLimit(request, 'solana', { isWrite: false, requestId });
    const clientIp = resolveAirdropCallerKey(request);
    return airdropJsonResponse(
      await getAirdropSolanaAccount(solanaAddress, { requestId, clientIp }),
      200,
      {},
      requestId,
    );
  } catch (error) {
    return airdropErrorJson(error, requestId);
  }
}
