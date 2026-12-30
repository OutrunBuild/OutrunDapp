// On-demand hidden-tab data loader behind /api/verse-tab: rejects malformed caller input
// before touching data getters, validates the page's view-chain scope, and fetches only the
// active panel's extra read (vault stake / DAO governance / claim fees) while keeping the
// shared verse/trade getters in one call path. Liquidity/POL/Vault also pay the cached USD
// sample (the panel builder owns it now); DAO has no USD leg and must not pay it.
import { describe, expect, it, vi } from 'vitest';

import { sampleVerse } from '../support/verse';

const data = vi.hoisted(() => ({
  verse: null as unknown,
  calls: [] as string[],
  verseArgs: [] as unknown[][],
  tradeArgs: [] as unknown[][],
  trade: {
    candles: [],
    fineCandles: null,
    tokenStats: { price: 1 },
    pools: [],
  },
}));

vi.mock('@/lib/data/site-data', () => ({
  getVerseForPage: vi.fn(async (...args: unknown[]) => {
    data.calls.push('getVerse');
    data.verseArgs.push(args);
    return data.verse;
  }),
  getVerseTrade: vi.fn(async (...args: unknown[]) => {
    data.calls.push('getVerseTrade');
    data.tradeArgs.push(args);
    return data.trade;
  }),
  getPolPosition: vi.fn(async () => {
    data.calls.push('getPolPosition');
    return null;
  }),
  getStaking: vi.fn(async () => {
    data.calls.push('getStaking');
    return null;
  }),
  getGovernanceState: vi.fn(async () => {
    data.calls.push('getGovernanceState');
    return null;
  }),
  getPendingProtocolFees: vi.fn(async () => {
    data.calls.push('getPendingProtocolFees');
    return null;
  }),
  getAssetUsdPrice: vi.fn(async () => {
    data.calls.push('getAssetUsdPrice');
    return 1;
  }),
}));

import { loadVerseTabData } from '@/lib/data/verse-tab-load';

const INPUT = {
  verseId: '7',
  chainId: 421614,
  locale: 'en' as const,
};

function reset(verse: unknown = sampleVerse({ id: '7', chainId: 421614, stage: 'unlocked' })) {
  data.verse = verse;
  data.calls = [];
  data.verseArgs = [];
  data.tradeArgs = [];
}

describe('loadVerseTabData (tab route loader)', () => {
  it('rejects malformed input and invalid tab, verse id, chain id, locale and view', async () => {
    reset();
    const invalid: Array<[unknown, unknown]> = [
      [null, 'vault'],
      [undefined, 'vault'],
      [[], 'vault'],
      [{ ...INPUT, verseId: 7 }, 'vault'],
      [{ ...INPUT, verseId: '9'.repeat(79) }, 'vault'],
      [{ ...INPUT, verseId: (2n ** 256n).toString() }, 'vault'],
      [{ ...INPUT, chainId: 2 ** 53 }, 'vault'],
      [{ ...INPUT, chainId: undefined }, 'vault'],
      [{ ...INPUT, chainId: null }, 'vault'],
      [{ ...INPUT, chainId: '421614' }, 'vault'],
      [{ ...INPUT, initialView: null }, 'vault'],
      [INPUT, null],
      [INPUT, 1],
      [INPUT, 'unknown'],
      [{ ...INPUT, verseId: '-1' }, 'vault'],
      [{ ...INPUT, chainId: 0 }, 'vault'],
      [{ ...INPUT, chainId: 1.5 }, 'vault'],
      [{ ...INPUT, locale: 'fr' }, 'vault'],
      [{ ...INPUT, initialView: 'deposit' }, 'vault'],
    ];
    for (const [input, tab] of invalid) {
      await expect(loadVerseTabData(input, tab)).resolves.toBeNull();
    }
    expect(data.calls).toEqual([]);
  });

  it('rejects a verse outside the page chain or a non-trading stage', async () => {
    reset(sampleVerse({ id: '7', chainId: 11155111, stage: 'unlocked' }));
    await expect(loadVerseTabData(INPUT, 'vault')).resolves.toBeNull();
    expect(data.calls).toContain('getVerse');
    expect(data.calls).not.toContain('getVerseTrade');

    reset(sampleVerse({ id: '7', chainId: 421614, stage: 'genesis' }));
    await expect(loadVerseTabData(INPUT, 'vault')).resolves.toBeNull();
    expect(data.calls).not.toContain('getVerseTrade');
  });

  it('canonicalizes leading-zero verse ids so the loader and downstream getters share one cache key', async () => {
    reset();
    const loaded = await loadVerseTabData({ ...INPUT, verseId: '0007' }, 'liquidity');
    expect(loaded?.verseIdParam).toBe('7');
    expect(data.verseArgs).toEqual([['7', 421614]]);
    expect(data.tradeArgs.map((args) => args.slice(0, 2))).toEqual([['7', 421614]]);
    expect(data.tradeArgs[0]?.[2]).toBe(data.verse);
    expect(data.tradeArgs[0]?.[3]).toEqual({ includeCandles: false });
    expect(data.calls).toEqual(['getVerse', 'getVerseTrade', 'getPolPosition', 'getAssetUsdPrice']);
  });

  it.each([
    ['vault', ['getStaking', 'getAssetUsdPrice']],
    ['dao', ['getGovernanceState']],
    ['claim', ['getPendingProtocolFees', 'getAssetUsdPrice']],
  ] as const)(
    'starts %s reads alongside trade and POL and consumes even null results once',
    async (tab, extra) => {
      reset();
      const site = await import('@/lib/data/site-data');
      const gate = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      vi.mocked(site.getPolPosition).mockImplementationOnce(async () => {
        data.calls.push('getPolPosition');
        started.resolve();
        await gate.promise;
        return null;
      });
      const pending = loadVerseTabData(INPUT, tab);
      await started.promise;
      const expected = ['getVerse', 'getVerseTrade', 'getPolPosition', ...extra];
      expect.soft(data.calls.slice()).toEqual(expected);
      gate.resolve();
      expect(await pending).not.toBeNull();
      expect(data.calls).toEqual(expected);
    },
  );

  it('fetches only the active hidden panel read beyond the shared trade/POL/USD round', async () => {
    reset();
    await loadVerseTabData(INPUT, 'vault');
    expect(data.calls).toEqual([
      'getVerse',
      'getVerseTrade',
      'getPolPosition',
      'getStaking',
      'getAssetUsdPrice',
    ]);

    reset();
    await loadVerseTabData(INPUT, 'dao');
    expect(data.calls).toEqual([
      'getVerse',
      'getVerseTrade',
      'getPolPosition',
      'getGovernanceState',
    ]);

    reset();
    await loadVerseTabData(INPUT, 'claim');
    expect(data.calls).toEqual([
      'getVerse',
      'getVerseTrade',
      'getPolPosition',
      'getPendingProtocolFees',
      'getAssetUsdPrice',
    ]);

    reset();
    await loadVerseTabData(INPUT, 'liquidity');
    expect(data.calls).toEqual(['getVerse', 'getVerseTrade', 'getPolPosition', 'getAssetUsdPrice']);
  });

  it('route answers the payload for valid params and 404 for an unbound request', async () => {
    reset();
    const { GET } = await import('../../app/api/verse-tab/route');
    const ok = await GET(
      new Request('http://localhost/api/verse-tab?verseId=7&chain=421614&tab=dao&locale=en'),
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { tab: string; verseIdParam: string };
    expect(body.tab).toBe('dao');
    expect(body.verseIdParam).toBe('7');

    const miss = await GET(
      new Request('http://localhost/api/verse-tab?verseId=7&chain=421614&tab=nope&locale=en'),
    );
    expect(miss.status).toBe(404);
  });
});
