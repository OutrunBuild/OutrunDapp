// R2 logo store: env is the only switch (partial or malformed config stays unconfigured and never
// touches the network), bytes go to R2's S3 API under their content hash, and a rejected write
// stays a failure the route maps to 502.
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { storeLogoObject } from '@/lib/storage/r2-logo-store';
import type { LogoImageFormat } from '@/lib/storage/logo';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const FORMAT: LogoImageFormat = { ext: 'png', contentType: 'image/png' };
const SHA = createHash('sha256').update(PNG).digest('hex');

const ENV: Record<string, string> = {
  R2_ACCOUNT_ID: 'acc123',
  R2_ACCESS_KEY_ID: 'AKIAEXAMPLE',
  R2_SECRET_ACCESS_KEY: 'secret-example',
  R2_BUCKET_NAME: 'outrun-logos',
  R2_PUBLIC_BASE_URL: 'https://cdn.example.com',
};

function configure(overrides: Record<string, string> = {}) {
  for (const [key, value] of Object.entries({ ...ENV, ...overrides })) vi.stubEnv(key, value);
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('storeLogoObject', () => {
  it('is unconfigured without each required env var and never touches the network', async () => {
    for (const missing of Object.keys(ENV)) {
      configure({ [missing]: '' });
      expect(await storeLogoObject({ bytes: PNG, format: FORMAT })).toEqual({
        status: 'unconfigured',
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is unconfigured when the public base is not a clean https origin', async () => {
    for (const bad of [
      'http://cdn.example.com',
      'https://cdn.example.com?x=1',
      'https://cdn.example.com#frag',
      'not a url',
    ]) {
      configure({ R2_PUBLIC_BASE_URL: bad });
      expect(await storeLogoObject({ bytes: PNG, format: FORMAT })).toEqual({
        status: 'unconfigured',
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is unconfigured when the public url would overflow the on-chain uri cap', async () => {
    configure({ R2_PUBLIC_BASE_URL: 'https://cdn.example.com/' + 'a'.repeat(512) });
    expect(await storeLogoObject({ bytes: PNG, format: FORMAT })).toEqual({
      status: 'unconfigured',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a plain-http non-loopback endpoint but allows a loopback one', async () => {
    configure({ R2_ENDPOINT: 'http://10.0.0.5:9000' });
    expect(await storeLogoObject({ bytes: PNG, format: FORMAT })).toEqual({
      status: 'unconfigured',
    });
    expect(fetchMock).not.toHaveBeenCalled();

    configure({ R2_ENDPOINT: 'http://127.0.0.1:9000/' });
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    expect(await storeLogoObject({ bytes: PNG, format: FORMAT })).toEqual({
      status: 'ok',
      url: `https://cdn.example.com/token-logos/${SHA}.png`,
    });
    expect((fetchMock.mock.calls[0][0] as Request).url).toBe(
      `http://127.0.0.1:9000/outrun-logos/token-logos/${SHA}.png`,
    );
  });

  it('PUTs the bytes to the R2 S3 endpoint by content hash and returns the public url', async () => {
    configure({ R2_PUBLIC_BASE_URL: 'https://cdn.example.com/' });
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));

    expect(await storeLogoObject({ bytes: PNG, format: FORMAT })).toEqual({
      status: 'ok',
      url: `https://cdn.example.com/token-logos/${SHA}.png`,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = fetchMock.mock.calls[0][0] as Request;
    expect(request.method).toBe('PUT');
    expect(request.url).toBe(
      `https://acc123.r2.cloudflarestorage.com/outrun-logos/token-logos/${SHA}.png`,
    );
    expect(request.headers.get('content-type')).toBe('image/png');
    expect(request.headers.get('content-length')).toBe(String(PNG.byteLength));
    expect(request.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(request.headers.get('x-amz-content-sha256')).toBe('UNSIGNED-PAYLOAD');
    expect(request.headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/\d{8}\/auto\/s3\/aws4_request/,
    );
    expect(new Uint8Array(await request.arrayBuffer())).toEqual(PNG);
  });

  it('addresses identical bytes to the same key so repeat uploads reuse one object', async () => {
    configure();
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    const first = await storeLogoObject({ bytes: PNG, format: FORMAT });
    const second = await storeLogoObject({ bytes: PNG, format: FORMAT });
    expect(first).toEqual(second);
    expect((fetchMock.mock.calls[1][0] as Request).url).toBe(
      (fetchMock.mock.calls[0][0] as Request).url,
    );
  });

  it('reports upstream-error when R2 rejects the write', async () => {
    configure();
    fetchMock.mockResolvedValue(new Response(null, { status: 403 }));
    expect(await storeLogoObject({ bytes: PNG, format: FORMAT })).toEqual({
      status: 'upstream-error',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a 5xx once before reporting upstream-error (bounded retry)', async () => {
    configure();
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    expect(await storeLogoObject({ bytes: PNG, format: FORMAT })).toEqual({
      status: 'upstream-error',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('bounds the PUT with a timeout signal', async () => {
    configure();
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    await storeLogoObject({ bytes: PNG, format: FORMAT });
    expect(timeoutSpy).toHaveBeenCalledTimes(1);
    timeoutSpy.mockRestore();
  });

  it('reports upstream-error when the network call throws', async () => {
    configure();
    fetchMock.mockRejectedValue(new Error('network down'));
    expect(await storeLogoObject({ bytes: PNG, format: FORMAT })).toEqual({
      status: 'upstream-error',
    });
  });
});
