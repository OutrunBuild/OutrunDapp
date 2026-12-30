// The detail page's PSM-reserve read must start in the page fan-out, not after it settles.
// Locked/unlocked pages consume the same options the genesis participation panel does (the
// trade desk's swap reserves); read outside the fan-out its PSM/stake-source rounds serialize
// into the route HTML (verse-page.tsx states the rule: this RSC path blocks until it returns).
// Every getter here settles one macrotask after it is called, like a network read, and each
// settle records which reads had been started by then.
import { Children, isValidElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { getCopy } from '../../components/global/copy';
import { findAll } from '../support/rsc-elements';
import { sampleVerse } from '../support/verse';

const reads = vi.hoisted(() => ({
  /** Getter name per call, in start order. */
  started: [] as string[],
  /** `started` as it stood each time a read settled, oldest settle first. */
  settles: [] as string[][],
  verse: null as unknown,
  readState: 'present',
  spreadArgs: [] as Array<[string, number[]]>,
  fireCanonical: false,
}));

vi.mock('@/lib/data/site-data', () => {
  const read = (name: string, value: () => unknown): Promise<unknown> =>
    new Promise((resolve) => {
      reads.started.push(name);
      setTimeout(() => {
        reads.settles.push([...reads.started]);
        resolve(value());
      }, 0);
    });
  const emptyOptions = {
    raiseAsset: null,
    reserves: [],
    yieldSourceRegistry: [],
    creditAsset: null,
  };
  return {
    getDisplayAccount: () =>
      read('getDisplayAccount', () => ({ address: '', sourceRef: 'onchain:wallet' })),
    getConnectedAccount: () => read('getConnectedAccount', () => null),
    getVerseForPage: (
      _verseId: string,
      _chainId: number | undefined,
      onCanonical?: (view: { verseId: bigint; omnichainIds: readonly bigint[] }) => void,
    ) => {
      if (reads.fireCanonical) onCanonical?.({ verseId: 1n, omnichainIds: [421614n, 11155111n] });
      return read('getVerse', () => reads.verse);
    },
    getVerseReadState: () => read('getVerseReadState', () => reads.readState),
    getChains: () => read('getChains', () => []),
    getParticipationOptions: () => read('getParticipationOptions', () => emptyOptions),
    getSwapReserves: () => read('getSwapReserves', () => []),
    getParticipations: () => read('getParticipations', () => []),
    getVerseTrade: () =>
      read('getVerseTrade', () => ({
        candles: [],
        fineCandles: null,
        tokenStats: {
          price: null,
          change24h: null,
          marketCap: null,
          liquidity: null,
          volume24h: null,
          holders: null,
          totalSupply: null,
          tokenAddress: null,
        },
        pools: [],
      })),
    getStaking: () => read('getStaking', () => null),
    getPolPosition: () => read('getPolPosition', () => null),
    getGovernanceState: () => read('getGovernanceState', () => null),
    getPendingProtocolFees: () => read('getPendingProtocolFees', () => null),
    getWalletBalances: () => read('getWalletBalances', () => ({})),
    getAssetUsdPrice: () => read('getAssetUsdPrice', () => 1),
  };
});

vi.mock('@/lib/data/registration-spread', () => ({
  readRegistrationSpread: async (verseId: string, chainIds: number[]) => {
    reads.spreadArgs.push([verseId, [...chainIds]]);
    return null;
  },
}));

// Children are out of scope for a read-order assertion: only the page's own calls matter.
// Factories are hoisted above this module's declarations, so each stub is an inline arrow —
// no outer helper is reachable from a factory body.
vi.mock('@/components/global/app-shell', () => ({
  OutrunShell: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock('@/components/verse/verse-trade-desk', () => ({ VerseTradeDesk: () => null }));
vi.mock('@/components/verse/verse-tabs', () => ({ VerseTabs: () => null }));
vi.mock('@/components/verse/claim-center', () => ({
  ClaimCenterProvider: ({ children }: { children?: ReactNode }) => children ?? null,
  ClaimCenterPanel: () => null,
  ClaimTabBadge: () => null,
}));
vi.mock('@/components/verse/verse-tab-panels', () => ({
  DaoPanel: () => null,
  LiquidityPanel: () => null,
  PolPanel: () => null,
}));
vi.mock('@/components/verse/verse-vault-panel', () => ({ VaultPanel: () => null }));
vi.mock('@/components/verse/participation-panel', () => ({ ParticipationPanel: () => null }));
vi.mock('@/components/verse/refund-settlement', () => ({ RefundSettlement: () => null }));
vi.mock('@/components/verse/genesis-live', () => ({
  GenesisLiveMeters: () => null,
  VerseLiveProvider: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock('@/components/verse/genesis-verdict', () => ({
  GenesisActionLead: () => null,
  GenesisFastNote: () => null,
}));
vi.mock('@/components/verse/my-participation-stat', () => ({ MyParticipationStat: () => null }));
vi.mock('@/components/verse/end-genesis-button', () => ({ EndGenesisButton: () => null }));
vi.mock('@/components/verse/verse-chains-row', () => ({ VerseChainsRow: () => null }));
vi.mock('@/components/verse/verse-share', () => ({ VerseShare: () => null }));
vi.mock('@/components/verse/verse-page-chain-mirror', () => ({ VersePageChainMirror: () => null }));
vi.mock('@/components/verse/verse-session-stage-sync', () => ({
  VerseSessionStageSync: () => null,
}));
vi.mock('@/components/verse/verse-unlanded-notice', () => ({ VerseUnlandedNotice: () => null }));

import { VersePage } from '@/components/verse/verse-page';

function reset(verse: unknown, readState = 'present') {
  reads.started = [];
  reads.settles = [];
  reads.verse = verse;
  reads.readState = readState;
  reads.spreadArgs = [];
  reads.fireCanonical = false;
}

function findTabProps(
  node: ReactNode,
): { tabRequest?: unknown; children?: ReactNode; initialTab?: string } | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; tabRequest?: unknown }>(child)) continue;
    if (child.props.tabRequest) return child.props;
    const nested = child.props.children;
    if (nested == null || typeof nested !== 'object') continue;
    if (!Array.isArray(nested) && !isValidElement(nested)) continue;
    const found = findTabProps(nested);
    if (found) return found;
  }
  return undefined;
}

describe('req.verse.tab-fallback', () => {
  it.each([
    [undefined, 'liquidity'],
    ['unknown', 'liquidity'],
    ['vault', 'vault'],
  ] as const)('loads the expected panel for tab %s', async (tab, expected) => {
    reset(sampleVerse({ id: '1', chainId: 421614, stage: 'locked', raiseAsset: 'UUSD' }));
    const page = await VersePage({ locale: 'en', verseId: '1', tab });
    const props = findTabProps(page);
    expect(props?.initialTab).toBe(expected === 'liquidity' ? undefined : expected);
    expect(Object.keys(props?.children ?? {})).toEqual([expected]);
  });
});

describe('VersePage stats panel participant count', () => {
  const childrenOfNode = (node: ReactNode): ReactNode =>
    isValidElement(node) ? (node.props as { children?: ReactNode }).children : null;

  function participantDetail(page: ReactNode, label: string): ReactNode {
    const stats = findAll(page, 'dl').find((node) => node.props.className === 'verse-stats');
    expect(stats, 'stats panel not rendered').toBeDefined();
    for (const row of Children.toArray(stats!.props.children as ReactNode)) {
      const [dt, dd] = Children.toArray(childrenOfNode(row));
      if (childrenOfNode(dt) === label && isValidElement(dd)) {
        return childrenOfNode(dd);
      }
    }
    throw new Error(`participant row ${label} not rendered`);
  }

  it.each(['en', 'zh'] as const)(
    'formats a single-digit participant count as a bare integer (%s)',
    async (locale) => {
      reset(
        sampleVerse({ id: '1', stage: 'genesis', omniParticipantCount: 2, raiseAsset: 'UUSD' }),
      );
      const page = await VersePage({ locale, verseId: '1' });
      const value = participantDetail(page, getCopy(locale).verse.participantsLabel);
      expect(value).toBe('2');
      expect(value).not.toBe('2.00');
    },
  );

  it('degrades to the unavailable copy when the omni participant count is unknown', async () => {
    reset(
      sampleVerse({ id: '1', stage: 'genesis', omniParticipantCount: null, raiseAsset: 'UUSD' }),
    );
    const page = await VersePage({ locale: 'en', verseId: '1' });
    const copy = getCopy('en');
    expect(participantDetail(page, copy.verse.participantsLabel)).toBe(copy.verse.unavailable);
  });
});

describe('VersePage read fan-out', () => {
  it('pins every lazy read to the chain and stage actually rendered without a chain query', async () => {
    reset(sampleVerse({ id: '1', chainId: 421614, stage: 'locked', raiseAsset: 'UUSD' }));
    const page = await VersePage({ locale: 'en', verseId: '1' });
    // The route loader revalidates this binding server-side (verse-tab-action.test.ts);
    // here the page must hand VerseTabs exactly the rendered chain/stage identifiers.
    expect(findTabProps(page)?.tabRequest).toEqual({
      verseId: '1',
      locale: 'en',
      chainId: 421614,
      ssrAccount: null,
      stage: 'locked',
    });
    expect(reads.started).not.toContain('getGovernanceState');
  });

  it('starts the registration spread from the early canonical view exactly once', async () => {
    reset(sampleVerse({ id: '1', chainId: 421614, stage: 'locked', raiseAsset: 'UUSD' }));
    reads.fireCanonical = true;
    await VersePage({ locale: 'en', verseId: '1' });
    expect(reads.spreadArgs).toEqual([['1', [421614, 11155111]]]);
  });

  it('falls back to the settled verse for the registration spread without an early view', async () => {
    reset(sampleVerse({ id: '1', chainId: 421614, stage: 'locked', raiseAsset: 'UUSD' }));
    await VersePage({ locale: 'en', verseId: '1' });
    expect(reads.spreadArgs).toEqual([['1', [84532]]]);
  });

  it('starts the locked/unlocked swap-reserve read with the page fan-out, not after it', async () => {
    reset(sampleVerse({ id: '1', chainId: 421614, stage: 'locked', raiseAsset: 'UUSD' }));

    await VersePage({ locale: 'en', verseId: '1' });

    // Each settle snapshots the reads started so far; the market/trade reads and the reserve
    // read share the page fan-out turn, so a snapshot containing one contains the other.
    const fanOut = reads.settles.find((names) => names.includes('getVerseTrade'));
    expect(fanOut).toBeDefined();
    expect(fanOut).toContain('getSwapReserves');
  });

  it('pays only the reserve half on locked/unlocked, not the full options payload', async () => {
    reset(sampleVerse({ id: '3', chainId: 421614, stage: 'unlocked', raiseAsset: 'UUSD' }));

    await VersePage({ locale: 'en', verseId: '3' });

    // The desk consumes reserves alone; the stake registry is per execution chain and belongs
    // to the genesis participation panel.
    expect(reads.started).toContain('getSwapReserves');
    expect(reads.started).not.toContain('getParticipationOptions');
  });

  it('does not pay the read on a refund page (no consumer)', async () => {
    reset(sampleVerse({ id: '2', chainId: 421614, stage: 'refund', raiseAsset: 'UUSD' }));

    await VersePage({ locale: 'en', verseId: '2' });

    expect(reads.started).not.toContain('getSwapReserves');
    expect(reads.started).not.toContain('getParticipationOptions');
  });

  it('does not prefetch hidden-panel getters for the default Liquidity tab', async () => {
    reset(sampleVerse({ id: '4', chainId: 421614, stage: 'locked', raiseAsset: 'UUSD' }));

    await VersePage({ locale: 'en', verseId: '4' });

    expect(reads.started).toContain('getVerseTrade');
    expect(reads.started).toContain('getPolPosition');
    expect(reads.started).not.toContain('getStaking');
    expect(reads.started).not.toContain('getGovernanceState');
    expect(reads.started).not.toContain('getPendingProtocolFees');
  });

  it('starts only the active hidden tab getter in the page fan-out', async () => {
    reset(sampleVerse({ id: '5', chainId: 421614, stage: 'unlocked', raiseAsset: 'UUSD' }));
    await VersePage({ locale: 'en', verseId: '5', tab: 'dao' });
    expect(reads.started).toContain('getGovernanceState');
    expect(reads.started).not.toContain('getStaking');
    expect(reads.started).not.toContain('getPendingProtocolFees');

    reset(sampleVerse({ id: '6', chainId: 421614, stage: 'unlocked', raiseAsset: 'UUSD' }));
    await VersePage({ locale: 'en', verseId: '6', tab: 'vault' });
    expect(reads.started).toContain('getStaking');
    expect(reads.started).not.toContain('getGovernanceState');
    expect(reads.started).not.toContain('getPendingProtocolFees');

    reset(sampleVerse({ id: '7', chainId: 421614, stage: 'unlocked', raiseAsset: 'UUSD' }));
    await VersePage({ locale: 'en', verseId: '7', tab: 'claim' });
    expect(reads.started).toContain('getPendingProtocolFees');
    expect(reads.started).toContain('getAssetUsdPrice');
    expect(reads.started).not.toContain('getStaking');
    expect(reads.started).not.toContain('getGovernanceState');
  });

  // A miss has two causes. `notFound()` is itself a thrown error (next/navigation marks it with
  // a digest), so both outcomes are read off the rejected promise.
  it('answers not-found for an id every indexed chain positively reported missing', async () => {
    reset(null, 'absent');

    await expect(VersePage({ locale: 'en', verseId: '404' })).rejects.toMatchObject({
      digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
    });
  });

  it('renders a verse unreadable on every chain as an error, never as not-found', async () => {
    reset(null, 'unavailable');

    const page = VersePage({ locale: 'en', verseId: '404' });
    await expect(page).rejects.toBeInstanceOf(Error);
    await expect(page).rejects.not.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
    // The miss reason is the only read the page needs before it gives up.
    expect(reads.started).toEqual(['getDisplayAccount', 'getVerse', 'getVerseReadState']);
  });
});
