// Shared Airdrop response fixtures for the unit suites. Every builder returns fresh objects
// and takes the per-suite values as explicit parameters so each suite keeps its own constants
// (fixture metadata caps, account address, protocol lists) without drifting copies.

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export type AirdropConfigFixtureOptions = {
  appDomain: string;
  distributor: string;
  credit: string;
  baseDistributor?: string;
  baseCredit?: string;
  ethereumCapWei: string;
  baseCapWei: string;
  solanaCapWei: string;
};

export function airdropConfigFixture(options: AirdropConfigFixtureOptions) {
  const {
    appDomain,
    distributor,
    credit,
    baseDistributor = `0x${'33'.repeat(20)}`,
    baseCredit = `0x${'44'.repeat(20)}`,
    ethereumCapWei,
    baseCapWei,
    solanaCapWei,
  } = options;
  return {
    environment: 'testnet' as const,
    appDomain,
    tokenSymbol: 'crUUSD' as const,
    decimals: 18 as const,
    campaignId: '1' as const,
    campaignStatus: 'active' as const,
    poolId: '1' as const,
    claimChains: [
      {
        key: 'ethereum' as const,
        chainId: 11155111,
        displayName: 'Ethereum Sepolia',
        enabled: true as const,
        status: 'active' as const,
        distributor,
        credit,
        startTime: 0,
        endTime: 0,
        capWei: ethereumCapWei,
      },
      {
        key: 'base' as const,
        chainId: 84532,
        displayName: 'Base Sepolia',
        enabled: true as const,
        status: 'active' as const,
        distributor: baseDistributor,
        credit: baseCredit,
        startTime: 0,
        endTime: 0,
        capWei: baseCapWei,
      },
    ],
    solana: {
      enabled: true,
      wallet: 'phantom' as const,
      status: 'active' as const,
      claimChainId: 11155111,
      poolId: '1',
      capWei: solanaCapWei,
    },
  };
}

export type AirdropAccountFixtureOptions = {
  account: string;
  amountWei?: string;
  protocols?: string[];
  solanaVouchers?: unknown[];
  overrides?: Record<string, unknown>;
};

export function airdropAccountFixture(options: AirdropAccountFixtureOptions) {
  const {
    account,
    amountWei = '10000000000000000000',
    protocols = [],
    solanaVouchers,
    overrides = {},
  } = options;
  return {
    environment: 'testnet' as const,
    campaignId: '1' as const,
    snapshotUtc: '2026-12-27T00:00:00.000Z',
    account,
    eligible: true,
    claimable: true,
    reasonCode: null,
    allocation: {
      amountUsd: '10',
      amountWei,
      tier: 'T4',
      primaryChain: 'ethereum' as const,
      protocols,
    },
    defaultTargetChainId: 11155111,
    lock: null,
    claimed: { status: 'unclaimed' as const, chainId: null, txHash: null },
    ...(solanaVouchers === undefined ? {} : { solanaVouchers }),
    ...overrides,
  };
}

export type AirdropSolanaAccountFixtureOptions = {
  solanaAddress: string;
  amountUsd?: string;
  amountWei: string;
  protocols?: string[];
  overrides?: Record<string, unknown>;
};

export function airdropSolanaAccountFixture(options: AirdropSolanaAccountFixtureOptions) {
  const { solanaAddress, amountUsd = '25', amountWei, protocols = [], overrides = {} } = options;
  return {
    environment: 'testnet' as const,
    poolId: '1' as const,
    solanaAddress,
    eligible: true,
    allocation: {
      amountUsd,
      amountWei,
      tier: 'T4',
      protocols,
    },
    ...overrides,
  };
}
