import { handleAirdropParamGet } from '@/lib/airdrop/handler';
import { getAirdropAccount } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ evmAddress: string }> },
): Promise<Response> {
  return handleAirdropParamGet(
    request,
    params,
    (p) => p.evmAddress,
    (evmAddress, ctx) => getAirdropAccount(evmAddress, ctx),
  );
}
