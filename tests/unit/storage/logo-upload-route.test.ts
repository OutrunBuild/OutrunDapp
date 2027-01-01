// POST /api/upload/logo: the token-logo relay validates the bytes before touching R2 and fails
// closed when storage or the shared rate-limit backend is unavailable (an open write relay would
// let anyone fill the bucket).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetAirdropRateLimit } from '@/lib/airdrop/rate-limit';
import { LOGO_UPLOAD_MAX_BYTES } from '@/lib/storage/logo';

const store = vi.hoisted(() => ({ storeLogoObject: vi.fn() }));

vi.mock('@/lib/storage/r2-logo-store', () => ({
  storeLogoObject: (input: unknown) => store.storeLogoObject(input),
}));

import { POST } from '@/app/api/upload/logo/route';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function post(body: BodyInit | null, headers: Record<string, string> = {}) {
  return POST(new Request('http://localhost/api/upload/logo', { method: 'POST', body, headers }));
}

beforeEach(() => {
  store.storeLogoObject.mockReset();
  store.storeLogoObject.mockResolvedValue({
    status: 'ok',
    url: 'https://cdn.example.com/token-logos/abc.webp',
  });
  resetAirdropRateLimit();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetAirdropRateLimit();
});

describe('req.create.logo-upload', () => {
  it('stores a valid image and returns its public HTTPS url', async () => {
    const res = await post(new Blob([PNG], { type: 'image/png' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://cdn.example.com/token-logos/abc.webp' });
    expect(store.storeLogoObject).toHaveBeenCalledTimes(1);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('rejects an unrecognized image type without calling storage (415)', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const res = await post(new Blob([svg], { type: 'image/svg+xml' }));
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_type' });
    expect(store.storeLogoObject).not.toHaveBeenCalled();
  });

  it('rejects an empty body (400)', async () => {
    const res = await post(new Blob([]));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'empty' });
  });

  it('rejects an oversized body declared by content-length (413)', async () => {
    const res = await post(new Blob([PNG]), {
      'content-length': String(LOGO_UPLOAD_MAX_BYTES + 1),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'too_large' });
    expect(store.storeLogoObject).not.toHaveBeenCalled();
  });

  it('fails closed when storage is unconfigured (503)', async () => {
    store.storeLogoObject.mockResolvedValue({ status: 'unconfigured' });
    const res = await post(new Blob([PNG]));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'storage_unavailable' });
  });

  it('fails closed when storage upstream errors (502)', async () => {
    store.storeLogoObject.mockResolvedValue({ status: 'upstream-error' });
    const res = await post(new Blob([PNG]));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'storage_unavailable' });
  });

  it('rate-limits repeated uploads from one caller (429) and surfaces Retry-After', async () => {
    vi.stubEnv('LOGO_UPLOAD_RATE_LIMIT_MAX', '1');
    const headers = { 'x-forwarded-for': '203.0.113.9' };
    const first = await post(new Blob([PNG]), headers);
    expect(first.status).toBe(200);
    const second = await post(new Blob([PNG]), headers);
    expect(second.status).toBe(429);
    expect(await second.json()).toEqual({ error: 'rate_limited' });
    expect(second.headers.get('retry-after')).toBeTruthy();
    expect(store.storeLogoObject).toHaveBeenCalledTimes(1);
  });
});
