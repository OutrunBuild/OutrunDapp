import { handleAirdropGet } from '@/lib/airdrop/handler';
import { getAirdropConfig } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return handleAirdropGet(request, (ctx) => getAirdropConfig(ctx));
}
