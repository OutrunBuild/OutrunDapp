// On-demand hidden-tab server action: rejects malformed caller input before touching data
// getters, validates the page's view-chain scope, and fetches only the active panel's extra
// read (vault stake / DAO governance / claim fees+prices) while keeping the shared verse/trade
// getters in one call path.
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
  getVerse: vi.fn(async (...args: unknown[]) => {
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

vi.mock('../../components/verse/verse-tab-panels', () => ({
  LiquidityPanel: () => null,
  PolPanel: () => null,
  DaoPanel: () => null,
}));
vi.mock('../../components/verse/verse-vault-panel', () => ({ VaultPanel: () => null }));
vi.mock('../../components/verse/claim-center', () => ({ ClaimCenterPanel: () => null }));

import { loadVerseTab } from '../../components/verse/verse-tab-action';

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

describe('loadVerseTab server action', () => {
  it('rejects malformed input and invalid tab, verse id, chain id, locale and view', async () => {
    reset();
    const invalid: Array<[unknown, unknown]> = [
      [null, 'vault'],
      [undefined, 'vault'],
      [[], 'vault'],
      [{ ...INPUT, verseId: 7 }, 'vault'],
      [{ ...INPUT, verseId: '9'.repeat(79) }, 'vault'],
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
      await expect(loadVerseTab(input, tab)).resolves.toBeNull();
    }
    expect(data.calls).toEqual([]);
  });

  it('rejects a verse outside the page chain or a non-trading stage', async () => {
    reset(sampleVerse({ id: '7', chainId: 11155111, stage: 'unlocked' }));
    await expect(loadVerseTab(INPUT, 'vault')).resolves.toBeNull();
    expect(data.calls).toContain('getVerse');
    expect(data.calls).not.toContain('getVerseTrade');

    reset(sampleVerse({ id: '7', chainId: 421614, stage: 'genesis' }));
    await expect(loadVerseTab(INPUT, 'vault')).resolves.toBeNull();
    expect(data.calls).not.toContain('getVerseTrade');
  });

  it('canonicalizes leading-zero verse ids so the action and downstream getters share one cache key', async () => {
    reset();
    await loadVerseTab({ ...INPUT, verseId: '0007' }, 'liquidity');
    expect(data.verseArgs).toEqual([['7', 421614]]);
    expect(data.tradeArgs).toEqual([['7', 421614]]);
    expect(data.calls).toEqual(['getVerse', 'getVerseTrade', 'getPolPosition']);
  });

  it('fetches only the active hidden panel read', async () => {
    reset();
    await loadVerseTab(INPUT, 'vault');
    expect(data.calls).toEqual(['getVerse', 'getVerseTrade', 'getPolPosition', 'getStaking']);

    reset();
    await loadVerseTab(INPUT, 'dao');
    expect(data.calls).toEqual([
      'getVerse',
      'getVerseTrade',
      'getPolPosition',
      'getGovernanceState',
    ]);

    reset();
    await loadVerseTab(INPUT, 'claim');
    expect(data.calls).toEqual([
      'getVerse',
      'getVerseTrade',
      'getPolPosition',
      'getPendingProtocolFees',
      'getAssetUsdPrice',
    ]);

    reset();
    await loadVerseTab(INPUT, 'liquidity');
    expect(data.calls).toEqual(['getVerse', 'getVerseTrade', 'getPolPosition']);
  });
});
