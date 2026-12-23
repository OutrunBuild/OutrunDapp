// PortfolioPage read fan-out: the page's independent reads must start in one synchronous turn.
// Awaited one by one they chain their network legs into the route HTML — this RSC path blocks
// until the function returns (components/verse/verse-page.tsx states the same rule). Every data
// getter here settles one macrotask after it is called, like a network read, and each settle
// records which reads had been started by then.
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UserDataGate } from '@/components/global/user-data-gate';
import { PortfolioPage } from '@/components/portfolio/portfolio-page';
import { PortfolioConnectHandoff } from '@/components/portfolio/portfolio-connect-handoff';
import { PortfolioZoneTabs } from '@/components/portfolio/portfolio-zone-tabs';
import type { PolPosition, PortfolioAction, PsmPair, WalletAsset } from '@/lib/data/site-data';

import { sampleVerse } from '../support/verse';

const reads = vi.hoisted(() => ({
  /** Getter name per call, in start order. */
  started: [] as string[],
  /** `started` as it stood each time a read settled, oldest settle first. */
  settles: [] as string[][],
  /** Account cookie value the server sees via getConnectedAccount(). */
  account: null as string | null,
  rows: {
    walletAssets: [] as unknown[],
    actions: [] as unknown[],
    psm: new Map<string, unknown>(),
    verses: new Map<string, unknown>(),
  },
}));

vi.mock('@/lib/data/site-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data/site-data')>();
  const read = (name: string, value: () => unknown): Promise<unknown> =>
    new Promise((resolve) => {
      reads.started.push(name);
      setTimeout(() => {
        reads.settles.push([...reads.started]);
        resolve(value());
      }, 0);
    });
  return {
    ...actual,
    getConnectedAccount: async () => reads.account,
    getDisplayAccount: () =>
      read('getDisplayAccount', () => ({ address: '', sourceRef: 'onchain:wallet' })),
    getPortfolioSignals: () =>
      read('getPortfolioSignals', () => ({ actionCount: 0, claimableVerses: 0 })),
    getPortfolioActions: () => read('getPortfolioActions', () => reads.rows.actions),
    getChains: () =>
      read('getChains', () => [
        {
          chainId: 11155111,
          name: 'Ethereum Sepolia',
          env: 'testnet',
          nativeSymbol: 'ETH',
          sourceRef: 'lib/web3/chains.ts',
        },
      ]),
    getUsrSavings: () => read('getUsrSavings', () => []),
    getWalletAssets: () => read('getWalletAssets', () => reads.rows.walletAssets),
    getPsmPair: (symbol: string) => read('getPsmPair', () => reads.rows.psm.get(symbol) ?? null),
    getAssetUsdPrice: (symbol: string | null) =>
      read('getAssetUsdPrice', () => (symbol === 'UUSD' ? 1 : null)),
    getVaultRows: () => read('getVaultRows', () => []),
    getCdpPositions: () => read('getCdpPositions', () => []),
    getParticipationRows: () => read('getParticipationRows', () => []),
    getVerse: (id: string) => read('getVerse', () => reads.rows.verses.get(id) ?? null),
    getPolPosition: (id: string) => read('getPolPosition', () => ({ polAddress: id })),
    getChainVerses: () => read('getChainVerses', () => []),
  };
});

/** A React element whose props can be read without a cast at every use. */
type El = ReactElement<Record<string, unknown>>;

const childrenOf = (node: El): ReactNode => node.props.children as ReactNode;

/** Every element of `type` in a server component's output, depth-first. */
function findAll(node: ReactNode, type: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, type));
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return node.type === type ? [node] : findAll(childrenOf(node), type);
}

type AssetRow = WalletAsset & { psm: PsmPair | null };
type ExitContext = { pol: PolPosition; uAssetUsd: number | null };

/** What the page hands its client zones: the tab deck's zone map (an object passed as the
 *  `children` prop). The deck sits in the second user-data gate (the first one wraps the signal
 *  strip in the page head). */
function zoneProps(tree: ReactNode) {
  const deck = findAll(tree, UserDataGate)
    .map((gate) => findAll(childrenOf(gate), PortfolioZoneTabs))
    .flat()[0];
  if (!deck) throw new Error('portfolio zone deck not rendered');
  const zones = deck.props.children as Record<string, El>;
  const [assets] = zones.money.props.children as El[];
  return {
    assets: assets.props as { ssrAssets: AssetRow[] },
    protectionExits: (zones.action.props as { protectionExits: Record<string, ExitContext> })
      .protectionExits,
  };
}

const HUB = 11155111;

const uasset = (symbol: string, usdPrice: number): WalletAsset => ({
  assetId: symbol.toLowerCase(),
  symbol,
  kind: 'uasset',
  usdPrice,
  total: 2,
  chains: [{ chainId: HUB, chainName: 'Ethereum Sepolia', amount: 2 }],
  bridgeable: true,
});

const credit = (symbol: string): WalletAsset => ({ ...uasset(symbol, 1), kind: 'credit' });

const pair = (reserveSymbol: string): PsmPair => ({
  chainId: HUB,
  reserveSymbol,
  feeIn: 0.001,
  feeOut: 0.001,
  headroom: 100,
  reserveAvailable: 100,
});

const action = (verseId: string | null, chainId: number): PortfolioAction => ({
  kind: 'protection',
  chainId,
  verse:
    verseId === null ? null : { id: verseId, symbol: 'SMPL', name: 'Sample', raiseAsset: 'UUSD' },
  deadline: null,
  remainingMs: null,
  amount: 1,
});

const ROOT_READS = [
  'getDisplayAccount',
  'getPortfolioSignals',
  'getPortfolioActions',
  'getChains',
  'getUsrSavings',
  'getWalletAssets',
  'getAssetUsdPrice',
  'getVaultRows',
  'getCdpPositions',
  'getParticipationRows',
  'getChainVerses',
];

describe('PortfolioPage read fan-out', () => {
  beforeEach(() => {
    reads.started = [];
    reads.settles = [];
    reads.account = '0x1111111111111111111111111111111111111111';
    reads.rows.walletAssets = [];
    reads.rows.actions = [];
    reads.rows.psm.clear();
    reads.rows.verses.clear();
  });

  it('starts every independent read before any of them settles', async () => {
    await PortfolioPage({ locale: 'en' });

    // Membership, not order: the reads start in one turn, which one settles first is timer order.
    expect(new Set(reads.settles[0])).toEqual(new Set(ROOT_READS));
    // The three price reads share that turn too.
    expect(reads.settles[0].filter((name) => name === 'getAssetUsdPrice')).toHaveLength(3);
  });

  it('reads the PSM pairs of every wallet asset together and keeps the row order', async () => {
    reads.rows.walletAssets = [uasset('UETH', 2500), credit('CREDIT'), uasset('UBNB', 600)];
    reads.rows.psm.set('UETH', pair('WETH')).set('UBNB', pair('WBNB'));

    const { assets } = zoneProps(await PortfolioPage({ locale: 'en' }));

    const atFirstPairSettle = reads.settles.find((names) => names.includes('getPsmPair'));
    expect(atFirstPairSettle?.filter((name) => name === 'getPsmPair')).toHaveLength(2);
    expect(assets.ssrAssets.map((row) => [row.symbol, row.psm?.reserveSymbol ?? null])).toEqual([
      ['UETH', 'WETH'],
      ['CREDIT', null],
      ['UBNB', 'WBNB'],
    ]);
  });

  it('mounts the wallet zones even when no verse heads or personal SSR rows are available', async () => {
    const tree = await PortfolioPage({ locale: 'en' });
    const bridge = findAll(tree, PortfolioConnectHandoff);
    expect(findAll(tree, PortfolioZoneTabs)).toHaveLength(1);
    expect(bridge).toHaveLength(1);
  });

  it('unconnected: skips personal, list and reserve reads and omits the gated subtree', async () => {
    reads.account = null;
    reads.rows.walletAssets = [uasset('UUSD', 1)];
    // An action/wallet row is present in the mock, but the unconnected plan must not even ask.
    reads.rows.actions = [action('123', HUB)];
    reads.rows.verses.set('123', sampleVerse({ id: '123', chainId: HUB }));

    const tree = await PortfolioPage({ locale: 'en' });

    // Zero personal / list / reserve / price reads — only the public shell slot is read.
    expect(reads.started).toEqual(['getDisplayAccount']);
    expect(findAll(tree, UserDataGate)).toEqual([]);
    expect(findAll(tree, PortfolioZoneTabs)).toEqual([]);
    // The public shell still carries the client handoff (loading/recovery bridge).
    expect(findAll(tree, PortfolioConnectHandoff)).toHaveLength(1);
  });

  it('reads every protection exit together and skips the POL read of a verse that did not load', async () => {
    const verse = sampleVerse({ id: '123', chainId: HUB, stage: 'unlocked', currentPrice: 0.5 });
    reads.rows.walletAssets = [uasset('UUSD', 1)];
    // The action carries a non-canonical id (loadVerse accepts `verse-<n>` too): the POL read and
    // the exit key must use the loaded verse's own id.
    reads.rows.actions = [action('verse-123', HUB), action('999', 421614), action(null, HUB)];
    reads.rows.verses.set('verse-123', verse);

    const { protectionExits } = zoneProps(await PortfolioPage({ locale: 'en' }));

    const atFirstVerseSettle = reads.settles.find((names) => names.includes('getVerse'));
    expect(atFirstVerseSettle?.filter((name) => name === 'getVerse')).toHaveLength(2);
    // Verse 999 never loads, so its POL position is never read; the aggregate card reads nothing.
    expect(reads.started.filter((name) => name === 'getPolPosition')).toEqual(['getPolPosition']);
    expect(Object.keys(protectionExits)).toEqual([`${verse.id}:${HUB}`]);
    expect(protectionExits[`${verse.id}:${HUB}`]?.pol.polAddress).toBe(verse.id);
    expect(protectionExits[`${verse.id}:${HUB}`]?.uAssetUsd).toBe(1);
  });
});
