// Main-pool price derivation from the latest sqrtPriceX96. The pool token order and the two
// token decimals are the failure-prone parts: both orderings must yield "uAsset per memecoin",
// and a decimals mismatch must shift the price accordingly.
import { describe, expect, it } from 'vitest';

import { mainPoolPrice } from '../../../lib/data/onchain-source';

const MEME = '0x1111111111111111111111111111111111111111';
const UASSET = '0x2222222222222222222222222222222222222222';
const Q96 = 2n ** 96n;

describe('mainPoolPrice', () => {
  it('memecoin is token0: uAsset per memecoin from token1/token0', () => {
    // raw price 4 (token1 per token0), both 18 decimals -> 4 uAsset per memecoin
    const price = mainPoolPrice(
      { token0: MEME, token1: UASSET, sqrtPriceX96: 2n * Q96 },
      MEME,
      UASSET,
      18,
      18,
    );
    expect(price).toBeCloseTo(4, 9);
  });

  it('memecoin is token1: the ratio is inverted', () => {
    // raw price 4 (uAsset per memecoin in raw units, reversed roles) -> 0.25 uAsset per memecoin
    const price = mainPoolPrice(
      { token0: UASSET, token1: MEME, sqrtPriceX96: 2n * Q96 },
      MEME,
      UASSET,
      18,
      18,
    );
    expect(price).toBeCloseTo(0.25, 9);
  });

  it('applies the decimals difference to the human price', () => {
    // 6-decimal memecoin against an 18-decimal uAsset, target 2 uAsset per memecoin:
    // raw token1/token0 = 2 * 10^(18-6) = 2e12, sqrtPriceX96 = sqrt(2e12) * 2^96
    const sqrt = BigInt(Math.floor(Math.sqrt(2e12) * Number(Q96)));
    const price = mainPoolPrice(
      { token0: MEME, token1: UASSET, sqrtPriceX96: sqrt },
      MEME,
      UASSET,
      6,
      18,
    );
    expect(price).toBeCloseTo(2, 3);
  });

  it('fails closed on an unrelated pair or missing decimals', () => {
    expect(
      mainPoolPrice({ token0: MEME, token1: UASSET, sqrtPriceX96: Q96 }, null, UASSET, 18, 18),
    ).toBeNull();
    expect(
      mainPoolPrice({ token0: MEME, token1: UASSET, sqrtPriceX96: Q96 }, MEME, UASSET, null, 18),
    ).toBeNull();
    expect(
      mainPoolPrice(
        { token0: MEME, token1: '0x3333333333333333333333333333333333333333', sqrtPriceX96: Q96 },
        MEME,
        UASSET,
        18,
        18,
      ),
    ).toBeNull();
  });
});
