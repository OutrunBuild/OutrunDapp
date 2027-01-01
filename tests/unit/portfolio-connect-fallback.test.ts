// @vitest-environment jsdom
// On-demand fallback for the unconnected portfolio shell: reads only the public portfolio
// inputs (chains, public USD prices, chain verses, subgraph endpoints) and returns the same
// connected view composition; personal getters stay unread — personal data comes from the
// account-keyed client probes.
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { findAll } from '../support/rsc-elements';

const reads = vi.hoisted(() => ({
  calls: [] as string[],
  personal: [] as string[],
  endpoint: 'https://api.studio.thegraph.com/query/1/test-chain/1.0.0',
}));

const verse = {
  id: '7',
  symbol: 'OSMK',
  name: 'Outrun Smoke Verse',
  stage: 'locked',
  raiseAsset: 'UUSD',
  endsAt: null,
  unlockTimeAt: null,
  unlockedAt: null,
  chainId: 11155111,
};

vi.mock('@/lib/data/site-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data/site-data')>();
  const personal = (name: string, value: unknown) => async () => {
    reads.personal.push(name);
    return value;
  };
  return {
    ...actual,
    getChains: async () => {
      reads.calls.push('getChains');
      return [
        {
          chainId: 11155111,
          name: 'Ethereum Sepolia',
          env: 'testnet',
          nativeSymbol: 'ETH',
          sourceRef: 'lib/web3/chains.ts',
        },
      ];
    },
    getAssetUsdPrice: async (symbol: string | null) => {
      reads.calls.push(`getAssetUsdPrice:${symbol}`);
      return symbol === 'UUSD' ? 1 : symbol === 'UETH' ? 2500 : null;
    },
    getPortfolioVerseHeads: async () => {
      reads.calls.push('getPortfolioVerseHeads');
      return [
        {
          id: verse.id,
          symbol: verse.symbol,
          name: verse.name,
          stage: verse.stage,
          raiseAsset: verse.raiseAsset,
          endsAt: verse.endsAt,
          unlockAt: verse.unlockTimeAt,
          unlockedAt: verse.unlockedAt,
          execChain: 11155111,
        },
      ];
    },
    getConnectedAccount: personal('getConnectedAccount', null),
    getPortfolioActions: personal('getPortfolioActions', []),
    getWalletAssets: personal('getWalletAssets', []),
    getPortfolioSignals: personal('getPortfolioSignals', {
      actionCount: 0,
      claimableVerses: 0,
    }),
    getUsrSavings: personal('getUsrSavings', []),
    getVaultRows: personal('getVaultRows', []),
    getCdpPositions: personal('getCdpPositions', []),
    getParticipationRows: personal('getParticipationRows', []),
    getPsmPair: personal('getPsmPair', null),
  };
});

vi.mock('@/lib/web3/chains.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/chains.server')>();
  return {
    ...actual,
    getChainConfig: (chainId: number) => {
      reads.calls.push(`getChainConfig:${chainId}`);
      return {
        status: 'ok' as const,
        config: { subgraphEndpoint: reads.endpoint },
      };
    },
  };
});

vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => createElement('a', props),
  useLinkStatus: () => ({ pending: false }),
}));

import { loadPortfolioConnectedView } from '../../components/portfolio/portfolio-connect-fallback';
import { UserDataGate } from '../../components/global/user-data-gate';
import { PortfolioZoneTabs } from '../../components/portfolio/portfolio-zone-tabs';

describe('loadPortfolioConnectedView', () => {
  it('reads only public inputs and returns the connected composition with verse heads', async () => {
    reads.calls.length = 0;
    reads.personal.length = 0;
    const tree = await loadPortfolioConnectedView('en');

    expect(reads.calls).toEqual([
      'getChains',
      'getAssetUsdPrice:UETH',
      'getAssetUsdPrice:UUSD',
      'getAssetUsdPrice:UBNB',
      'getPortfolioVerseHeads',
      'getChainConfig:11155111',
    ]);
    expect(reads.personal).toEqual([]);

    expect(findAll(tree, UserDataGate).length).toBeGreaterThan(0);
    const deck = findAll(tree, PortfolioZoneTabs)[0];
    expect(deck).toBeTruthy();
    expect(deck!.props.ssrSignals).toEqual({ actionCount: 0, claimableVerses: 0 });
    expect(deck!.props.ssrActions).toEqual([]);
    expect(deck!.props.graphEndpoints).toEqual({
      11155111: 'https://api.studio.thegraph.com/query/1/test-chain/1.0.0',
    });
    expect(deck!.props.verseHeads).toHaveLength(1);
    expect((deck!.props.verseHeads as Array<{ id: string }>)[0]!.id).toBe('7');
  });

  it('renders the zone deck even when no verse heads exist yet', async () => {
    const siteData = await import('@/lib/data/site-data');
    const spy = vi.spyOn(siteData, 'getPortfolioVerseHeads').mockResolvedValueOnce([]);
    const tree = await loadPortfolioConnectedView('en');
    expect(findAll(tree, PortfolioZoneTabs)).toHaveLength(1);
    spy.mockRestore();
  });

  it.each([
    'https://gateway.thegraph.com/api/example/subgraphs/id/1',
    'https://api.studio.thegraph.com/query/1/test-chain/1.0.0?key=example',
    'https://user:example@api.studio.thegraph.com/query/1/test-chain/1.0.0',
    'not a URL',
  ])('keeps non-public or unusable endpoints server-side: %s', async (endpoint) => {
    const previous = reads.endpoint;
    try {
      reads.endpoint = endpoint;
      const tree = await loadPortfolioConnectedView('en');
      const deck = findAll(tree, PortfolioZoneTabs)[0];
      expect(deck!.props.graphEndpoints).toEqual({ 11155111: null });
    } finally {
      reads.endpoint = previous;
    }
  });

  it('rejects an invalid locale without reading anything', async () => {
    reads.calls.length = 0;
    await expect(loadPortfolioConnectedView('fr' as never)).resolves.toBeNull();
    expect(reads.calls).toEqual([]);
  });
});
