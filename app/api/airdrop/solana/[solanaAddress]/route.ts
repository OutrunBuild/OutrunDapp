import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
} from '@/lib/airdrop/route';
import { getAirdropSolanaAccount } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ solanaAddress: string }> },
): Promise<Response> {
  try {
    const { solanaAddress } = await params;
    enforceAirdropRateLimit(request, 'solana');
    return airdropJsonResponse(await getAirdropSolanaAccount(solanaAddress));
  } catch (error) {
    return airdropErrorJson(error);
  }
}
