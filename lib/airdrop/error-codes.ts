// Airdrop protocol constants and error codes — pure TypeScript with zero runtime validation
// framework imports, safe to import from client components without pulling Zod into the
// browser bundle.

export const AIRDROP_STATUSES = [
  'active',
  'paused',
  'not_started',
  'ended',
  'unavailable',
] as const;
export type AirdropStatus = (typeof AIRDROP_STATUSES)[number];

export const AIRDROP_ERROR_CODES = [
  'INVALID_REQUEST',
  'INVALID_SIGNATURE',
  'INTENT_EXPIRED',
  'INTENT_REPLAY',
  'ELIGIBILITY_NOT_FOUND',
  'CHAIN_NOT_SUPPORTED',
  'CHAIN_LOCK_CONFLICT',
  'SNAPSHOT_NOT_ACTIVE',
  'CAMPAIGN_NOT_ACTIVE',
  'CAMPAIGN_PAUSED',
  'CAMPAIGN_NOT_STARTED',
  'CAMPAIGN_ENDED',
  'LOCKED_CHAIN_DISABLED',
  'NO_ACTIVE_CHAIN',
  'ALREADY_CLAIMED',
  'SOLANA_BINDING_CONFLICT',
  'SOLANA_BINDING_NOT_FOUND',
  'VOUCHER_NOT_FOUND',
  'VOUCHER_ALREADY_USED',
  'VOUCHER_POOL_PAUSED',
  'TX_PENDING',
  'TX_VERIFICATION_FAILED',
  'SIGNER_UNAVAILABLE',
  'RPC_UNAVAILABLE',
  'CONFIG_MISMATCH',
  'RATE_LIMITED',
  'UNAUTHORIZED',
  'NOT_FOUND',
] as const;
export type AirdropErrorCode = (typeof AIRDROP_ERROR_CODES)[number];

export const ACCOUNT_REASON_CODES = [
  'SNAPSHOT_NOT_ACTIVE',
  'ELIGIBILITY_NOT_FOUND',
  'ALREADY_CLAIMED',
  'SIGNER_UNAVAILABLE',
  'CONFIG_MISMATCH',
  'RPC_UNAVAILABLE',
  'LOCKED_CHAIN_DISABLED',
  'CAMPAIGN_PAUSED',
  'CAMPAIGN_NOT_STARTED',
  'CAMPAIGN_ENDED',
  'NO_ACTIVE_CHAIN',
] as const;
export type AccountReasonCode = (typeof ACCOUNT_REASON_CODES)[number];

export function isAirdropErrorCode(value: string): value is AirdropErrorCode {
  return (AIRDROP_ERROR_CODES as readonly string[]).includes(value);
}
