import { handleAirdropPost } from '@/lib/airdrop/handler';
import { authorizeAirdropVoucher } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  return handleAirdropPost(request, (body, ctx) => authorizeAirdropVoucher(body, ctx));
}
