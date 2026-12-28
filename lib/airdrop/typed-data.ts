export const AIRDROP_DOMAIN_NAME = 'OutrunAirdrop';
export const AIRDROP_DOMAIN_VERSION = '1';

export const CLAIM_CHAIN_INTENT_TYPES = {
  ClaimChainIntent: [
    { name: 'appDomain', type: 'string' },
    { name: 'environment', type: 'string' },
    { name: 'campaignId', type: 'uint256' },
    { name: 'account', type: 'address' },
    { name: 'targetChainId', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const VOUCHER_AUTHORIZATION_INTENT_TYPES = {
  VoucherAuthorizationIntent: [
    { name: 'appDomain', type: 'string' },
    { name: 'environment', type: 'string' },
    { name: 'poolId', type: 'uint256' },
    { name: 'voucherId', type: 'bytes32' },
    { name: 'account', type: 'address' },
    { name: 'targetChainId', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const AIRDROP_ACCOUNT_LOOKUP_TYPES = {
  AirdropAccountLookup: [
    { name: 'appDomain', type: 'string' },
    { name: 'environment', type: 'string' },
    { name: 'account', type: 'address' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;
