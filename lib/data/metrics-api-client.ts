import 'server-only';

import { randomUUID } from 'node:crypto';

import { z } from 'zod';

export const METRICS_API_BASE_PATH = '/v1/metrics';
export const METRICS_API_SCHEMA_VERSION = 1;
export const METRICS_API_PRICE_DECIMALS = 8;
export const METRICS_API_CLIENT_TIMEOUT_MS = 10_000;
export const METRICS_API_SORT_KEYS = [
  'createtime',
  'endtime',
  'unlocktime',
  'participants',
  'progress',
  'stakingapr',
  'treasury',
  'size',
  'marketcap',
  'volume',
] as const;
export const METRICS_API_ASSETS = ['UUSD', 'UETH', 'UBNB'] as const;

export type MetricsApiSortKey = (typeof METRICS_API_SORT_KEYS)[number];
export type MetricsApiAsset = (typeof METRICS_API_ASSETS)[number];
export type MetricsApiPriceTable = {
  UUSD: string | null;
  UETH: string | null;
  UBNB: string | null;
};

export type MetricsApiRankedRequest = {
  chainId: number;
  stage: string;
  mode: 'all' | 'fast' | 'normal';
  sort: string;
  order: 'asc' | 'desc';
  limit: number;
  overfetch: number;
  position: { seg: Record<string, { v: string; id: string } | null> } | null;
};

export type MetricsApiRankedResponse =
  | {
      kind: 'rows';
      sortApplied: MetricsApiSortKey;
      fallbackToDefault: boolean;
      rankedAssets: MetricsApiAsset[] | null;
      rows: Record<string, unknown>[];
      prices: MetricsApiPriceTable;
    }
  | { kind: 'fallback'; reason: 'unpriced-asset' };

export type MetricsApiErrorKind =
  | 'not_ready'
  | 'invalid_request'
  | 'timeout'
  | 'busy'
  | 'unauthorized'
  | 'unavailable'
  | 'protocol';

export class MetricsApiClientError extends Error {
  readonly kind: MetricsApiErrorKind;
  readonly code: string | null;

  constructor(kind: MetricsApiErrorKind, code: string | null = null) {
    super(`metrics api request failed: ${kind}`);
    this.name = 'MetricsApiClientError';
    this.kind = kind;
    this.code = code;
  }
}

export type MetricsApiClientConfig = {
  baseUrl: string;
  token: string;
  cfAccessClientId: string | null;
  cfAccessClientSecret: string | null;
  timeoutMs: number;
};

export type MetricsApiConfigResult =
  { ok: true; config: MetricsApiClientConfig } | { ok: false; reason: string };

const ENV_URL = 'OUTRUN_METRICS_API_URL';
const ENV_TOKEN = 'OUTRUN_METRICS_API_TOKEN';
const ENV_TIMEOUT = 'OUTRUN_METRICS_API_TIMEOUT_MS';

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

/** Parse and validate the API client env. Never includes secret values in the reason. */
export function loadMetricsApiConfig(
  env: Record<string, string | undefined> = process.env,
  options: { production?: boolean } = {},
): MetricsApiConfigResult {
  const rawUrl = (env[ENV_URL] ?? '').trim();
  if (rawUrl.length === 0) return { ok: false, reason: 'missing_url' };
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'invalid_url' };
  }
  if (parsed.search !== '' || parsed.hash !== '') return { ok: false, reason: 'invalid_url' };
  if (parsed.pathname !== '/' && parsed.pathname !== '')
    return { ok: false, reason: 'invalid_url' };
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'invalid_url' };
  }
  const production = options.production ?? env.NODE_ENV === 'production';
  if (production && parsed.protocol !== 'https:' && !isLoopbackHostname(parsed.hostname)) {
    return { ok: false, reason: 'insecure_url' };
  }
  const token = (env[ENV_TOKEN] ?? '').trim();
  if (token.length === 0) return { ok: false, reason: 'missing_token' };
  const cfId = (env.BACKEND_CF_ACCESS_CLIENT_ID ?? '').trim();
  const cfSecret = (env.BACKEND_CF_ACCESS_CLIENT_SECRET ?? '').trim();
  if ((cfId.length === 0) !== (cfSecret.length === 0)) {
    return { ok: false, reason: 'incomplete_cf_access' };
  }
  const rawTimeout = env[ENV_TIMEOUT]?.trim();
  let timeoutMs = METRICS_API_CLIENT_TIMEOUT_MS;
  if (rawTimeout !== undefined && rawTimeout.length > 0) {
    if (!/^[0-9]+$/.test(rawTimeout)) return { ok: false, reason: 'invalid_timeout' };
    timeoutMs = Number(rawTimeout);
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 60_000) {
      return { ok: false, reason: 'invalid_timeout' };
    }
  }
  return {
    ok: true,
    config: {
      baseUrl: `${parsed.protocol}//${parsed.host}`,
      token,
      cfAccessClientId: cfId.length > 0 ? cfId : null,
      cfAccessClientSecret: cfSecret.length > 0 ? cfSecret : null,
      timeoutMs,
    },
  };
}

export function hasMetricsApiIntent(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (env[ENV_URL] ?? '').trim().length > 0;
}

const priceStringSchema = z.string().regex(/^\d{1,78}(?:\.\d{1,8})?$/);

const pricesSchema = z
  .object({
    UUSD: priceStringSchema.nullable(),
    UETH: priceStringSchema.nullable(),
    UBNB: priceStringSchema.nullable(),
  })
  .strict();

const rankedRowsResponseSchema = z
  .object({
    schemaVersion: z.literal(METRICS_API_SCHEMA_VERSION),
    requestId: z.string().min(1),
    outcome: z.literal('rows'),
    sortApplied: z.enum(METRICS_API_SORT_KEYS),
    fallbackToDefault: z.boolean(),
    rankedAssets: z.array(z.enum(METRICS_API_ASSETS)).nullable(),
    rows: z.array(z.record(z.string(), z.unknown())),
    prices: pricesSchema,
  })
  .strict();

const rankedFallbackResponseSchema = z
  .object({
    schemaVersion: z.literal(METRICS_API_SCHEMA_VERSION),
    requestId: z.string().min(1),
    outcome: z.literal('fallback'),
    reason: z.literal('unpriced-asset'),
  })
  .strict();

const rankedResponseSchema = z.union([rankedRowsResponseSchema, rankedFallbackResponseSchema]);

const totalsResponseSchema = z
  .object({
    schemaVersion: z.literal(METRICS_API_SCHEMA_VERSION),
    requestId: z.string().min(1),
    deployedVerseCount: z.number().int().nonnegative(),
  })
  .strict();

const errorEnvelopeSchema = z
  .object({
    error: z.object({ code: z.string(), message: z.string() }).strict(),
    requestId: z.string().min(1),
  })
  .strict();

export type MetricsApiClient = {
  ranked(request: MetricsApiRankedRequest): Promise<MetricsApiRankedResponse>;
  totals(): Promise<{ deployedVerseCount: number }>;
};

type FetchLike = typeof fetch;

function mapErrorCode(code: string | null, status: number): MetricsApiErrorKind {
  switch (code) {
    case 'NOT_READY':
      return 'not_ready';
    case 'INVALID_REQUEST':
      return 'invalid_request';
    case 'TIMEOUT':
      return 'timeout';
    case 'BUSY':
      return 'busy';
    case 'UNAUTHORIZED':
      return 'unauthorized';
    case 'UNAVAILABLE':
      return 'unavailable';
    default:
      break;
  }
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 504) return 'timeout';
  if (status === 503) return 'unavailable';
  if (status >= 400 && status < 500) return 'invalid_request';
  return 'unavailable';
}

export function createMetricsApiClient(
  config: MetricsApiClientConfig,
  deps: { fetch?: FetchLike; requestId?: () => string } = {},
): MetricsApiClient {
  const fetchImpl = deps.fetch ?? fetch;
  const makeRequestId = deps.requestId ?? randomUUID;

  function headers(hasJsonBody: boolean): Record<string, string> {
    const out: Record<string, string> = {
      authorization: `Bearer ${config.token}`,
      accept: 'application/json',
      'x-request-id': makeRequestId(),
    };
    if (hasJsonBody) out['content-type'] = 'application/json';
    if (config.cfAccessClientId !== null && config.cfAccessClientSecret !== null) {
      out['CF-Access-Client-Id'] = config.cfAccessClientId;
      out['CF-Access-Client-Secret'] = config.cfAccessClientSecret;
    }
    return out;
  }

  async function request(
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown },
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${config.baseUrl}${METRICS_API_BASE_PATH}${path}`, {
        method: init.method,
        headers: headers(init.body !== undefined),
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch {
      throw new MetricsApiClientError('unavailable', 'network');
    }
    let parsedBody: unknown = null;
    try {
      parsedBody = await response.json();
    } catch {
      parsedBody = null;
    }
    if (!response.ok) {
      const envelope = errorEnvelopeSchema.safeParse(parsedBody);
      const code = envelope.success ? envelope.data.error.code : null;
      throw new MetricsApiClientError(mapErrorCode(code, response.status), code);
    }
    return parsedBody;
  }

  return {
    async ranked(input) {
      const body: Record<string, unknown> = {
        schemaVersion: METRICS_API_SCHEMA_VERSION,
        chainId: input.chainId,
        stage: input.stage,
        mode: input.mode,
        sort: input.sort,
        order: input.order,
        limit: input.limit,
        overfetch: input.overfetch,
      };
      if (input.position !== null) body.position = input.position;
      const raw = await request('/ranked', { method: 'POST', body });
      const parsed = rankedResponseSchema.safeParse(raw);
      if (!parsed.success) throw new MetricsApiClientError('protocol', 'schema');
      if (parsed.data.outcome === 'fallback') {
        return { kind: 'fallback', reason: parsed.data.reason };
      }
      return {
        kind: 'rows',
        sortApplied: parsed.data.sortApplied,
        fallbackToDefault: parsed.data.fallbackToDefault,
        rankedAssets: parsed.data.rankedAssets,
        rows: parsed.data.rows,
        prices: parsed.data.prices,
      };
    },
    async totals() {
      const raw = await request('/totals', { method: 'GET' });
      const parsed = totalsResponseSchema.safeParse(raw);
      if (!parsed.success) throw new MetricsApiClientError('protocol', 'schema');
      return { deployedVerseCount: parsed.data.deployedVerseCount };
    },
  };
}
