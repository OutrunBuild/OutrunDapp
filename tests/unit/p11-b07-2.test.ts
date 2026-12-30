// @vitest-environment jsdom
// b07-2: scanVerseChain derived one `uAssetUsd` from lockedScopes[0]'s raiseAsset and assigned
// it to every locked verse on the chain. A chain can hold locked verses with different raise
// assets (UUSD/UETH/UBNB); each verse must be priced with its own raiseAsset's USD rate.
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
    symbol: 'VERSE',
    uAsset: addr('20'),
    memecoin: addr('21'),
    pol: addr('22'),
    pt: addr('23'),
    yt: addr('24'),
    userFund: 10n ** 18n,
    totalNormalFunds: 10n ** 18n,
    holdings: { pol: 10n ** 18n },
    pricePol: [10n ** 18n, 10n ** 18n],
    pricePt: [10n ** 18n, 10n ** 18n],
    priceMain: [10n ** 18n, 0n],
    ...overrides,
  };
}

afterEach(cleanup);

describe('p11 b07-2: per-verse raiseAsset USD rate', () => {
  it('prices a UETH locked verse at the UETH rate even when a UUSD verse is scanned first', async () => {
    const chain: ChainSpec = {
      chainId: 11155111,
      ethUsd: 2000,
      verses: [
        verse({
          id: '201',
          symbol: 'USDV',
          raiseAsset: 'UUSD',
          uAsset: addr('41'),
          memecoin: addr('42'),
          pol: addr('43'),
          pt: addr('44'),
          yt: addr('45'),
        }),
        verse({
          id: '202',
          symbol: 'ETHV',
          raiseAsset: 'UETH',
          uAsset: addr('51'),
          memecoin: addr('52'),
          pol: addr('53'),
          pt: addr('54'),
          yt: addr('55'),
        }),
      ],
    };
    H.world = makeWorld([chain]);
    const { view } = await renderLiveZone([chain]);
    expect(rowTotalText(view, 'USDV')).toBe('≈ $1');
    expect(rowTotalText(view, 'ETHV')).toContain('$2,000');
  }, 20000);

  it('prices a UUSD locked verse at $1 even when a UETH verse is scanned first', async () => {
    const chain: ChainSpec = {
      chainId: 11155111,
      ethUsd: 2000,
      verses: [
        verse({
          id: '203',
          symbol: 'ETHW',
          raiseAsset: 'UETH',
          uAsset: addr('61'),
          memecoin: addr('62'),
          pol: addr('63'),
          pt: addr('64'),
          yt: addr('65'),
        }),
        verse({
          id: '204',
          symbol: 'USDW',
          raiseAsset: 'UUSD',
          uAsset: addr('71'),
          memecoin: addr('72'),
          pol: addr('73'),
          pt: addr('74'),
          yt: addr('75'),
        }),
      ],
    };
    H.world = makeWorld([chain]);
    const { view } = await renderLiveZone([chain]);
    expect(rowTotalText(view, 'ETHW')).toContain('$2,000');
    expect(rowTotalText(view, 'USDW')).toBe('≈ $1');
  }, 20000);
});
