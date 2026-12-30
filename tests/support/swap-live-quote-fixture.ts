// Shared sell-context fixture for the swap live-quote suites. The type import is erased at
// runtime, so importing this module never merges a suite's isolated quoteCache module graph.
import type { SwapQuoteContext } from '../../components/verse/swap-live-quote';

export const POOL_KEY: SwapQuoteContext['key'] = {
  currency0: '0x00000000000000000000000000000000000000a1',
  currency1: '0x00000000000000000000000000000000000000b2',
  fee: 3_000,
  tickSpacing: 60,
  hooks: '0x00000000000000000000000000000000000000c3',
};

/** Memecoin → uAsset sell context; the card's stable leg is the only varying axis. */
export function sellContext(overrides: Partial<SwapQuoteContext> = {}): SwapQuoteContext {
  return {
    chainId: 8453,
    verseId: '1',
    reader: {} as SwapQuoteContext['reader'],
    router: '0x00000000000000000000000000000000000000f1',
    hook: '0x00000000000000000000000000000000000000c3',
    kernel: '0x00000000000000000000000000000000000000f3',
    manifestVersion: 'test',
    tokenIn: '0x00000000000000000000000000000000000000b2',
    tokenOut: '0x00000000000000000000000000000000000000a1',
    key: POOL_KEY,
    zeroForOne: false,
    decimalsIn: 18,
    decimalsOut: 18,
    cardDecimalsIn: 18,
    cardDecimalsOut: 18,
    amountIn: 12_345n,
    amount: '0.000000000000012345',
    ...overrides,
  };
}
