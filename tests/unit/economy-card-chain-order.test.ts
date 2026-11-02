// Discovery card chain row: the governance chain leads the icon row whenever it landed, the
// remaining landed chains keep ascending id order. The landed set itself comes from the data
// layer (deployedChainIds), so this test only pins the presentation order.
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { EconomyCard } from '../../components/discovery/economy-card';
import type { ChainInfo } from '@/lib/data/site-data';
import { sampleVerse } from '../support/verse';

const chains: ChainInfo[] = [
  {
    chainId: 421614,
    name: 'Arbitrum Sepolia',
    env: 'testnet',
    nativeSymbol: 'ETH',
    sourceRef: 'test',
  },
  { chainId: 84532, name: 'Base Sepolia', env: 'testnet', nativeSymbol: 'ETH', sourceRef: 'test' },
  {
    chainId: 11155111,
    name: 'BNB Testnet',
    env: 'testnet',
    nativeSymbol: 'tBNB',
    sourceRef: 'test',
  },
];

const base = sampleVerse();

function renderCard(overrides: Record<string, unknown>): string {
  return renderToString(
    createElement(EconomyCard, {
      locale: 'en',
      verse: { ...base, ...overrides },
      chains,
      onOpen: () => undefined,
    }),
  );
}

function order(html: string): number[] {
  return chains
    .map((chain) => ({ chainId: chain.chainId, at: html.indexOf(chain.name) }))
    .filter((entry) => entry.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((entry) => entry.chainId);
}

describe('EconomyCard chain row order', () => {
  it('leads with the governance chain when it landed', () => {
    const html = renderCard({
      governanceChain: 84532,
      deployedChainIds: [421614, 84532, 11155111],
    });
    expect(order(html)).toEqual([84532, 421614, 11155111]);
  });

  it('maps a mainnet governance id to its execution twin (1 -> Ethereum Sepolia)', () => {
    const html = renderCard({
      governanceChain: 1,
      deployedChainIds: [421614, 84532, 11155111],
    });
    expect(order(html)).toEqual([11155111, 421614, 84532]);
  });

  it('keeps the landed order when the governance id has no twin in the chain set', () => {
    const html = renderCard({
      governanceChain: 56,
      deployedChainIds: [421614, 84532, 11155111],
    });
    expect(order(html)).toEqual([421614, 84532, 11155111]);
  });

  it('keeps the landed order when the governance chain has not landed', () => {
    const html = renderCard({
      governanceChain: 84532,
      deployedChainIds: [421614, 11155111],
    });
    expect(order(html)).toEqual([421614, 11155111]);
  });
});
