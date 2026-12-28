import 'server-only';

import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import {
  airdropAccountSchema,
  airdropAccountVouchersRequestSchema,
  airdropAccountVouchersResponseSchema,
  airdropConfigSchema,
  airdropErrorEnvelopeSchema,
  airdropSolanaAccountSchema,
  airdropSolanaLookupRequestSchema,
  airdropSolanaLookupResponseSchema,
  isAirdropErrorCode,
  merkleAuthorizationRequestSchema,
  merkleAuthorizationSchema,
  merkleClaimRequestSchema,
  merkleClaimResponseSchema,
  solanaBindingRequestSchema,
  solanaBindingResponseSchema,
  validateConfigAgainstServer,
  validateMerkleAuthorizationAgainstConfig,
  validateVoucherAuthorizationAgainstConfig,
  voucherAuthorizationRequestSchema,
  voucherAuthorizationSchema,
  voucherClaimRequestSchema,
  voucherClaimResponseSchema,
  type AirdropAccount,
  type AirdropAccountVouchersResponse,
  type AirdropConfig,
  type AirdropErrorCode,
  type AirdropSolanaAccount,
  type AirdropSolanaLookupResponse,
  type MerkleAuthorizationResponse,
  type MerkleClaimResponse,
  type SolanaBindingResponse,
  type VoucherAuthorizationResponse,
  type VoucherClaimResponse,
} from './types';

export const UPSTREAM_TIMEOUT_MS = 15_000;
const CONFIG_CACHE_TTL_MS = 5_000;

type ServerErrorCode = AirdropErrorCode | 'INTERNAL_ERROR';

export class AirdropServerError extends Error {
  readonly code: ServerErrorCode;
  readonly status: number;
  readonly requestId: string;
  readonly details: Record<string, unknown>;

  constructor(
    code: ServerErrorCode,
    status: number,
    message: string,
    requestId: string = randomUUID(),
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'AirdropServerError';
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.details = details;
  }
}

export interface ServerEnv {
  baseUrl: string;
  token: string;
  appDomain: string;
  environment: 'testnet';
}

export interface AirdropProxyContext {
  requestId?: string;
  clientIp?: string;
}

export function loadAirdropServerEnv(): ServerEnv {
  const baseUrl = process.env.CLAIM_API_URL?.trim() ?? '';
  const token = process.env.CLAIM_API_TOKEN?.trim() ?? '';
  const appDomain = process.env.CLAIM_APP_DOMAIN?.trim() ?? '';
  const environmentRaw = process.env.CLAIM_ENVIRONMENT?.trim() || 'testnet';
  if (baseUrl.length === 0 || token.length === 0 || appDomain.length === 0) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service is not configured',
      randomUUID(),
    );
  }
  if (environmentRaw !== 'testnet') {
    throw new AirdropServerError('CONFIG_MISMATCH', 503, 'Claim service environment is invalid');
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new AirdropServerError('CONFIG_MISMATCH', 503, 'Claim service URL is invalid');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AirdropServerError('CONFIG_MISMATCH', 503, 'Claim service URL is invalid');
  }
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(
    parsed.hostname.toLowerCase(),
  );
  if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:' && !loopback) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service URL must use HTTPS in production',
    );
  }
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    token,
    appDomain,
    environment: 'testnet',
  };
}

function narrowErrorCode(rawCode: string): ServerErrorCode {
  if (isAirdropErrorCode(rawCode)) return rawCode;
  if (rawCode === 'INTERNAL_ERROR') return 'INTERNAL_ERROR';
  return 'RPC_UNAVAILABLE';
}

async function upstreamRequest<T>(
  env: ServerEnv,
  path: string,
  schema: z.ZodType<T>,
  init: { method: 'GET' | 'POST'; body?: unknown; ctx?: AirdropProxyContext } = { method: 'GET' },
): Promise<T> {
  let response: Response;
  let text: string;
  const reqId = init.ctx?.requestId;
  try {
    response = await fetch(`${env.baseUrl}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${env.token}`,
        ...(reqId === undefined ? {} : { 'x-request-id': reqId }),
        ...(init.ctx?.clientIp === undefined ? {} : { 'x-forwarded-for': init.ctx.clientIp }),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    text = await response.text();
  } catch {
    throw new AirdropServerError('RPC_UNAVAILABLE', 503, 'Claim service is unavailable', reqId);
  }
  let parsedJson: unknown;
  try {
    parsedJson = text.length === 0 ? null : JSON.parse(text);
  } catch {
    throw new AirdropServerError(
      'RPC_UNAVAILABLE',
      503,
      'Claim service returned an invalid response',
      reqId,
    );
  }
  if (response.status !== 200) {
    const envelope = airdropErrorEnvelopeSchema.safeParse(parsedJson);
    if (response.status === 202) {
      if (!envelope.success) {
        throw new AirdropServerError(
          'RPC_UNAVAILABLE',
          503,
          'Claim service returned an invalid pending response',
        );
      }
      throw new AirdropServerError(
        narrowErrorCode(envelope.data.error.code),
        202,
        envelope.data.error.message,
        envelope.data.requestId,
        envelope.data.error.details,
      );
    }
    if (envelope.success) {
      throw new AirdropServerError(
        narrowErrorCode(envelope.data.error.code),
        response.status,
        envelope.data.error.message,
        envelope.data.requestId,
        envelope.data.error.details,
      );
    }
    throw new AirdropServerError(
      'RPC_UNAVAILABLE',
      response.status >= 500 ? 503 : response.status,
      'Claim service request failed',
      reqId,
    );
  }
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service response failed validation',
      reqId,
    );
  }
  return parsed.data;
}

async function fetchAirdropConfigFromUpstream(
  env: ServerEnv,
  ctx?: AirdropProxyContext,
): Promise<AirdropConfig> {
  const config = await upstreamRequest(env, '/v1/airdrop/config', airdropConfigSchema, {
    method: 'GET',
    ctx,
  });
  try {
    return validateConfigAgainstServer(config, {
      appDomain: env.appDomain,
      environment: env.environment,
    });
  } catch {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service config mismatch',
      ctx?.requestId,
    );
  }
}

export async function getAirdropConfig(ctx?: AirdropProxyContext): Promise<AirdropConfig> {
  const env = loadAirdropServerEnv();
  return fetchAirdropConfigFromUpstream(env, ctx);
}

let cachedConfig: { key: string; expiresAt: number; value: AirdropConfig } | null = null;
let inflightConfig: { key: string; promise: Promise<AirdropConfig> } | null = null;
let configCacheGeneration = 0;

function configCacheKey(env: ServerEnv): string {
  return `${env.baseUrl}|${env.appDomain}|${env.environment}`;
}

export function resetAirdropConfigCache(): void {
  cachedConfig = null;
  inflightConfig = null;
  configCacheGeneration += 1;
}

async function getCachedAirdropConfig(): Promise<AirdropConfig> {
  const env = loadAirdropServerEnv();
  const key = configCacheKey(env);
  if (cachedConfig !== null && cachedConfig.key === key && cachedConfig.expiresAt > Date.now()) {
    return cachedConfig.value;
  }
  if (inflightConfig !== null && inflightConfig.key === key) {
    return inflightConfig.promise;
  }
  const generation = configCacheGeneration;
  const promise = fetchAirdropConfigFromUpstream(env).then((value) => {
    if (generation === configCacheGeneration) {
      cachedConfig = { key, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS, value };
    }
    return value;
  });
  inflightConfig = { key, promise };
  const clear = (): void => {
    if (inflightConfig?.promise === promise) inflightConfig = null;
  };
  promise.then(clear, clear);
  return promise;
}

export function validateContext(body: { appDomain: string; environment: string }): ServerEnv {
  const env = loadAirdropServerEnv();
  if (body.appDomain !== env.appDomain || body.environment !== env.environment) {
    throw new AirdropServerError('CONFIG_MISMATCH', 503, 'Claim request context mismatch');
  }
  return env;
}

export async function getAirdropAccount(
  rawAddress: string,
  ctx?: AirdropProxyContext,
): Promise<AirdropAccount> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(rawAddress)) {
    throw new AirdropServerError('INVALID_REQUEST', 400, 'Invalid EVM address', ctx?.requestId);
  }
  const env = loadAirdropServerEnv();
  const account = await upstreamRequest(
    env,
    `/v1/airdrop/accounts/${encodeURIComponent(rawAddress.toLowerCase())}`,
    airdropAccountSchema,
    { method: 'GET', ctx },
  );
  if (account.account.toLowerCase() !== rawAddress.toLowerCase()) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service account mismatch',
      ctx?.requestId,
    );
  }
  const config = await getCachedAirdropConfig();
  const enabledChainIds = new Set(config.claimChains.map((chain) => chain.chainId));
  if (account.defaultTargetChainId !== null && !enabledChainIds.has(account.defaultTargetChainId)) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service target chain mismatch',
      ctx?.requestId,
    );
  }
  return account;
}

export async function getAirdropAccountVouchers(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<AirdropAccountVouchersResponse> {
  const parsedRequest = airdropAccountVouchersRequestSchema.safeParse(rawBody);
  if (!parsedRequest.success) {
    throw new AirdropServerError(
      'INVALID_REQUEST',
      400,
      'Invalid account vouchers lookup request',
      ctx?.requestId,
    );
  }
  const env = validateContext(parsedRequest.data);
  const response = await upstreamRequest(
    env,
    '/v1/airdrop/accounts/vouchers',
    airdropAccountVouchersResponseSchema,
    { method: 'POST', body: parsedRequest.data, ctx },
  );
  if (response.account.toLowerCase() !== parsedRequest.data.account.toLowerCase()) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service account voucher mismatch',
      ctx?.requestId,
    );
  }
  const config = await getCachedAirdropConfig();
  if (config.solana.enabled && config.solana.claimChainId !== null) {
    for (const voucher of response.solanaVouchers) {
      if (voucher.claimChainId !== config.solana.claimChainId) {
        throw new AirdropServerError(
          'CONFIG_MISMATCH',
          503,
          'Claim service voucher chain mismatch',
          ctx?.requestId,
        );
      }
    }
  }
  return response;
}

export async function getAirdropSolanaAccount(
  rawAddress: string,
  ctx?: AirdropProxyContext,
): Promise<AirdropSolanaAccount> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(rawAddress)) {
    throw new AirdropServerError('INVALID_REQUEST', 400, 'Invalid Solana address', ctx?.requestId);
  }
  const env = loadAirdropServerEnv();
  const account = await upstreamRequest(
    env,
    `/v1/airdrop/solana/${encodeURIComponent(rawAddress)}`,
    airdropSolanaAccountSchema,
    { method: 'GET', ctx },
  );
  if (account.solanaAddress !== rawAddress) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service Solana account mismatch',
      ctx?.requestId,
    );
  }
  return account;
}

export async function lookupAirdropSolanaBinding(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<AirdropSolanaLookupResponse> {
  const parsedRequest = airdropSolanaLookupRequestSchema.safeParse(rawBody);
  if (!parsedRequest.success) {
    throw new AirdropServerError(
      'INVALID_REQUEST',
      400,
      'Invalid Solana binding lookup request',
      ctx?.requestId,
    );
  }
  const env = validateContext(parsedRequest.data);
  const response = await upstreamRequest(
    env,
    '/v1/airdrop/solana/lookup',
    airdropSolanaLookupResponseSchema,
    { method: 'POST', body: parsedRequest.data, ctx },
  );
  if (response.solanaAddress !== parsedRequest.data.solanaAddress) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service Solana lookup mismatch',
      ctx?.requestId,
    );
  }
  const config = await getCachedAirdropConfig();
  if (
    config.solana.enabled &&
    config.solana.claimChainId !== null &&
    ((response.binding !== null && response.binding.claimChainId !== config.solana.claimChainId) ||
      (response.voucher !== null && response.voucher.claimChainId !== config.solana.claimChainId))
  ) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Claim service Solana chain mismatch',
      ctx?.requestId,
    );
  }
  return response;
}

export async function authorizeAirdropMerkle(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<MerkleAuthorizationResponse> {
  const parsedRequest = merkleAuthorizationRequestSchema.safeParse(rawBody);
  if (!parsedRequest.success) {
    throw new AirdropServerError(
      'INVALID_REQUEST',
      400,
      'Invalid merkle authorization request',
      ctx?.requestId,
    );
  }
  const env = validateContext(parsedRequest.data);
  const config = await getCachedAirdropConfig();
  if (!config.claimChains.some((chain) => chain.chainId === parsedRequest.data.targetChainId)) {
    throw new AirdropServerError(
      'CHAIN_NOT_SUPPORTED',
      422,
      'Merkle target chain is not enabled',
      ctx?.requestId,
    );
  }
  const response = await upstreamRequest(
    env,
    '/v1/airdrop/merkle/authorizations',
    merkleAuthorizationSchema,
    { method: 'POST', body: parsedRequest.data, ctx },
  );
  try {
    return validateMerkleAuthorizationAgainstConfig(response, config, {
      account: parsedRequest.data.account,
      targetChainId: parsedRequest.data.targetChainId,
      deadline: parsedRequest.data.deadline,
    });
  } catch {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Merkle authorization mismatch',
      ctx?.requestId,
    );
  }
}

export async function reportMerkleClaim(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<MerkleClaimResponse> {
  const parsedRequest = merkleClaimRequestSchema.safeParse(rawBody);
  if (!parsedRequest.success) {
    throw new AirdropServerError(
      'INVALID_REQUEST',
      400,
      'Invalid merkle claim request',
      ctx?.requestId,
    );
  }
  const env = loadAirdropServerEnv();
  const response = await upstreamRequest(
    env,
    '/v1/airdrop/merkle/claims',
    merkleClaimResponseSchema,
    { method: 'POST', body: parsedRequest.data, ctx },
  );
  if (
    response.account.toLowerCase() !== parsedRequest.data.account.toLowerCase() ||
    response.chainId !== parsedRequest.data.chainId ||
    response.txHash.toLowerCase() !== parsedRequest.data.txHash.toLowerCase()
  ) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Merkle claim response mismatch',
      ctx?.requestId,
    );
  }
  return response;
}

export async function bindAirdropSolana(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<SolanaBindingResponse> {
  const parsedRequest = solanaBindingRequestSchema.safeParse(rawBody);
  if (!parsedRequest.success) {
    throw new AirdropServerError(
      'INVALID_REQUEST',
      400,
      'Invalid Solana binding request',
      ctx?.requestId,
    );
  }
  const env = validateContext(parsedRequest.data);
  const config = await getCachedAirdropConfig();
  if (parsedRequest.data.targetChainId !== config.solana.claimChainId) {
    throw new AirdropServerError(
      'CHAIN_NOT_SUPPORTED',
      422,
      'Binding target chain is not enabled',
      ctx?.requestId,
    );
  }
  const response = await upstreamRequest(
    env,
    '/v1/airdrop/solana/bindings',
    solanaBindingResponseSchema,
    { method: 'POST', body: parsedRequest.data, ctx },
  );
  const binding = response.binding;
  if (
    binding.evmAddress.toLowerCase() !== parsedRequest.data.evmAddress.toLowerCase() ||
    binding.solanaAddress !== parsedRequest.data.solanaAddress ||
    binding.claimChainId !== config.solana.claimChainId ||
    binding.poolId !== config.solana.poolId
  ) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Solana binding response mismatch',
      ctx?.requestId,
    );
  }
  return response;
}

export async function authorizeAirdropVoucher(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<VoucherAuthorizationResponse> {
  const parsedRequest = voucherAuthorizationRequestSchema.safeParse(rawBody);
  if (!parsedRequest.success) {
    throw new AirdropServerError(
      'INVALID_REQUEST',
      400,
      'Invalid voucher authorization request',
      ctx?.requestId,
    );
  }
  const env = validateContext(parsedRequest.data);
  const config = await getCachedAirdropConfig();
  if (parsedRequest.data.targetChainId !== config.solana.claimChainId) {
    throw new AirdropServerError(
      'CHAIN_NOT_SUPPORTED',
      422,
      'Voucher target chain is not enabled',
      ctx?.requestId,
    );
  }
  const response = await upstreamRequest(
    env,
    '/v1/airdrop/vouchers/authorizations',
    voucherAuthorizationSchema,
    { method: 'POST', body: parsedRequest.data, ctx },
  );
  try {
    return validateVoucherAuthorizationAgainstConfig(response, config, {
      account: parsedRequest.data.account,
      voucherId: parsedRequest.data.voucherId,
      deadline: parsedRequest.data.deadline,
    });
  } catch {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Voucher authorization mismatch',
      ctx?.requestId,
    );
  }
}

export async function reportVoucherClaim(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<VoucherClaimResponse> {
  const parsedRequest = voucherClaimRequestSchema.safeParse(rawBody);
  if (!parsedRequest.success) {
    throw new AirdropServerError(
      'INVALID_REQUEST',
      400,
      'Invalid voucher claim request',
      ctx?.requestId,
    );
  }
  const env = loadAirdropServerEnv();
  const response = await upstreamRequest(
    env,
    '/v1/airdrop/vouchers/claims',
    voucherClaimResponseSchema,
    { method: 'POST', body: parsedRequest.data, ctx },
  );
  if (
    response.poolId !== parsedRequest.data.poolId ||
    response.voucherId.toLowerCase() !== parsedRequest.data.voucherId.toLowerCase() ||
    response.account.toLowerCase() !== parsedRequest.data.account.toLowerCase() ||
    response.chainId !== parsedRequest.data.chainId ||
    response.txHash.toLowerCase() !== parsedRequest.data.txHash.toLowerCase()
  ) {
    throw new AirdropServerError(
      'CONFIG_MISMATCH',
      503,
      'Voucher claim response mismatch',
      ctx?.requestId,
    );
  }
  return response;
}

export function airdropErrorResponse(
  error: unknown,
  fallbackRequestId?: string,
): {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  requestId: string;
} {
  if (error instanceof AirdropServerError) {
    const headers: Record<string, string> = {};
    if (error.code === 'RATE_LIMITED')
      headers['retry-after'] = String(error.details.retryAfter ?? 1);
    return {
      status: error.status,
      headers,
      requestId: fallbackRequestId ?? error.requestId,
      body: {
        error: { code: error.code, message: error.message, details: error.details },
        requestId: fallbackRequestId ?? error.requestId,
      },
    };
  }
  const requestId = fallbackRequestId ?? randomUUID();
  return {
    status: 500,
    requestId,
    body: {
      error: { code: 'INTERNAL_ERROR', message: 'Unexpected claim proxy error', details: {} },
      requestId,
    },
  };
}
