import 'server-only';

import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { serverDsn } from '../monitoring/csp-report';
import { scrubText } from '../monitoring/sanitize-event';
import { isEvmAddress } from '@/lib/web3/evm-address';
import { activeEnvironment } from '@/lib/web3/environment';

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

const UPSTREAM_TIMEOUT_MS = 15_000;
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

interface ServerEnv {
  baseUrl: string;
  token: string;
  appDomain: string;
  environment: 'testnet';
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}

interface AirdropProxyContext {
  requestId?: string;
  clientIp?: string;
}

function configMismatch(message: string, requestId?: string): AirdropServerError {
  return new AirdropServerError('CONFIG_MISMATCH', 503, message, requestId);
}

function parseRequest<S extends z.ZodType>(
  schema: S,
  rawBody: unknown,
  message: string,
  ctx?: AirdropProxyContext,
): { success: true; data: z.infer<S> } {
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AirdropServerError('INVALID_REQUEST', 400, message, ctx?.requestId);
  }
  return { success: true, data: parsed.data };
}

export function loadAirdropServerEnv(): ServerEnv {
  const baseUrl = process.env.AIRDROP_API_URL?.trim() ?? '';
  const token = process.env.AIRDROP_API_TOKEN?.trim() ?? '';
  const appDomain = process.env.AIRDROP_APP_DOMAIN?.trim() ?? '';
  const environmentRaw = process.env.AIRDROP_ENVIRONMENT?.trim() ?? '';
  const cfAccessClientId = process.env.BACKEND_CF_ACCESS_CLIENT_ID?.trim() || undefined;
  const cfAccessClientSecret = process.env.BACKEND_CF_ACCESS_CLIENT_SECRET?.trim() || undefined;
  if ((cfAccessClientId === undefined) !== (cfAccessClientSecret === undefined)) {
    throw configMismatch('Airdrop service Cloudflare Access credentials are incomplete');
  }
  if (baseUrl.length === 0 || token.length === 0 || appDomain.length === 0) {
    throw configMismatch('Airdrop service is not configured');
  }
  if (environmentRaw.length === 0) {
    throw configMismatch('Airdrop service environment is not configured');
  }
  if (environmentRaw !== 'testnet' || activeEnvironment !== 'testnet') {
    throw configMismatch('Airdrop service environment is invalid');
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw configMismatch('Airdrop service URL is invalid');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw configMismatch('Airdrop service URL is invalid');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase());
  if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:' && !loopback) {
    throw configMismatch('Airdrop service URL must use HTTPS in production');
  }
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    token,
    appDomain,
    environment: 'testnet',
    ...(cfAccessClientId === undefined ? {} : { cfAccessClientId }),
    ...(cfAccessClientSecret === undefined ? {} : { cfAccessClientSecret }),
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
        ...(env.cfAccessClientId === undefined || env.cfAccessClientSecret === undefined
          ? {}
          : {
              'CF-Access-Client-Id': env.cfAccessClientId,
              'CF-Access-Client-Secret': env.cfAccessClientSecret,
            }),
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
    throw new AirdropServerError('RPC_UNAVAILABLE', 503, 'Airdrop service is unavailable', reqId);
  }
  let parsedJson: unknown;
  try {
    parsedJson = text.length === 0 ? null : JSON.parse(text);
  } catch {
    throw new AirdropServerError(
      'RPC_UNAVAILABLE',
      503,
      'Airdrop service returned an invalid response',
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
          'Airdrop service returned an invalid pending response',
          reqId,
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
      'Airdrop service request failed',
      reqId,
    );
  }
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    throw configMismatch('Airdrop service response failed validation', reqId);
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
    throw configMismatch('Airdrop service config mismatch', ctx?.requestId);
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

export async function getCachedAirdropConfig(ctx?: AirdropProxyContext): Promise<AirdropConfig> {
  const env = loadAirdropServerEnv();
  const key = configCacheKey(env);
  if (cachedConfig !== null && cachedConfig.key === key && cachedConfig.expiresAt > Date.now()) {
    return cachedConfig.value;
  }
  if (inflightConfig !== null && inflightConfig.key === key) {
    return inflightConfig.promise;
  }
  const generation = configCacheGeneration;
  const promise = fetchAirdropConfigFromUpstream(env, ctx).then((value) => {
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

function validateContext(body: { appDomain: string; environment: string }): ServerEnv {
  const env = loadAirdropServerEnv();
  if (body.appDomain !== env.appDomain || body.environment !== env.environment) {
    throw configMismatch('Claim request context mismatch');
  }
  return env;
}

async function upstreamRequestWithConfig<T>(
  env: ServerEnv,
  path: string,
  schema: z.ZodType<T>,
  init: { method: 'GET' | 'POST'; body?: unknown; ctx?: AirdropProxyContext },
  assertResponse: (response: T) => void,
): Promise<{ response: T; config: AirdropConfig }> {
  const [upstreamResult, configResult] = await Promise.allSettled([
    upstreamRequest(env, path, schema, init),
    getCachedAirdropConfig(),
  ]);
  if (upstreamResult.status === 'rejected') {
    throw upstreamResult.reason;
  }
  assertResponse(upstreamResult.value);
  if (configResult.status === 'rejected') {
    throw configResult.reason;
  }
  return { response: upstreamResult.value, config: configResult.value };
}

export async function getAirdropAccount(
  rawAddress: string,
  ctx?: AirdropProxyContext,
): Promise<AirdropAccount> {
  if (!isEvmAddress(rawAddress)) {
    throw new AirdropServerError('INVALID_REQUEST', 400, 'Invalid EVM address', ctx?.requestId);
  }
  const env = loadAirdropServerEnv();
  const { response: account, config } = await upstreamRequestWithConfig(
    env,
    `/v1/airdrop/accounts/${encodeURIComponent(rawAddress.toLowerCase())}`,
    airdropAccountSchema,
    { method: 'GET', ctx },
    (candidate) => {
      if (candidate.account.toLowerCase() !== rawAddress.toLowerCase()) {
        throw configMismatch('Airdrop service account mismatch', ctx?.requestId);
      }
    },
  );
  const enabledChainIds = new Set(config.claimChains.map((chain) => chain.chainId));
  if (account.defaultTargetChainId !== null && !enabledChainIds.has(account.defaultTargetChainId)) {
    throw configMismatch('Airdrop service target chain mismatch', ctx?.requestId);
  }
  return account;
}

export async function getAirdropAccountVouchers(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<AirdropAccountVouchersResponse> {
  const parsedRequest = parseRequest(
    airdropAccountVouchersRequestSchema,
    rawBody,
    'Invalid account vouchers lookup request',
    ctx,
  );
  const env = validateContext(parsedRequest.data);
  const { response, config } = await upstreamRequestWithConfig(
    env,
    '/v1/airdrop/accounts/vouchers',
    airdropAccountVouchersResponseSchema,
    { method: 'POST', body: parsedRequest.data, ctx },
    (candidate) => {
      if (candidate.account.toLowerCase() !== parsedRequest.data.account.toLowerCase()) {
        throw configMismatch('Airdrop service account voucher mismatch', ctx?.requestId);
      }
    },
  );
  if (config.solana.enabled && config.solana.claimChainId !== null) {
    for (const voucher of response.solanaVouchers) {
      if (voucher.claimChainId !== config.solana.claimChainId) {
        throw configMismatch('Airdrop service voucher chain mismatch', ctx?.requestId);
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
    throw configMismatch('Airdrop service Solana account mismatch', ctx?.requestId);
  }
  return account;
}

export async function lookupAirdropSolanaBinding(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<AirdropSolanaLookupResponse> {
  const parsedRequest = parseRequest(
    airdropSolanaLookupRequestSchema,
    rawBody,
    'Invalid Solana binding lookup request',
    ctx,
  );
  const env = validateContext(parsedRequest.data);
  const { response, config } = await upstreamRequestWithConfig(
    env,
    '/v1/airdrop/solana/lookup',
    airdropSolanaLookupResponseSchema,
    { method: 'POST', body: parsedRequest.data, ctx },
    (candidate) => {
      if (candidate.solanaAddress !== parsedRequest.data.solanaAddress) {
        throw configMismatch('Airdrop service Solana lookup mismatch', ctx?.requestId);
      }
    },
  );
  if (
    config.solana.enabled &&
    config.solana.claimChainId !== null &&
    ((response.binding !== null && response.binding.claimChainId !== config.solana.claimChainId) ||
      (response.voucher !== null && response.voucher.claimChainId !== config.solana.claimChainId))
  ) {
    throw configMismatch('Airdrop service Solana chain mismatch', ctx?.requestId);
  }
  return response;
}

export async function authorizeAirdropMerkle(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<MerkleAuthorizationResponse> {
  const parsedRequest = parseRequest(
    merkleAuthorizationRequestSchema,
    rawBody,
    'Invalid merkle authorization request',
    ctx,
  );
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
    throw configMismatch('Merkle authorization mismatch', ctx?.requestId);
  }
}

export async function reportMerkleClaim(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<MerkleClaimResponse> {
  const parsedRequest = parseRequest(
    merkleClaimRequestSchema,
    rawBody,
    'Invalid merkle claim request',
    ctx,
  );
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
    throw configMismatch('Merkle claim response mismatch', ctx?.requestId);
  }
  return response;
}

export async function bindAirdropSolana(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<SolanaBindingResponse> {
  const parsedRequest = parseRequest(
    solanaBindingRequestSchema,
    rawBody,
    'Invalid Solana binding request',
    ctx,
  );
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
    throw configMismatch('Solana binding response mismatch', ctx?.requestId);
  }
  return response;
}

export async function authorizeAirdropVoucher(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<VoucherAuthorizationResponse> {
  const parsedRequest = parseRequest(
    voucherAuthorizationRequestSchema,
    rawBody,
    'Invalid voucher authorization request',
    ctx,
  );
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
    throw configMismatch('Voucher authorization mismatch', ctx?.requestId);
  }
}

export async function reportVoucherClaim(
  rawBody: unknown,
  ctx?: AirdropProxyContext,
): Promise<VoucherClaimResponse> {
  const parsedRequest = parseRequest(
    voucherClaimRequestSchema,
    rawBody,
    'Invalid voucher claim request',
    ctx,
  );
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
    throw configMismatch('Voucher claim response mismatch', ctx?.requestId);
  }
  return response;
}

function reportUnexpectedProxyError(error: unknown, requestId: string): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    `[airdrop] requestId=${requestId} unexpected airdrop proxy error: ${scrubText(message)}`,
  );
  if (!serverDsn()) return;
  void import('@sentry/nextjs')
    .then((Sentry) => {
      Sentry.captureException(error);
    })
    .catch(() => undefined);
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
  reportUnexpectedProxyError(error, requestId);
  return {
    status: 500,
    requestId,
    body: {
      error: { code: 'INTERNAL_ERROR', message: 'Unexpected airdrop proxy error', details: {} },
      requestId,
    },
  };
}
