// The trade desk takes the page's POL position as a prop. The page already reads it for its own
// panels (PolPanel / LiquidityPanel); a desk that fetched it again ran getPolPosition twice per
// render and, without ?chain=, assembled a second loadVerse row through a different cache slot.
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { sampleVerse } from '../support/verse';

const data = vi.hoisted(() => ({
  getPolPosition: vi.fn(async () => ({ polAddress: '0xdesk' })),
  getAssetUsdPrice: vi.fn(async () => 1),
  getParticipationOptions: vi.fn(async () => ({ reserves: [] })),
}));
vi.mock('@/lib/data/site-data', () => data);
vi.mock('@/lib/web3/chains', () => ({ executionChainId: (chainId: number) => chainId }));
// Only the element type matters here: the swap panel is what receives the position.
vi.mock('@/components/verse/swap-panel', () => ({ SwapPanel: () => null }));

import { VerseTradeDesk } from '@/components/verse/verse-trade-desk';
import { SwapPanel } from '@/components/verse/swap-panel';

type El = ReactElement<Record<string, unknown>>;

/** Every element of `type` in a server component's output, depth-first. */
function findAll(node: ReactNode, type: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, type));
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return node.type === type ? [node] : findAll(node.props.children as ReactNode, type);
}

const verse = sampleVerse({ chainId: 421614, stage: 'unlocked', raiseAsset: 'UUSD' });

describe('trade desk data', () => {
  it('hands the swap panel the POL position the page passed in, reading none of its own', async () => {
    const pol = { polAddress: '0xpol', myPol: 7 };

    const tree = await VerseTradeDesk({
      locale: 'en',
      verse,
      trade: { tokenStats: {}, candles: [], fineCandles: [] } as never,
      pol: pol as never,
    });

    const [swap] = findAll(tree, SwapPanel);
    expect(swap?.props.pol).toBe(pol);
    expect(data.getPolPosition).not.toHaveBeenCalled();
  });
});
