import { NextResponse } from 'next/server';

import { checkApiGeoBlock } from '@/lib/compliance/api-geo-guard';
import {
  alignBeforeToStep,
  getVerseCandles,
  isCandleGranularity,
  normalizeCandleLimit,
} from '@/lib/data/candle-repository';
import type { CandleGranularity } from '@/lib/data/domain';
import { activeChainIds } from '@/lib/web3/environment';

export const dynamic = 'force-dynamic';

const ALLOWED_CHAINS = new Set<number>(activeChainIds());
const UINT_RE = /^\d+$/;

function parseOptionalPositiveInt(raw: string | null): number | undefined | null {
  if (raw == null || raw === '') return undefined;
  if (!UINT_RE.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ chainId: string; verseId: string }> },
) {
  const geoBlocked = checkApiGeoBlock(request);
  if (geoBlocked) return geoBlocked;
  const { chainId: rawChainId, verseId } = await context.params;
  const chainId = Number(rawChainId);
  if (!Number.isInteger(chainId) || !ALLOWED_CHAINS.has(chainId)) {
    return NextResponse.json({ error: 'invalid chainId' }, { status: 400 });
  }
  if (!UINT_RE.test(verseId)) {
    return NextResponse.json({ error: 'invalid verseId' }, { status: 400 });
  }

  const params = new URL(request.url).searchParams;
  const rawTf = params.get('tf') ?? '1h';
  if (!isCandleGranularity(rawTf)) {
    return NextResponse.json({ error: 'invalid tf' }, { status: 400 });
  }
  const granularity: CandleGranularity = rawTf;

  const before = parseOptionalPositiveInt(params.get('before'));
  if (before === null) {
    return NextResponse.json({ error: 'invalid before' }, { status: 400 });
  }
  const limit = parseOptionalPositiveInt(params.get('limit'));
  if (limit === null) {
    return NextResponse.json({ error: 'invalid limit' }, { status: 400 });
  }

  const result = await getVerseCandles({
    chainId,
    verseId,
    granularity,
    before: alignBeforeToStep(before, granularity),
    limit: normalizeCandleLimit(limit),
  });

  const isFine = granularity === '1m' || granularity === '5m' || granularity === '15m';
  const cacheControl = isFine
    ? 'public, s-maxage=15, stale-while-revalidate=30'
    : 'public, s-maxage=60, stale-while-revalidate=120';

  return NextResponse.json(result, {
    headers: { 'Cache-Control': cacheControl },
  });
}
