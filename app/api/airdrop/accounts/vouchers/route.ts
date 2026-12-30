import { handleAirdropPost } from '@/lib/airdrop/handler';
import { getAirdropAccountVouchers } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  return handleAirdropPost(request, (body, ctx) => getAirdropAccountVouchers(body, ctx));
}
