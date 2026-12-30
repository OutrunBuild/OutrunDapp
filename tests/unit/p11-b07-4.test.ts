// @vitest-environment jsdom
// b07-4: own-added aux LP balances were stored as JS numbers under `ownLpBal${pool}`, but the
// valuation pass read them with n18() which only accepts bigint, so ownUnits was always
// [null,null,null] and ownAuxLpValueUAsset could never be non-null. Independently, ownBurn
// quotes existed only for pools with units > 0 while the fold mapped all three pools and
// required every() non-null.
import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  rowTotalText,
  makeWorld,
  renderLiveZone,
  type ChainSpec,
  type VerseSpec,
} from './p11-scan-harness';

const H = vi.hoisted(() => ({ world: null as unknown as ReturnType<typeof makeWorld> }));

vi.mock('../../components/global/wallet-provider-reader', () => ({
  browserReaderFor: (chainId: number) => H.world?.readers.get(chainId) ?? null,
}));
vi.mock('../../lib/web3/browser-rpc', () => ({
  browserReadChainIds: () => H.world?.chainIds ?? [],
}));
vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: '0x' + '11'.repeat(20),
    dispatchAccount: vi.fn(),
    reportProviderLimitation: vi.fn(),
  }),
}));
vi.mock('../../components/portfolio/participation-claim-dialog', () => ({
  ParticipationClaimDialog: () => null,
}));

const addr = (byte: string) => '0x' + byte.repeat(20);

function verse(overrides: Partial<VerseSpec>): VerseSpec {
  return {
    id: '1',
    symbol: 'OWNLP',
    uAsset: addr('20'),
    memecoin: addr('21'),
    pol: addr('22'),
    pt: addr('23'),
    yt: addr('24'),
    userFund: 10n ** 18n,
    totalNormalFunds: 10n ** 18n,
    auxLp: null,
    pricePol: [10n ** 18n, 10n ** 18n],
    pricePt: [10n ** 18n, 10n ** 18n],
    priceMain: [10n ** 18n, 0n],
    ...overrides,
  };
}

afterEach(cleanup);

describe('p11 b07-4: own-added aux LP valuation', () => {
  it('prices a single-pool own LP balance (wallet holds LP tokens, not all three pools)', async () => {
    const pol = addr('42');
    const uAsset = addr('40');
    const lp0 = addr('e0');
    const chain: ChainSpec = {
      chainId: 11155111,
      ethUsd: 2000,
      verses: [
        verse({
          id: '401',
          symbol: 'OWN1',
          raiseAsset: 'UUSD',
          uAsset,
          memecoin: addr('41'),
          pol,
          pt: addr('43'),
          yt: addr('44'),
          ownLpTokens: { 0: lp0, 1: addr('e1'), 2: addr('e2') },
          ownLpBalances: { 0: 2n * 10n ** 18n },
          quotes: {
            [`${pol.toLowerCase()}:${uAsset.toLowerCase()}:${2n * 10n ** 18n}`]: [
              3n * 10n ** 18n,
              4n * 10n ** 18n,
            ],
          },
        }),
      ],
    };
    H.world = makeWorld([chain]);
    const { view } = await renderLiveZone([chain]);
    expect(rowTotalText(view, 'OWN1')).toBe('≈ $7');
  }, 20000);

  it('sums own LP value across held pools (pools 0 and 2)', async () => {
    const pol = addr('52');
    const uAsset = addr('50');
    const pt = addr('53');
    const lp0 = addr('e2');
    const lp2 = addr('e4');
    const chain: ChainSpec = {
      chainId: 11155111,
      ethUsd: 2000,
      verses: [
        verse({
          id: '402',
          symbol: 'OWN2',
          raiseAsset: 'UUSD',
          uAsset,
          memecoin: addr('51'),
          pol,
          pt,
          yt: addr('54'),
          ownLpTokens: { 0: lp0, 1: addr('e3'), 2: lp2 },
          ownLpBalances: { 0: 2n * 10n ** 18n, 2: 3n * 10n ** 18n },
          quotes: {
            [`${pol.toLowerCase()}:${uAsset.toLowerCase()}:${2n * 10n ** 18n}`]: [
              3n * 10n ** 18n,
              4n * 10n ** 18n,
            ],
            [`${pt.toLowerCase()}:${pol.toLowerCase()}:${3n * 10n ** 18n}`]: [4n * 10n ** 18n, 0n],
          },
        }),
      ],
    };
    H.world = makeWorld([chain]);
    const { view } = await renderLiveZone([chain]);
    // Pool0 = 7, pool2 = 4 → 11 uAsset × $1. Pool1 unheld contributes 0.
    expect(rowTotalText(view, 'OWN2')).toBe('≈ $11');
  }, 20000);
});
