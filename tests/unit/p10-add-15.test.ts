// add-15: the http Redis REST guard must accept bracketed IPv6 loopback hostnames.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkAirdropRateLimitAsync } from '../../lib/airdrop/rate-limit';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('airdrop rate limit — IPv6 loopback hostname', () => {
  it('accepts bracketed [::1] loopback for the http Redis REST guard', async () => {
    vi.stubEnv('AIRDROP_RATE_LIMIT_REDIS_REST_URL', 'http://[::1]:4177');
    vi.stubEnv('AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN', 'token');
    const result = await checkAirdropRateLimitAsync('key', {
      fetchImpl: async () =>
        new Response(JSON.stringify({ result: [1, 0] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(result.allowed).toBe(true);
  });
});
