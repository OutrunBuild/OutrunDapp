import {
  AIRDROP_ACCOUNT_LOOKUP_TYPES,
  AIRDROP_DOMAIN_NAME,
  AIRDROP_DOMAIN_VERSION,
  CLAIM_CHAIN_INTENT_TYPES,
  VOUCHER_AUTHORIZATION_INTENT_TYPES,
} from './typed-data';
import type {
  AirdropAccount,
  AirdropAccountVouchersResponse,
  AirdropConfig,
  AirdropSolanaAccount,
  AirdropSolanaLookupResponse,
  MerkleAuthorizationResponse,
  MerkleClaimResponse,
  SolanaBindingResponse,
  VoucherAuthorizationResponse,
  VoucherClaimResponse,
} from './types';

export class AirdropClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId: string;
  readonly details: Record<string, unknown>;

  constructor(
    code: string,
    status: number,
    message: string,
    requestId = '',
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'AirdropClientError';
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.details = details;
  }
}

async function proxyRequest<T>(
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(path, {
      method: init.method ?? 'GET',
      headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: 'no-store',
    });
    text = await response.text();
  } catch {
    throw new AirdropClientError('RPC_UNAVAILABLE', 503, 'Airdrop service is unavailable');
  }
  let parsed: unknown;
  try {
    parsed = text.length === 0 ? null : (JSON.parse(text) as unknown);
  } catch {
    throw new AirdropClientError('RPC_UNAVAILABLE', response.status, 'Invalid claim response');
  }
  if (response.status !== 200) {
    const envelope = parsed as {
      error?: { code?: unknown; message?: unknown; details?: unknown };
      requestId?: unknown;
    };
    const hasEnvelope =
      envelope !== null && typeof envelope === 'object' && typeof envelope.error?.code === 'string';
    const code = hasEnvelope ? (envelope.error!.code as string) : 'RPC_UNAVAILABLE';
    const message =
      typeof envelope?.error?.message === 'string'
        ? envelope.error.message
        : 'Claim request failed';
    const requestId = typeof envelope?.requestId === 'string' ? envelope.requestId : '';
    const details =
      typeof envelope?.error?.details === 'object' && envelope.error.details !== null
        ? (envelope.error.details as Record<string, unknown>)
        : {};
    const status = response.status === 202 && !hasEnvelope ? 503 : response.status;
    throw new AirdropClientError(code, status, message, requestId, details);
  }
  return parsed as T;
}

export const fetchAirdropConfig = (): Promise<AirdropConfig> =>
  proxyRequest<AirdropConfig>('/api/airdrop/config');

export const fetchAirdropAccount = (address: string): Promise<AirdropAccount> =>
  proxyRequest<AirdropAccount>(
    `/api/airdrop/accounts/${encodeURIComponent(address.toLowerCase())}`,
  );

export const postAirdropAccountVouchers = (
  body: unknown,
): Promise<AirdropAccountVouchersResponse> =>
  proxyRequest<AirdropAccountVouchersResponse>('/api/airdrop/accounts/vouchers', {
    method: 'POST',
    body,
  });

export const fetchAirdropSolanaAccount = (address: string): Promise<AirdropSolanaAccount> =>
  proxyRequest<AirdropSolanaAccount>(`/api/airdrop/solana/${encodeURIComponent(address)}`);

export const postAirdropSolanaLookup = (body: unknown): Promise<AirdropSolanaLookupResponse> =>
  proxyRequest<AirdropSolanaLookupResponse>('/api/airdrop/solana/lookup', {
    method: 'POST',
    body,
  });
export const postMerkleAuthorization = (body: unknown): Promise<MerkleAuthorizationResponse> =>
  proxyRequest<MerkleAuthorizationResponse>('/api/airdrop/merkle/authorizations', {
    method: 'POST',
    body,
  });

export const postMerkleClaim = (body: unknown): Promise<MerkleClaimResponse> =>
  proxyRequest<MerkleClaimResponse>('/api/airdrop/merkle/claims', { method: 'POST', body });

export const postSolanaBinding = (body: unknown): Promise<SolanaBindingResponse> =>
  proxyRequest<SolanaBindingResponse>('/api/airdrop/solana/bindings', {
    method: 'POST',
    body,
  });

export const postVoucherAuthorization = (body: unknown): Promise<VoucherAuthorizationResponse> =>
  proxyRequest<VoucherAuthorizationResponse>('/api/airdrop/vouchers/authorizations', {
    method: 'POST',
    body,
  });

export const postVoucherClaim = (body: unknown): Promise<VoucherClaimResponse> =>
  proxyRequest<VoucherClaimResponse>('/api/airdrop/vouchers/claims', { method: 'POST', body });

export const AIRDROP_DEADLINE_SECONDS = 840;
export const AIRDROP_LOOKUP_DEADLINE_SECONDS = 540;

export function randomNonceHex(): `0x${string}` {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}` as `0x${string}`;
}

export function createDeadline(nowSeconds: number = Math.floor(Date.now() / 1000)): number {
  return nowSeconds + AIRDROP_DEADLINE_SECONDS;
}

export function createLookupDeadline(nowSeconds: number = Math.floor(Date.now() / 1000)): number {
  return nowSeconds + AIRDROP_LOOKUP_DEADLINE_SECONDS;
}

export function buildAccountLookupTypedData(input: {
  appDomain: string;
  environment: string;
  account: string;
  chainId: number;
  nonce: string;
  deadline: number;
}) {
  return {
    domain: {
      name: AIRDROP_DOMAIN_NAME,
      version: AIRDROP_DOMAIN_VERSION,
      chainId: input.chainId,
    },
    types: AIRDROP_ACCOUNT_LOOKUP_TYPES,
    primaryType: 'AirdropAccountLookup' as const,
    message: {
      appDomain: input.appDomain,
      environment: input.environment,
      account: input.account.toLowerCase(),
      nonce: input.nonce,
      deadline: String(input.deadline),
    },
  };
}

export function buildClaimChainIntentTypedData(input: {
  appDomain: string;
  environment: string;
  campaignId: string;
  account: string;
  targetChainId: number;
  nonce: string;
  deadline: number;
}) {
  const message = {
    appDomain: input.appDomain,
    environment: input.environment,
    campaignId: input.campaignId,
    account: input.account.toLowerCase(),
    targetChainId: String(input.targetChainId),
    nonce: input.nonce,
    deadline: String(input.deadline),
  };
  return {
    domain: {
      name: AIRDROP_DOMAIN_NAME,
      version: AIRDROP_DOMAIN_VERSION,
      chainId: input.targetChainId,
    },
    types: CLAIM_CHAIN_INTENT_TYPES,
    primaryType: 'ClaimChainIntent' as const,
    message,
  };
}

export function buildVoucherAuthorizationTypedData(input: {
  appDomain: string;
  environment: string;
  poolId: string;
  voucherId: string;
  account: string;
  targetChainId: number;
  nonce: string;
  deadline: number;
}) {
  return {
    domain: {
      name: AIRDROP_DOMAIN_NAME,
      version: AIRDROP_DOMAIN_VERSION,
      chainId: input.targetChainId,
    },
    types: VOUCHER_AUTHORIZATION_INTENT_TYPES,
    primaryType: 'VoucherAuthorizationIntent' as const,
    message: {
      appDomain: input.appDomain,
      environment: input.environment,
      poolId: input.poolId,
      voucherId: input.voucherId,
      account: input.account.toLowerCase(),
      targetChainId: String(input.targetChainId),
      nonce: input.nonce,
      deadline: String(input.deadline),
    },
  };
}

/** Fixed UTF-8 binding text: single \n separators, no trailing newline. */
export function buildBindingMessage(input: {
  appDomain: string;
  environment: string;
  poolId: string;
  solanaAddress: string;
  evmAddress: string;
  targetChainId: number;
  nonce: string;
  deadline: number;
}): string {
  return [
    'OutrunAirdropBinding',
    'version=1',
    `appDomain=${input.appDomain}`,
    `environment=${input.environment}`,
    `poolId=${input.poolId}`,
    `solanaAddress=${input.solanaAddress}`,
    `evmAddress=${input.evmAddress.toLowerCase()}`,
    `targetChainId=${input.targetChainId}`,
    `nonce=${input.nonce.toLowerCase()}`,
    `deadline=${input.deadline}`,
  ].join('\n');
}
/** Fixed UTF-8 Solana lookup text: single \n separators, no trailing newline. */
export function buildSolanaLookupMessage(input: {
  appDomain: string;
  environment: string;
  poolId: string;
  solanaAddress: string;
  nonce: string;
  deadline: number;
}): string {
  return [
    'OutrunAirdropLookup',
    'version=1',
    `appDomain=${input.appDomain}`,
    `environment=${input.environment}`,
    `poolId=${input.poolId}`,
    `solanaAddress=${input.solanaAddress}`,
    `nonce=${input.nonce.toLowerCase()}`,
    `deadline=${input.deadline}`,
  ].join('\n');
}
