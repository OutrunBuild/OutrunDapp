// @vitest-environment jsdom
// b07-3: aux LP shares are quoted only for pools with units > 0, but the std/lev aggregation
// mapped all three pools and required every() non-null. A zero-share pool (known value 0, not
// an unreadable leg) therefore nulled the ENTIRE LP share value even when the other pools have
// priced value.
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
    symbol: 'LP',
    uAsset: addr('20'),
    memecoin: addr('21'),
    pol: addr('22'),
    pt: addr('23'),
    yt: addr('24'),
    userFund: 10n ** 18n,
    totalNormalFunds: 10n ** 18n,
    pricePol: [10n ** 18n, 10n ** 18n],
    pricePt: [10n ** 18n, 10n ** 18n],
    priceMain: [10n ** 18n, 0n],
    ...overrides,
  };
}

afterEach(cleanup);

describe('p11 b07-3: zero-share aux pool', () => {
  it('prices all three pools when every pool has units (positive control)', async () => {
    const pol = addr('22');
    const uAsset = addr('20');
    const pt = addr('23');
    const chain: ChainSpec = {
      chainId: 11155111,
      ethUsd: 2000,
      verses: [
        verse({
          id: '301',
          symbol: 'ALLP',
          raiseAsset: 'UUSD',
          auxLp: [2n * 10n ** 18n, 5n * 10n ** 18n, 3n * 10n ** 18n],
          quotes: {
            [`${pol.toLowerCase()}:${uAsset.toLowerCase()}:${2n * 10n ** 18n}`]: [
              2n * 10n ** 18n,
              3n * 10n ** 18n,
            ],
            [`${pt.toLowerCase()}:${uAsset.toLowerCase()}:${5n * 10n ** 18n}`]: [
              1n * 10n ** 18n,
              2n * 10n ** 18n,
            ],
            [`${pt.toLowerCase()}:${pol.toLowerCase()}:${3n * 10n ** 18n}`]: [4n * 10n ** 18n, 0n],
          },
        }),
      ],
    };
    H.world = makeWorld([chain]);
    const { view } = await renderLiveZone([chain]);
    // 5 (pool0) + 3 (pool1) + 4 (pool2) = 12 uAsset × $1
    expect(rowTotalText(view, 'ALLP')).toBe('≈ $12');
  }, 20000);

  it('sums the priced pools when one pool share is zero', async () => {
    const pol = addr('32');
    const uAsset = addr('30');
    const pt = addr('33');
    const chain: ChainSpec = {
      chainId: 11155111,
      ethUsd: 2000,
      verses: [
        verse({
          id: '302',
          symbol: 'ZEROP',
          raiseAsset: 'UUSD',
          uAsset,
          memecoin: addr('31'),
          pol,
          pt,
          yt: addr('34'),
          auxLp: [2n * 10n ** 18n, 0n, 3n * 10n ** 18n],
          quotes: {
            [`${pol.toLowerCase()}:${uAsset.toLowerCase()}:${2n * 10n ** 18n}`]: [
              2n * 10n ** 18n,
              3n * 10n ** 18n,
            ],
            [`${pt.toLowerCase()}:${pol.toLowerCase()}:${3n * 10n ** 18n}`]: [4n * 10n ** 18n, 0n],
          },
        }),
      ],
    };
    H.world = makeWorld([chain]);
    const { view } = await renderLiveZone([chain]);
    // Pool 1 contributes 0 (zero units); pools 0 and 2 still total 5 + 4 = 9 uAsset.
    expect(rowTotalText(view, 'ZEROP')).toBe('≈ $9');
  }, 20000);
});
