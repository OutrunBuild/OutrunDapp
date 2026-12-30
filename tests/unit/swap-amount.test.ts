import { describe, expect, it } from 'vitest';

import {
  cardAmountValid,
  cardSellDecimals,
  exceedsSwapLimit,
  poolLegInputBase,
} from '../../components/verse/swap-amount';

describe('cardSellDecimals', () => {
  it('prefers the exact probe, then the reserve Asset decimals, then the protocol constant', () => {
    expect(cardSellDecimals({ exactDecimals: 6, reserveDecimals: 18 })).toBe(6);
    expect(cardSellDecimals({ exactDecimals: null, reserveDecimals: 6 })).toBe(6);
    expect(cardSellDecimals({ exactDecimals: null, reserveDecimals: undefined })).toBe(18);
  });
});

describe('cardAmountValid', () => {
  it('rejects sub-unit dust even when the exact probe has not landed', () => {
    // Float-only positivity would keep these "valid" while the quote layer parses them to 0n
    // and never answers (permanent pending spinner).
    expect(cardAmountValid('0.0000001', { exactDecimals: null, reserveDecimals: 6 })).toBe(false);
    expect(
      cardAmountValid('0.0000000000000000001', {
        exactDecimals: null,
        reserveDecimals: undefined,
      }),
    ).toBe(false);
  });

  it('accepts one base unit on both leg kinds', () => {
    expect(cardAmountValid('0.000001', { exactDecimals: null, reserveDecimals: 6 })).toBe(true);
    expect(
      cardAmountValid('0.000000000000000001', {
        exactDecimals: null,
        reserveDecimals: undefined,
      }),
    ).toBe(true);
  });

  it('the exact probe wins over the Asset fallback', () => {
    // 18-dec exact read on a leg whose reserve Asset says 6: the live decimals decide validity.
    expect(cardAmountValid('0.0000001', { exactDecimals: 18, reserveDecimals: 6 })).toBe(true);
  });

  it('non-positive input stays invalid', () => {
    expect(cardAmountValid('', { exactDecimals: 18, reserveDecimals: undefined })).toBe(false);
    expect(cardAmountValid('0', { exactDecimals: 18, reserveDecimals: undefined })).toBe(false);
  });
});

// The router's int128 ceiling is measured on the POOL leg: a reserve buy spends the PSM's
// 18-dec face value, everything else spends the typed amount itself.
const CEILING_TOKENS = '170141183460469231731'; // ~2^127-1 base units at 18 decimals

describe('exceedsSwapLimit', () => {
  it('bounds the typed amount directly on the uAsset⇄memecoin legs', () => {
    expect(
      exceedsSwapLimit({
        amount: CEILING_TOKENS,
        direction: 'meme-to-stable',
        stableIsReserve: false,
        exactDecimals: 18,
        reserveDecimals: undefined,
      }),
    ).toBe(false);
    expect(
      exceedsSwapLimit({
        amount: '170141183460469231732',
        direction: 'meme-to-stable',
        stableIsReserve: false,
        exactDecimals: 18,
        reserveDecimals: undefined,
      }),
    ).toBe(true);
  });

  it('bounds the PSM face value, not the reserve amount, on a reserve buy', () => {
    // 1e18 USDC (6 dec) is 1e24 base units — far under the ceiling as a card amount — but the
    // PSM mints its 18-dec face (1e36) which is under too; 1e21 USDC passes the card leg
    // (1e27) yet the pool leg carries 1e39, above the ceiling.
    const below = poolLegInputBase({
      amount: '1000000000000000000',
      direction: 'stable-to-meme',
      stableIsReserve: true,
      exactDecimals: null,
      reserveDecimals: 6,
    });
    expect(below).toBe(10n ** 36n);
    expect(
      exceedsSwapLimit({
        amount: '1000000000000000000',
        direction: 'stable-to-meme',
        stableIsReserve: true,
        exactDecimals: null,
        reserveDecimals: 6,
      }),
    ).toBe(false);
    expect(
      exceedsSwapLimit({
        amount: '1000000000000000000000',
        direction: 'stable-to-meme',
        stableIsReserve: true,
        exactDecimals: null,
        reserveDecimals: 6,
      }),
    ).toBe(true);
  });

  it('does not apply the face rescale to a memecoin sell', () => {
    // Selling the memecoin: the card leg IS the pool leg, and the reserve (buy side) decimals
    // do not reach `cardSellDecimals` — the panel passes undefined there.
    expect(
      poolLegInputBase({
        amount: '1',
        direction: 'meme-to-stable',
        stableIsReserve: true,
        exactDecimals: null,
        reserveDecimals: undefined,
      }),
    ).toBe(10n ** 18n);
  });
});

describe('poolLegInputBase face scaling matches the parsed decimals', () => {
  it('rescales with the exact wallet read even when the Asset metadata disagrees', () => {
    // The on-chain PSM face scale reads the token's own decimals() (the live exact probe), so
    // the 18-dec face is 1e18 no matter what the cached reserve metadata says.
    expect(
      poolLegInputBase({
        amount: '1',
        direction: 'stable-to-meme',
        stableIsReserve: true,
        exactDecimals: 18,
        reserveDecimals: 6,
      }),
    ).toBe(10n ** 18n);
    expect(
      poolLegInputBase({
        amount: '1',
        direction: 'stable-to-meme',
        stableIsReserve: true,
        exactDecimals: 6,
        reserveDecimals: 18,
      }),
    ).toBe(10n ** 18n);
  });

  it('uses the exact read when reserve metadata carries no decimals', () => {
    expect(
      poolLegInputBase({
        amount: '1',
        direction: 'stable-to-meme',
        stableIsReserve: true,
        exactDecimals: 6,
        reserveDecimals: undefined,
      }),
    ).toBe(10n ** 18n);
    expect(
      poolLegInputBase({
        amount: '1',
        direction: 'stable-to-meme',
        stableIsReserve: true,
        exactDecimals: null,
        reserveDecimals: undefined,
      }),
    ).toBe(10n ** 18n);
  });

  it('applies the ceiling to the same face value the pool leg carries', () => {
    // Both sides agree on 6 decimals: the base is 1e6 larger than the 6-dec literal, and the
    // PSM face value is what the ceiling bounds. The mismatched metadata (18) must not turn
    // this over-ceiling amount into a false pass.
    expect(
      exceedsSwapLimit({
        amount: '170141183460469231732',
        direction: 'stable-to-meme',
        stableIsReserve: true,
        exactDecimals: 6,
        reserveDecimals: 18,
      }),
    ).toBe(true);
    expect(
      exceedsSwapLimit({
        amount: CEILING_TOKENS,
        direction: 'stable-to-meme',
        stableIsReserve: true,
        exactDecimals: 6,
        reserveDecimals: 18,
      }),
    ).toBe(false);
  });
});
