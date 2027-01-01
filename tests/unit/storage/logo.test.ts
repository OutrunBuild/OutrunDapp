// Token-logo storage primitives: image format is detected from magic bytes (the declared
// Content-Type is never trusted), the object key is content-addressed, and the stored URL is
// validated against the on-chain `uri` budget (HTTPS, no credentials, ≤512 bytes).
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  detectLogoImageFormat,
  logoObjectKey,
  logoUriOk,
  uploadLogoBlob,
  LOGO_URI_MAX_BYTES,
  LOGO_UPLOAD_TIMEOUT_MS,
} from '@/lib/storage/logo';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

describe('detectLogoImageFormat', () => {
  it('recognizes PNG, WebP and JPEG by magic bytes', () => {
    expect(detectLogoImageFormat(PNG)).toEqual({ ext: 'png', contentType: 'image/png' });
    expect(detectLogoImageFormat(WEBP)).toEqual({ ext: 'webp', contentType: 'image/webp' });
    expect(detectLogoImageFormat(JPEG)).toEqual({ ext: 'jpg', contentType: 'image/jpeg' });
  });

  it('rejects SVG, text and empty bodies without a recognizable signature', () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(detectLogoImageFormat(svg)).toBeNull();
    expect(detectLogoImageFormat(new TextEncoder().encode('not an image'))).toBeNull();
    expect(detectLogoImageFormat(new Uint8Array())).toBeNull();
    expect(detectLogoImageFormat(new Uint8Array([0x00, 0x01, 0x02]))).toBeNull();
  });
});

describe('logoObjectKey', () => {
  it('builds a content-addressed key under the token-logos prefix', () => {
    expect(logoObjectKey('abc123', { ext: 'webp', contentType: 'image/webp' })).toBe(
      'token-logos/abc123.webp',
    );
  });
});

describe('logoUriOk', () => {
  it('accepts a clean HTTPS URL inside the contract byte budget', () => {
    expect(logoUriOk('https://cdn.example.com/token-logos/abc123.webp')).toBe(true);
  });

  it('rejects non-HTTPS schemes, credentials and whitespace', () => {
    expect(logoUriOk('http://cdn.example.com/x.png')).toBe(false);
    expect(logoUriOk('https://user:pass@cdn.example.com/x.png')).toBe(false);
    expect(logoUriOk(' https://cdn.example.com/x.png')).toBe(false);
    expect(logoUriOk('https://cdn.example.com/x.png ')).toBe(false);
    expect(logoUriOk('urn:outrun:verse:MOON')).toBe(false);
    expect(logoUriOk('')).toBe(false);
  });

  it('rejects a URL that overflows the 512-byte registration uri cap', () => {
    const long = 'https://cdn.example.com/' + 'a'.repeat(LOGO_URI_MAX_BYTES) + '.webp';
    expect(logoUriOk(long)).toBe(false);
  });
});

describe('uploadLogoBlob', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the stored HTTPS url on a successful relay', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ url: 'https://cdn.example.com/token-logos/a.webp' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const result = await uploadLogoBlob(new Blob([PNG], { type: 'image/png' }));
    expect(result).toEqual({ status: 'ok', uri: 'https://cdn.example.com/token-logos/a.webp' });
    expect(timeoutSpy).toHaveBeenCalledWith(LOGO_UPLOAD_TIMEOUT_MS);
    timeoutSpy.mockRestore();
  });

  it('fails when the relay returns a non-HTTPS url (never submits it on-chain)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ url: 'http://insecure/x.png' }))),
    );
    expect(await uploadLogoBlob(new Blob([PNG]))).toEqual({ status: 'failed' });
  });

  it('fails on a non-ok response or a malformed body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 415 })),
    );
    expect(await uploadLogoBlob(new Blob([PNG]))).toEqual({ status: 'failed' });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not json')),
    );
    expect(await uploadLogoBlob(new Blob([PNG]))).toEqual({ status: 'failed' });
  });

  it('maps a relay timeout to a recoverable failure, not a cancellation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }),
    );
    expect(await uploadLogoBlob(new Blob([PNG]))).toEqual({ status: 'failed' });
  });

  it('surfaces cancellation distinctly from a hard failure', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: unknown, init?: { signal?: AbortSignal }) => {
        if (init?.signal?.aborted) {
          throw new DOMException('aborted', 'AbortError');
        }
        return new Response('{}');
      }),
    );
    controller.abort();
    expect(await uploadLogoBlob(new Blob([PNG]), controller.signal)).toEqual({
      status: 'cancelled',
    });
  });
});
