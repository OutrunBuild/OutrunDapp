import { handleAirdropParamGet } from '@/lib/airdrop/handler';
import { getAirdropSolanaAccount } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ solanaAddress: string }> },
): Promise<Response> {
  return handleAirdropParamGet(
    request,
    params,
    (p) => p.solanaAddress,
    (solanaAddress, ctx) => getAirdropSolanaAccount(solanaAddress, ctx),
  );
}
