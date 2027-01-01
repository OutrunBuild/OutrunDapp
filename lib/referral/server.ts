import 'server-only';

import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { parseReferralShortCode, parseReferrerParam } from '@/lib/web3/referral-storage';

const UPSTREAM_TIMEOUT_MS = 8_000;
const POSITIVE_CACHE_TTL_MS = 3_600_000;
const POSITIVE_CACHE_MAX_ENTRIES = 2_000;
const DEFAULT_ALLOWED_CHAIN_IDS = [1, 8453, 56, 11155111, 84532, 421614] as const;

export type ReferralServerErrorCode =
  | 'UNCONFIGURED'
  | 'INVALID_REQUEST'
  | 'INVALID_SIGNATURE'
  | 'EXPIRED_SIGNATURE'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'RATE_LIMIT_UNAVAILABLE'
  | 'SERVICE_UNAVAILABLE';

export class ReferralServerError extends Error {
  readonly code: ReferralServerErrorCode;
  readonly status: number;
  readonly requestId: string;
  readonly retryAfter?: number;

  constructor(
    code: ReferralServerErrorCode,
    status: number,
    message: string,
    requestId: string = randomUUID(),
    retryAfter?: number,
  ) {
    super(message);
    this.name = 'ReferralServerError';
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.retryAfter = retryAfter;
  }
}

interface ReferralServerEnv {
  baseUrl: string;
  token: string;
  appDomain: string;
  allowedChainIds: number[];
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}

function parseAllowedChainIdsEnv(raw: string | undefined): number[] {
  const trimmed = raw?.trim();
  if (!trimmed) return [...DEFAULT_ALLOWED_CHAIN_IDS];
  const ids: number[] = [];
  for (const part of trimmed.split(',')) {
    const item = part.trim();
    if (!/^[1-9][0-9]*$/.test(item)) return [...DEFAULT_ALLOWED_CHAIN_IDS];
    const value = Number(item);
    if (Number.isSafeInteger(value)) ids.push(value);
  }
  return ids.length > 0 ? ids : [...DEFAULT_ALLOWED_CHAIN_IDS];
}

export function loadReferralServerEnv(): ReferralServerEnv | null {
  const baseUrl = process.env.REFERRAL_API_URL?.trim() ?? '';
  const token = process.env.REFERRAL_API_TOKEN?.trim() ?? '';
  const appDomain = process.env.REFERRAL_APP_DOMAIN?.trim() ?? '';
  if (!baseUrl || !token || !appDomain) return null;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase());
  if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:' && !loopback) {
    return null;
  }
  const cfAccessClientId = process.env.BACKEND_CF_ACCESS_CLIENT_ID?.trim() || undefined;
  const cfAccessClientSecret = process.env.BACKEND_CF_ACCESS_CLIENT_SECRET?.trim() || undefined;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    token,
    appDomain,
    allowedChainIds: parseAllowedChainIdsEnv(process.env.REFERRAL_ALLOWED_CHAIN_IDS),
    cfAccessClientId,
    cfAccessClientSecret,
  };
}

const lookupCodeResponseSchema = z.object({
  code: z.string(),
  address: z.string(),
  createdAt: z.string(),
});

const lookupAccountResponseSchema = z.object({
  code: z.string().nullable(),
  address: z.string(),
  createdAt: z.string().nullable(),
});

const createCodeResponseSchema = z.object({
  code: z.string(),
  address: z.string(),
  createdAt: z.string(),
  created: z.boolean(),
});

const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
  requestId: z.string().optional(),
});

export interface ReferralCodeLookup {
  code: string;
  address: `0x${string}`;
  createdAt: string;
}

export interface ReferralAccountCodeResult {
  configured: boolean;
  code: string | null;
  address: `0x${string}`;
  createdAt: string | null;
  appDomain: string | null;
  allowedChainIds: number[];
}

export interface CreateReferralCodeInput {
  account: string;
  appDomain: string;
  chainId: number;
  action: 'CREATE_REFERRAL_CODE';
  nonce: string;
  deadline: number;
  signature: string;
}

export interface CreateReferralCodeOutput {
  code: string;
  address: `0x${string}`;
  createdAt: string;
  created: boolean;
}

// Positive-only LRU cache (code -> resolved address). 404s are never cached so newly created
// short codes resolve immediately across requests.
const positiveCodeCache = new Map<
  string,
  { address: `0x${string}`; createdAt: string; expiresAt: number }
>();

export function clearReferralServerCache(): void {
  positiveCodeCache.clear();
}

function readCachedCode(code: string): ReferralCodeLookup | null {
  const entry = positiveCodeCache.get(code);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    positiveCodeCache.delete(code);
    return null;
  }
  positiveCodeCache.delete(code);
  positiveCodeCache.set(code, entry);
  return { code, address: entry.address, createdAt: entry.createdAt };
}

function writeCachedCode(code: string, address: `0x${string}`, createdAt: string): void {
  if (positiveCodeCache.has(code)) {
    positiveCodeCache.delete(code);
  } else if (positiveCodeCache.size >= POSITIVE_CACHE_MAX_ENTRIES) {
    const oldest = positiveCodeCache.keys().next().value as string | undefined;
    if (oldest !== undefined) positiveCodeCache.delete(oldest);
  }
  positiveCodeCache.set(code, {
    address,
    createdAt,
    expiresAt: Date.now() + POSITIVE_CACHE_TTL_MS,
  });
}

function mapUpstreamErrorCode(raw: string): ReferralServerErrorCode {
  switch (raw) {
    case 'INVALID_REQUEST':
    case 'INVALID_SIGNATURE':
    case 'EXPIRED_SIGNATURE':
    case 'NOT_FOUND':
    case 'RATE_LIMITED':
    case 'RATE_LIMIT_UNAVAILABLE':
      return raw;
    default:
      return 'SERVICE_UNAVAILABLE';
  }
}

async function upstreamFetch<T>(
  env: ReferralServerEnv,
  path: string,
  schema: z.ZodType<T>,
  init: {
    method: 'GET' | 'POST';
    body?: unknown;
    requestId?: string;
    clientIp?: string;
  },
): Promise<{ status: number; data: T }> {
  const reqId = init.requestId ?? randomUUID();
  const headers: Record<string, string> = {
    authorization: `Bearer ${env.token}`,
    'x-request-id': reqId,
  };
  if (env.cfAccessClientId && env.cfAccessClientSecret) {
    headers['CF-Access-Client-Id'] = env.cfAccessClientId;
    headers['CF-Access-Client-Secret'] = env.cfAccessClientSecret;
  }
  if (init.clientIp) {
    headers['x-forwarded-for'] = init.clientIp;
  }
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
  }

  let response: Response;
  let text: string;
  try {
    response = await fetch(`${env.baseUrl}${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    text = await response.text();
  } catch {
    throw new ReferralServerError(
      'SERVICE_UNAVAILABLE',
      503,
      'Referral service is unavailable',
      reqId,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = text.length === 0 ? null : JSON.parse(text);
  } catch {
    throw new ReferralServerError(
      'SERVICE_UNAVAILABLE',
      503,
      'Referral service returned an invalid response',
      reqId,
    );
  }

  if (response.status !== 200 && response.status !== 201) {
    const envelope = errorEnvelopeSchema.safeParse(parsedJson);
    if (envelope.success) {
      const retryRaw = envelope.data.error.details?.retryAfter;
      const retryAfter =
        typeof retryRaw === 'number' && Number.isFinite(retryRaw) ? retryRaw : undefined;
      const code = mapUpstreamErrorCode(envelope.data.error.code);
      const status = response.status >= 500 ? 503 : response.status;
      throw new ReferralServerError(
        code,
        status,
        envelope.data.error.message,
        envelope.data.requestId ?? reqId,
        retryAfter,
      );
    }
    throw new ReferralServerError(
      response.status === 404 ? 'NOT_FOUND' : 'SERVICE_UNAVAILABLE',
      response.status === 404 ? 404 : response.status >= 500 ? 503 : response.status,
      'Referral service request failed',
      reqId,
    );
  }

  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new ReferralServerError(
      'SERVICE_UNAVAILABLE',
      503,
      'Referral service response failed validation',
      reqId,
    );
  }
  return { status: response.status, data: parsed.data };
}

/**
 * Resolve an 8-character Crockford Base32 short code to its checksummed EVM referrer address.
 * Returns null when the code is invalid, not found, or the referral API is unconfigured/unavailable.
 */
export async function lookupReferralCode(
  rawCode: string,
  options?: { requestId?: string; clientIp?: string },
): Promise<ReferralCodeLookup | null> {
  const code = parseReferralShortCode(rawCode);
  if (!code) return null;
  const cached = readCachedCode(code);
  if (cached) return cached;
  const env = loadReferralServerEnv();
  if (!env) return null;
  try {
    const { data } = await upstreamFetch(
      env,
      `/v1/referral/codes/${encodeURIComponent(code)}`,
      lookupCodeResponseSchema,
      { method: 'GET', requestId: options?.requestId, clientIp: options?.clientIp },
    );
    const normalizedCode = parseReferralShortCode(data.code);
    const normalizedAddress = parseReferrerParam(data.address);
    if (!normalizedCode || !normalizedAddress) return null;
    writeCachedCode(normalizedCode, normalizedAddress, data.createdAt);
    return { code: normalizedCode, address: normalizedAddress, createdAt: data.createdAt };
  } catch (error) {
    if (error instanceof ReferralServerError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
}

/** Look up an account's existing referral short code and signing config. */
export async function lookupAccountReferralCode(
  rawAddress: string,
  options?: { requestId?: string; clientIp?: string },
): Promise<ReferralAccountCodeResult> {
  const address = parseReferrerParam(rawAddress);
  if (!address) {
    throw new ReferralServerError(
      'INVALID_REQUEST',
      400,
      'Invalid EVM address',
      options?.requestId,
    );
  }
  const env = loadReferralServerEnv();
  if (!env) {
    return {
      configured: false,
      code: null,
      address,
      createdAt: null,
      appDomain: null,
      allowedChainIds: [...DEFAULT_ALLOWED_CHAIN_IDS],
    };
  }
  const { data } = await upstreamFetch(
    env,
    `/v1/referral/accounts/${encodeURIComponent(address)}`,
    lookupAccountResponseSchema,
    { method: 'GET', requestId: options?.requestId, clientIp: options?.clientIp },
  );
  const code = parseReferralShortCode(data.code);
  if (code && data.createdAt) {
    writeCachedCode(code, address, data.createdAt);
  }
  return {
    configured: true,
    code,
    address,
    createdAt: code ? data.createdAt : null,
    appDomain: env.appDomain,
    allowedChainIds: env.allowedChainIds,
  };
}

/** Forward a wallet-signed EIP-712 creation proof to OutrunBackend. */
export async function createAccountReferralCode(
  input: CreateReferralCodeInput,
  options?: { requestId?: string; clientIp?: string },
): Promise<{ status: number; result: CreateReferralCodeOutput }> {
  const env = loadReferralServerEnv();
  if (!env) {
    throw new ReferralServerError(
      'UNCONFIGURED',
      503,
      'Referral short-code service is not configured',
      options?.requestId,
    );
  }
  const { status, data } = await upstreamFetch(
    env,
    '/v1/referral/codes',
    createCodeResponseSchema,
    {
      method: 'POST',
      body: input,
      requestId: options?.requestId,
      clientIp: options?.clientIp,
    },
  );
  const code = parseReferralShortCode(data.code);
  const address = parseReferrerParam(data.address);
  if (!code || !address) {
    throw new ReferralServerError(
      'SERVICE_UNAVAILABLE',
      503,
      'Referral service returned malformed code record',
      options?.requestId,
    );
  }
  writeCachedCode(code, address, data.createdAt);
  return {
    status,
    result: { code, address, createdAt: data.createdAt, created: data.created },
  };
}
