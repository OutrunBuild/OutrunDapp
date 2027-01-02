import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import {
  METRICS_API_ASSETS,
  METRICS_API_BASE_PATH,
  METRICS_API_CLIENT_TIMEOUT_MS,
  METRICS_API_PRICE_DECIMALS,
  METRICS_API_SCHEMA_VERSION,
  METRICS_API_SORT_KEYS,
  MetricsApiClientError,
  createMetricsApiClient,
  loadMetricsApiConfig,
} from '../../../lib/data/metrics-api-client';

const BASE = 'https://metrics.example';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function rowsResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    requestId: 'req-1',
    outcome: 'rows',
    sortApplied: 'progress',
    fallbackToDefault: false,
    rankedAssets: null,
    rows: [{ verse_id: '1', sort_text: '5.000000' }],
    prices: { UUSD: '1.00000000', UETH: '2.00000000', UBNB: null },
    ...overrides,
  };
}

function config(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    OUTRUN_METRICS_API_URL: BASE,
    OUTRUN_METRICS_API_TOKEN: 'token',
    ...overrides,
  };
}

describe('metrics api client config', () => {
  it('accepts an origin URL with token and optional CF Access pair', () => {
    const result = loadMetricsApiConfig(
      config({
        BACKEND_CF_ACCESS_CLIENT_ID: 'id',
        BACKEND_CF_ACCESS_CLIENT_SECRET: 'secret',
        OUTRUN_METRICS_API_TIMEOUT_MS: '9000',
      }),
      { production: true },
    );
    expect(result).toEqual({
      ok: true,
      config: {
        baseUrl: BASE,
        token: 'token',
        cfAccessClientId: 'id',
        cfAccessClientSecret: 'secret',
        timeoutMs: 9_000,
      },
    });
  });

  it('allows loopback http in production but rejects non-loopback http', () => {
    expect(
      loadMetricsApiConfig(config({ OUTRUN_METRICS_API_URL: 'http://127.0.0.1:4181' }), {
        production: true,
      }).ok,
    ).toBe(true);
    const result = loadMetricsApiConfig(
      config({ OUTRUN_METRICS_API_URL: 'http://metrics.example' }),
      { production: true },
    );
    expect(result).toEqual({ ok: false, reason: 'insecure_url' });
  });

  it.each([
    ['missing_url', { OUTRUN_METRICS_API_URL: '' }],
    ['missing_token', { OUTRUN_METRICS_API_TOKEN: '' }],
    ['invalid_url', { OUTRUN_METRICS_API_URL: 'not a url' }],
    ['invalid_url', { OUTRUN_METRICS_API_URL: 'https://metrics.example/v1/metrics' }],
    ['invalid_url', { OUTRUN_METRICS_API_URL: 'https://user:pass@metrics.example' }],
    ['invalid_url', { OUTRUN_METRICS_API_URL: 'https://metrics.example?x=1' }],
    ['incomplete_cf_access', { BACKEND_CF_ACCESS_CLIENT_ID: 'id' }],
    ['invalid_timeout', { OUTRUN_METRICS_API_TIMEOUT_MS: 'abc' }],
    ['invalid_timeout', { OUTRUN_METRICS_API_TIMEOUT_MS: '500' }],
  ])('rejects %s', (reason, env) => {
    expect(loadMetricsApiConfig(config(env), { production: false })).toEqual({
      ok: false,
      reason,
    });
  });

  it('defaults the client timeout to 10s', () => {
    const result = loadMetricsApiConfig(config(), { production: false });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.timeoutMs).toBe(METRICS_API_CLIENT_TIMEOUT_MS);
  });
});

describe('metrics api client requests', () => {
  it('sends ranked requests with bearer, Access, request id, timeout, and redirect error', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse(rowsResponse({ rankedAssets: ['UUSD', 'UETH'] })),
    );
    const client = createMetricsApiClient(
      {
        baseUrl: BASE,
        token: 'token',
        cfAccessClientId: 'cf-id',
        cfAccessClientSecret: 'cf-secret',
        timeoutMs: 10_000,
      },
      { fetch: fetchMock as unknown as typeof fetch, requestId: () => 'req-test' },
    );
    const response = await client.ranked({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      limit: 24,
      overfetch: 8,
      position: { seg: { UUSD: { v: '10', id: '1' }, UETH: null, UBNB: null } },
    });
    expect(response).toMatchObject({
      kind: 'rows',
      sortApplied: 'progress',
      fallbackToDefault: false,
      rankedAssets: ['UUSD', 'UETH'],
      prices: { UUSD: '1.00000000', UETH: '2.00000000', UBNB: null },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}${METRICS_API_BASE_PATH}/ranked`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toMatchObject({
      authorization: 'Bearer token',
      'content-type': 'application/json',
      'x-request-id': 'req-test',
      'CF-Access-Client-Id': 'cf-id',
      'CF-Access-Client-Secret': 'cf-secret',
    });
    expect(JSON.parse(String(init.body))).toEqual({
      schemaVersion: 1,
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'marketcap',
      order: 'desc',
      limit: 24,
      overfetch: 8,
      position: { seg: { UUSD: { v: '10', id: '1' }, UETH: null, UBNB: null } },
    });
  });

  it('omits position for first pages and sends totals as GET without content-type', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      url.endsWith('/totals')
        ? jsonResponse({ schemaVersion: 1, requestId: 'r', deployedVerseCount: 3 })
        : jsonResponse(rowsResponse()),
    );
    const client = createMetricsApiClient(
      {
        baseUrl: BASE,
        token: 'token',
        cfAccessClientId: null,
        cfAccessClientSecret: null,
        timeoutMs: 10_000,
      },
      { fetch: fetchMock as unknown as typeof fetch },
    );
    await client.ranked({
      chainId: 421614,
      stage: 'genesis',
      mode: 'all',
      sort: 'createtime',
      order: 'desc',
      limit: 24,
      overfetch: 8,
      position: null,
    });
    const firstBody = JSON.parse(
      String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    ) as Record<string, unknown>;
    expect(firstBody.position).toBeUndefined();
    await expect(client.totals()).resolves.toEqual({ deployedVerseCount: 3 });
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}${METRICS_API_BASE_PATH}/totals`);
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>)['content-type']).toBeUndefined();
  });

  it('returns the unpriced-asset fallback response', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        schemaVersion: 1,
        requestId: 'r',
        outcome: 'fallback',
        reason: 'unpriced-asset',
      }),
    );
    const client = createMetricsApiClient(
      {
        baseUrl: BASE,
        token: 'token',
        cfAccessClientId: null,
        cfAccessClientSecret: null,
        timeoutMs: 10_000,
      },
      { fetch: fetchMock as unknown as typeof fetch },
    );
    await expect(
      client.ranked({
        chainId: 421614,
        stage: 'genesis',
        mode: 'all',
        sort: 'marketcap',
        order: 'desc',
        limit: 24,
        overfetch: 8,
        position: null,
      }),
    ).resolves.toEqual({ kind: 'fallback', reason: 'unpriced-asset' });
  });

  it.each([
    ['NOT_READY', 503, 'not_ready'],
    ['INVALID_REQUEST', 400, 'invalid_request'],
    ['TIMEOUT', 504, 'timeout'],
    ['BUSY', 503, 'busy'],
    ['UNAUTHORIZED', 401, 'unauthorized'],
    ['UNAVAILABLE', 503, 'unavailable'],
    ['INTERNAL_ERROR', 500, 'unavailable'],
  ])('maps %s error envelopes to %s', async (code, status, kind) => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { code, message: 'message' }, requestId: 'r' }, status),
    );
    const client = createMetricsApiClient(
      {
        baseUrl: BASE,
        token: 'token',
        cfAccessClientId: null,
        cfAccessClientSecret: null,
        timeoutMs: 10_000,
      },
      { fetch: fetchMock as unknown as typeof fetch },
    );
    await expect(client.totals()).rejects.toMatchObject({ kind, code });
  });

  it('maps network failures and malformed 200 bodies to classified errors', async () => {
    const rejectFetch = vi.fn(async () => {
      throw new TypeError('redirect');
    });
    const rejecting = createMetricsApiClient(
      {
        baseUrl: BASE,
        token: 'token',
        cfAccessClientId: null,
        cfAccessClientSecret: null,
        timeoutMs: 10_000,
      },
      { fetch: rejectFetch as unknown as typeof fetch },
    );
    await expect(rejecting.totals()).rejects.toMatchObject({ kind: 'unavailable' });

    const badSchema = createMetricsApiClient(
      {
        baseUrl: BASE,
        token: 'token',
        cfAccessClientId: null,
        cfAccessClientSecret: null,
        timeoutMs: 10_000,
      },
      {
        fetch: (async () =>
          jsonResponse({ schemaVersion: 1, outcome: 'rows' })) as unknown as typeof fetch,
      },
    );
    const error = await badSchema.totals().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MetricsApiClientError);
    expect((error as MetricsApiClientError).kind).toBe('protocol');
  });
});

describe('metrics api vendored fixture', () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL('../../../contracts/outrun-backend/metrics-api.json', import.meta.url),
      'utf8',
    ),
  ) as {
    basePath: string;
    schemaVersion: number;
    priceDecimals: number;
    assets: string[];
    sorts: Record<string, unknown>;
    limits: { clientTimeoutMs: number; requestTimeoutMs: number };
  };

  it('matches the client constants', () => {
    expect(fixture.basePath).toBe(METRICS_API_BASE_PATH);
    expect(fixture.schemaVersion).toBe(METRICS_API_SCHEMA_VERSION);
    expect(fixture.priceDecimals).toBe(METRICS_API_PRICE_DECIMALS);
    expect(fixture.assets).toEqual([...METRICS_API_ASSETS]);
    expect(Object.keys(fixture.sorts)).toEqual([...METRICS_API_SORT_KEYS]);
    expect(fixture.limits.clientTimeoutMs).toBe(METRICS_API_CLIENT_TIMEOUT_MS);
    expect(fixture.limits.requestTimeoutMs).toBeLessThan(fixture.limits.clientTimeoutMs);
  });
});
