import { handleAirdropGet } from '@/lib/airdrop/handler';
import { getCachedAirdropConfig } from '@/lib/airdrop/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return handleAirdropGet(request, (ctx) => getCachedAirdropConfig(ctx));
}
