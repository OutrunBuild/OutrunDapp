// Sample Verse rows for presentation tests. A plain object factory typed against the domain
// model — not a data source, not a snapshot: each test states only the fields its behaviour
// depends on and inherits deterministic defaults for the rest.
import type { ChainInfo, Verse } from '@/lib/data/site-data';
import { WALLET_CHAINS } from '@/lib/web3/wallet-chains';

// Derived from the wallet chain set, never hand copied: a copied list is how a retired testnet
// outlived its chain in these fixtures.
export const sampleChains: ChainInfo[] = WALLET_CHAINS.map((chain): ChainInfo => ({
  chainId: chain.id,
  name: chain.name,
  env: chain.testnet ? 'testnet' : 'mainnet',
  nativeSymbol: chain.nativeCurrency.symbol,
  sourceRef: 'test',
}));

export function sampleVerse(overrides: Partial<Verse> = {}): Verse {
  return {
    id: '1',
    sourceRef: 'test',
    name: 'Sample',
    symbol: 'SMPL',
    stage: 'genesis',
    governanceChain: 84532,
    governanceChainName: 'Base Sepolia',
    chainId: 84532,
    chainName: 'Base Sepolia',
    omniRaised: 0,
    omniParticipantCount: 0,
    omnichainIds: [84532],
    deployedChainIds: [84532],
    createdAt: '2026-10-01T00:00:00Z',
    participantCount: 0,
    description: null,
    socials: [],
    marketCapUsd: null,
    minSuccessThreshold: 20000,
    normalRaised: 0,
    leverageInterest: 0,
    preorderRaised: 0,
    participationSize: 0,
    participationSizeUsd: null,
    raiseAsset: 'UUSD',
    normalProgress: 0,
    leverageProgress: 0,
    preorderProgress: 0,
    endsAt: '2026-11-01T00:00:00Z',
    preorderCapacityRatio: null,
    leverageInterestRate: null,
    leverageDebtCap: null,
    leverageInterestRateWad: null,
    preorderCapRatioBps: null,
    preorderRemainingBase: null,
    fastGenesis: false,
    unlockTimeAt: null,
    volume24h: null,
    stakingApr: null,
    treasuryFundUsd: null,
    unlockedAt: null,
    currentPrice: null,
    change24h: null,
    memecoinAddress: null,
    markets: [],
    ...overrides,
  };
}
