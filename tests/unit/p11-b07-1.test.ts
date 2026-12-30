// @vitest-environment jsdom
// b07-1: readUAssetUsd returned the current chain's nativeUsdFeed price for EVERY non-UUSD
// symbol. UBNB has no configured feed in this chain set and a null raiseAsset has no feed
// either; both must stay null (unpriced). docs/design-system/components.md:103:
// "uAsset USD=client Chainlink feed（UUSD=1 PSM 平价、UBNB 无 feed→null→部分和）".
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

function tokens(prefix: number) {
  const b = (n: number) => addr((prefix + n).toString(16).padStart(2, '0'));
  return { uAsset: b(0), memecoin: b(1), pol: b(2), pt: b(3), yt: b(4) };
}

afterEach(cleanup);

describe('p11 b07-1: readUAssetUsd symbol mapping', () => {
  it('prices UUSD at $1 and UETH on its feed chain from the feed (positive controls)', async () => {
    // One verse per chain so b07-2's mixed-raise-asset bug cannot interfere with the control.
    const usd: ChainSpec = {
      chainId: 421614,
      ethUsd: 3000,
      verses: [verse({ id: '101', symbol: 'USDV', raiseAsset: 'UUSD', ...tokens(0x30) })],
    };
    const eth: ChainSpec = {
      chainId: 11155111,
      ethUsd: 2000,
      verses: [verse({ id: '102', symbol: 'ETHV', raiseAsset: 'UETH', ...tokens(0x40) })],
    };
    H.world = makeWorld([usd, eth]);
    const { view } = await renderLiveZone([usd, eth]);
    expect(rowTotalText(view, 'USDV')).toBe('≈ $1');
    expect(rowTotalText(view, 'ETHV')).toBe('≈ $2,000');
  }, 20000);

  it('leaves a locked UBNB verse unpriced (UBNB has no feed) on a feed-bearing chain', async () => {
    const chain: ChainSpec = {
      chainId: 11155111,
      ethUsd: 2000,
      verses: [verse({ id: '103', symbol: 'UBNBV', raiseAsset: 'UBNB', ...tokens(0x50) })],
    };
    H.world = makeWorld([chain]);
    const { view } = await renderLiveZone([chain]);
    // Canonical getAssetUsdPrice('UBNB') === null → no USD total, never the ETH feed.
    expect(rowTotalText(view, 'UBNBV')).toBe('--');
  }, 20000);

  it('leaves a locked UBNB verse unpriced on Arbitrum Sepolia too (mock ETH feed is not UBNB)', async () => {
    const chain: ChainSpec = {
      chainId: 421614,
      ethUsd: 3000,
      verses: [verse({ id: '104', symbol: 'UBNBA', raiseAsset: 'UBNB', ...tokens(0x60) })],
    };
    H.world = makeWorld([chain]);
    const { view } = await renderLiveZone([chain]);
    expect(rowTotalText(view, 'UBNBA')).toBe('--');
  }, 20000);

  it('prices a null raiseAsset as null (never the local chain feed)', async () => {
    const chain: ChainSpec = {
      chainId: 11155111,
      ethUsd: 2000,
      verses: [verse({ id: '105', symbol: 'NULLV', raiseAsset: null, ...tokens(0x70) })],
    };
    H.world = makeWorld([chain]);
    const { view } = await renderLiveZone([chain]);
    expect(rowTotalText(view, 'NULLV')).toBe('--');
  }, 20000);

  it('prices UETH from its canonical 11155111 feed even when the verse lives on Arbitrum', async () => {
    const arb: ChainSpec = {
      chainId: 421614,
      ethUsd: 3000,
      verses: [verse({ id: '106', symbol: 'ETHARB', raiseAsset: 'UETH', ...tokens(0x80) })],
    };
    const ethFeed: ChainSpec = { chainId: 11155111, ethUsd: 2000, verses: [] };
    H.world = makeWorld([arb, ethFeed]);
    const { view } = await renderLiveZone([arb, ethFeed]);
    // Canonical server pricing maps UETH to the 11155111 feed; the Arbitrum native feed rate
    // (3000) must not be borrowed for UETH.
    expect(rowTotalText(view, 'ETHARB')).toBe('≈ $2,000');
  }, 20000);
});
