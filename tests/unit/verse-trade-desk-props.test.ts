// The trade desk takes the page's POL position and PSM reserves as props. The page already
// reads both for its own panels (PolPanel / LiquidityPanel, and the participation read the
// desk's swap reserves come from); a desk that fetched them again ran the reads twice per
// render, and its reserves read landed after the page fan-out settled — several serial PSM /
// stake-source rounds blocking the first screen.
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { sampleVerse } from '../support/verse';

const data = vi.hoisted(() => ({
  getPolPosition: vi.fn(async () => ({ polAddress: '0xdesk' })),
  getAssetUsdPrice: vi.fn(async () => 1),
  getParticipationOptions: vi.fn(async () => ({ reserves: [] })),
}));
vi.mock('@/lib/data/site-data', () => data);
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
  it('hands the swap panel the POL position and reserves the page passed in, reading none of its own', async () => {
    const pol = { polAddress: '0xpol', myPol: 7 };
    const reserves = [{ id: '0xreserve', symbol: 'USDC', sourceRef: 'test' }];

    const tree = await VerseTradeDesk({
      locale: 'en',
      verse,
      trade: { tokenStats: {}, candles: [], fineCandles: [] } as never,
      pol: pol as never,
      reserves,
    });

    const [swap] = findAll(tree, SwapPanel);
    expect(swap?.props.pol).toBe(pol);
    expect(swap?.props.reserves).toBe(reserves);
    expect(data.getPolPosition).not.toHaveBeenCalled();
    expect(data.getParticipationOptions).not.toHaveBeenCalled();
  });

  it('falls back to an empty reserve list when the page read failed', async () => {
    const tree = await VerseTradeDesk({
      locale: 'en',
      verse,
      trade: { tokenStats: {}, candles: [], fineCandles: [] } as never,
      pol: null,
      reserves: null,
    });

    const [swap] = findAll(tree, SwapPanel);
    expect(swap?.props.reserves).toEqual([]);
  });
});
