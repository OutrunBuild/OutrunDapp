import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rateLimitMock = vi.hoisted(() => ({
  checkPair: vi.fn(),
}));

vi.mock('@/lib/airdrop/rate-limit', async () => {
  const actual = await vi.importActual<typeof import('@/lib/airdrop/rate-limit')>(
    '@/lib/airdrop/rate-limit',
  );
  return {
    ...actual,
    checkAirdropRateLimitPairAsync: rateLimitMock.checkPair,
  };
});

import { AirdropRateLimitBackendError } from '@/lib/airdrop/rate-limit';
import {
  CREATE_REFERRAL_CODE_TYPES,
  REFERRAL_CREATE_ACTION,
  REFERRAL_DOMAIN_NAME,
  REFERRAL_DOMAIN_VERSION,
} from '@/lib/referral/typed-data';
import { clearReferralServerCache } from '@/lib/referral/server';
import { REFERRAL_SHORT_CODE_PATTERN } from '@/lib/web3/referral-storage';
import { GET as getCodeRoute, POST as postCodeRoute } from '@/app/api/referral/code/route';
import { GET as resolveCodeRoute } from '@/app/api/referral/resolve/[code]/route';

const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const NONCE = `0x${'ab'.repeat(32)}`;
const SIGNATURE = `0x${'12'.repeat(65)}`;

describe('referral short-code API routes & cross-repo wire contract', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    clearReferralServerCache();
    rateLimitMock.checkPair.mockReset();
    rateLimitMock.checkPair.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    clearReferralServerCache();
  });

  it('matches vendored OutrunBackend referral-api.json contract constants', () => {
    const contract = JSON.parse(
      readFileSync(
        new URL('../../contracts/outrun-backend/referral-api.json', import.meta.url),
        'utf8',
      ),
    ) as {
      code: { pattern: string };
      eip712: {
        domainName: string;
        domainVersion: string;
        action: string;
        types: { CreateReferralCode: Array<{ name: string; type: string }> };
      };
    };
    expect(REFERRAL_SHORT_CODE_PATTERN.source).toBe(contract.code.pattern);
    expect(REFERRAL_DOMAIN_NAME).toBe(contract.eip712.domainName);
    expect(REFERRAL_DOMAIN_VERSION).toBe(contract.eip712.domainVersion);
    expect(REFERRAL_CREATE_ACTION).toBe(contract.eip712.action);
    expect([...CREATE_REFERRAL_CODE_TYPES.CreateReferralCode]).toEqual(
      contract.eip712.types.CreateReferralCode,
    );
  });

  it('GET /api/referral/code degrades cleanly when REFERRAL_API_URL is unconfigured', async () => {
    delete process.env.REFERRAL_API_URL;
    delete process.env.REFERRAL_API_TOKEN;
    delete process.env.REFERRAL_APP_DOMAIN;

    const res = await getCodeRoute(
      new Request(`https://outrun.build/api/referral/code?address=${ACCOUNT}`),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      configured: boolean;
      code: string | null;
      address: string;
    };
    expect(body.configured).toBe(false);
    expect(body.code).toBeNull();
    expect(body.address).toBe(ACCOUNT);
  });

  it('POST /api/referral/code forwards Bearer + CF-Access headers and fails closed on Redis outage', async () => {
    process.env.REFERRAL_API_URL = 'http://127.0.0.1:4178';
    process.env.REFERRAL_API_TOKEN = 'test-secret-token-value-1234567890';
    process.env.REFERRAL_APP_DOMAIN = 'outrun.build';
    process.env.BACKEND_CF_ACCESS_CLIENT_ID = 'cf-client-id';
    process.env.BACKEND_CF_ACCESS_CLIENT_SECRET = 'cf-client-secret';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'K9X2M7P4',
          address: ACCOUNT,
          createdAt: '2027-01-01T00:00:00.000000Z',
          created: true,
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      ),
    );

    const payload = {
      account: ACCOUNT,
      appDomain: 'outrun.build',
      chainId: 11155111,
      action: 'CREATE_REFERRAL_CODE',
      nonce: NONCE,
      deadline: 1_900_000_000,
      signature: SIGNATURE,
    };
    const res = await postCodeRoute(
      new Request('https://outrun.build/api/referral/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
        body: JSON.stringify(payload),
      }),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      code: 'K9X2M7P4',
      address: ACCOUNT,
      createdAt: '2027-01-01T00:00:00.000000Z',
      created: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0]!;
    const headers = init?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer test-secret-token-value-1234567890');
    expect(headers['CF-Access-Client-Id']).toBe('cf-client-id');
    expect(headers['CF-Access-Client-Secret']).toBe('cf-client-secret');

    // Redis outage on POST must fail closed with 503
    rateLimitMock.checkPair.mockRejectedValueOnce(new AirdropRateLimitBackendError('redis down'));
    const failClosed = await postCodeRoute(
      new Request('https://outrun.build/api/referral/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    );
    expect(failClosed.status).toBe(503);
  });

  it('GET /api/referral/resolve/[code] caches positive hits and does not cache 404', async () => {
    process.env.REFERRAL_API_URL = 'http://127.0.0.1:4178';
    process.env.REFERRAL_API_TOKEN = 'test-secret-token-value-1234567890';
    process.env.REFERRAL_APP_DOMAIN = 'outrun.build';

    // Invalid code -> 400
    const bad = await resolveCodeRoute(
      new Request('https://outrun.build/api/referral/resolve/INVALID!'),
      { params: Promise.resolve({ code: 'INVALID!' }) },
    );
    expect(bad.status).toBe(400);

    // 404 is not cached
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'not found' } }), {
          status: 404,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'K9X2M7P4',
            address: ACCOUNT,
            createdAt: '2027-01-01T00:00:00.000000Z',
          }),
          { status: 200 },
        ),
      );

    const miss = await resolveCodeRoute(
      new Request('https://outrun.build/api/referral/resolve/K9X2M7P4'),
      { params: Promise.resolve({ code: 'K9X2M7P4' }) },
    );
    expect(miss.status).toBe(404);
    expect(miss.headers.get('Cache-Control')).toBe('no-store');

    const hit1 = await resolveCodeRoute(
      new Request('https://outrun.build/api/referral/resolve/k9x2m7p4'),
      { params: Promise.resolve({ code: 'k9x2m7p4' }) },
    );
    expect(hit1.status).toBe(200);
    expect(hit1.headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect(await hit1.json()).toEqual({ code: 'K9X2M7P4', address: ACCOUNT });

    // Second hit served from positive LRU cache without hitting upstream
    const hit2 = await resolveCodeRoute(
      new Request('https://outrun.build/api/referral/resolve/K9X2M7P4'),
      { params: Promise.resolve({ code: 'K9X2M7P4' }) },
    );
    expect(hit2.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
