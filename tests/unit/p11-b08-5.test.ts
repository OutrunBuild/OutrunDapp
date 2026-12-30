// b08-5: buildCrossAssetQuery fetched exactly `params.limit + CARD_OVERFETCH` rows (no +1
// sentinel), unlike buildSingleKeyQuery's fetchLimit = limit + overfetch + 1. When the query
// returned exactly outputLimit rows and the last fetched row was selected (card gaps pushed the
// selection to the window's last row), crossAssetCursor could not tell exhaustion from a full
// window and emitted a cursor after the last row even though no rows remained — the next request
// was an empty trailing page and DiscoveryPage's hasMore stayed true for one extra round trip.
import { describe, expect, it } from 'vitest';

import { createMetricsRepository, type MetricsPool } from '@/lib/data/metrics-repository';
import { sampleVerse } from '../support/verse';

type Call = { text: string; values: readonly unknown[] };
const isRanking = (call: Call) => call.text.includes('AS sort_text');

function metricRow(id: number) {
  return {
    verse_id: String(id),
    chain_id: 421614,
    stage: 'genesis',
    raise_asset: 'UUSD',
    flash_genesis: false,
    landed_chain_ids: [421614],
    created_at: '2026-10-01T00:00:00.000Z',
    ends_at: '2026-11-01T00:00:00.000Z',
    unlocks_at: '2027-11-01T00:00:00.000Z',
    genesis_raised: '0',
    leverage_interest: '0',
    preorder_raised: '0',
    local_supply: null,
    local_holders: 0,
    local_market_value_uasset: null,
    chain_market_cap_uasset: null,
    size_uasset: '0',
    progress_sort: '0.000000',
    market_cap_uasset: '1000000000000000000',
    omni_raised: '0',
    omni_holders: 0,
    omni_supply: null,
    volume_uasset_24h: '0',
    staking_apr: '0.000000',
    treasury_assets: {},
    treasury_usd: '0.000000',
    omni_complete: false,
    omni_as_of: null,
    updated_at: '2026-10-01T00:00:00.000Z',
    sort_text: String(1_000_000 - id),
  };
}

describe('p11 b08-5: cross-asset cursor exhaustion at the fetch window', () => {
  it('does not emit a nextCursor when the last fetched row is the last row in the DB', async () => {
    // Exactly limit + CARD_OVERFETCH = 24 + 8 = 32 matching rows exist. Rows 1..31 have no
    // Graph card yet (backfill lag); row 32 does. The page therefore selects row 32, the last
    // row of the selection window.
    const dataset = Array.from({ length: 32 }, (_, index) => metricRow(index + 1));
    const calls: Call[] = [];
    const pool: MetricsPool = {
      async query(text, values = []) {
        const call = { text, values: [...values] };
        calls.push(call);
        if (!isRanking(call)) return { rows: [] };
        const limitMatch = /LIMIT (\d+)\s*$/.exec(text);
        const limit = limitMatch ? Number(limitMatch[1]) : dataset.length;
        return { rows: dataset.slice(0, limit) };
      },
    };
    const repo = createMetricsRepository({
      pool,
      sourceMode: 'db',
      cursorKey: null,
      expectedChainIds: [421614, 84532, 11155111],
      priceOf: async (symbol) => ({ UUSD: 1, UETH: 3000, UBNB: 600 })[symbol] ?? null,
      loadCards: async (_chainId, ids) =>
        new Map(ids.includes('32') ? [['32', sampleVerse({ id: '32', name: 'Verse 32' })]] : []),
    });

    const result = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      query: '',
      sort: 'marketcap',
      order: 'desc',
      cursor: null,
      limit: 24,
    });

    expect(result.source).toBe('db');
    expect(result.rows.map((row) => row.id)).toEqual(['32']);
    // Every DB row was returned and consumed: there is no next page, so the cursor must be null.
    expect(result.nextCursor).toBeNull();
    const ranking = calls.filter(isRanking);
    expect(ranking[0]!.text).toContain('LIMIT 33');
  });

  it('emits a cursor after the window when one lookahead row exists and serves it next page', async () => {
    // 33 matching rows: the 33rd is the lookahead beyond the window. Rows 1..31 cardless,
    // row 32 carded, row 33 carded too. Row 33 must not be selected on page one; the cursor
    // advances past the window so page two picks it up without gaps or duplicates.
    const dataset = Array.from({ length: 33 }, (_, index) => metricRow(index + 1));
    const pool: MetricsPool = {
      async query(text, values = []) {
        const call = { text, values: [...values] };
        if (!isRanking(call)) return { rows: [] };
        if (text.includes(' AND (')) return { rows: dataset.slice(32) };
        const limitMatch = /LIMIT (\d+)\s*$/.exec(text);
        const limit = limitMatch ? Number(limitMatch[1]) : dataset.length;
        return { rows: dataset.slice(0, limit) };
      },
    };
    const repo = createMetricsRepository({
      pool,
      sourceMode: 'db',
      cursorKey: null,
      expectedChainIds: [421614, 84532, 11155111],
      priceOf: async (symbol) => ({ UUSD: 1, UETH: 3000, UBNB: 600 })[symbol] ?? null,
      loadCards: async (_chainId, ids) =>
        new Map(
          ids
            .filter((id) => id === '32' || id === '33')
            .map((id) => [id, sampleVerse({ id, name: `Verse ${id}` })]),
        ),
    });

    const first = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      query: '',
      sort: 'marketcap',
      order: 'desc',
      cursor: null,
      limit: 24,
    });
    expect(first.rows.map((row) => row.id)).toEqual(['32']);
    expect(first.nextCursor).not.toBeNull();

    const second = await repo.getRankedVerseRows({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      query: '',
      sort: 'marketcap',
      order: 'desc',
      cursor: first.nextCursor,
      limit: 24,
    });
    expect(second.rows.map((row) => row.id)).toEqual(['33']);
    expect(second.nextCursor).toBeNull();
  });
});
