/** Registration `uri` contract cap: non-empty and ≤512 bytes on the registration center. */
export const LOGO_URI_MAX_BYTES = 512;
/** Cropped output is 512×512 WebP/PNG; the cap stays above a noisy PNG fallback. */
export const LOGO_UPLOAD_MAX_BYTES = 2 * 1024 * 1024;
/** Client upload deadline: the route bounds the R2 PUT (8 s), so the browser waits a little
 *  longer than the server before giving up on the relay. */
export const LOGO_UPLOAD_TIMEOUT_MS = 15_000;
export const LOGO_OBJECT_PREFIX = 'token-logos';

const encoder = new TextEncoder();

export type LogoImageFormat = {
  ext: 'webp' | 'png' | 'jpg';
  contentType: 'image/webp' | 'image/png' | 'image/jpeg';
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const WEBP_RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP_TAG = [0x57, 0x45, 0x42, 0x50];
const JPEG_PREFIX = [0xff, 0xd8, 0xff];

function startsWith(bytes: Uint8Array, offset: number, signature: readonly number[]): boolean {
  if (bytes.byteLength < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}

/** Image format from the bytes themselves: the declared Content-Type is never trusted. */
export function detectLogoImageFormat(bytes: Uint8Array): LogoImageFormat | null {
  if (startsWith(bytes, 0, PNG_SIGNATURE)) return { ext: 'png', contentType: 'image/png' };
  if (startsWith(bytes, 0, WEBP_RIFF) && startsWith(bytes, 8, WEBP_TAG)) {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  if (startsWith(bytes, 0, JPEG_PREFIX)) return { ext: 'jpg', contentType: 'image/jpeg' };
  return null;
}

/** Content-addressed object key: identical bytes never mint a second object. */
export function logoObjectKey(sha256Hex: string, format: LogoImageFormat): string {
  return `${LOGO_OBJECT_PREFIX}/${sha256Hex}.${format.ext}`;
}

/** Stored URL gate: HTTPS, clean, and inside the on-chain 512-byte `uri` budget. */
export function logoUriOk(uri: string): boolean {
  if (uri.length === 0 || uri.trim() !== uri) return false;
  if (encoder.encode(uri).byteLength > LOGO_URI_MAX_BYTES) return false;
  try {
    const parsed = new URL(uri);
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

export type LogoUploadResult =
  { status: 'ok'; uri: string } | { status: 'failed' } | { status: 'cancelled' };

function uploadedLogoUri(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || !('url' in payload)) return null;
  const candidate = (payload as { url?: unknown }).url;
  return typeof candidate === 'string' ? candidate : null;
}

/** Same-origin upload relay: bytes go to /api/upload/logo, the response URL becomes `uri`. */
export async function uploadLogoBlob(blob: Blob, signal?: AbortSignal): Promise<LogoUploadResult> {
  // The deadline is separate from the caller's abort signal: a retry/new pick cancels at once
  // (`cancelled`), while an unresponsive relay times out into a recoverable `failed` state.
  const timeout = AbortSignal.timeout(LOGO_UPLOAD_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetch('/api/upload/logo', {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'application/octet-stream' },
      body: blob,
      signal: requestSignal,
    });
    if (!response.ok) return { status: 'failed' };
    const uri = uploadedLogoUri(await response.json());
    if (uri == null || !logoUriOk(uri)) return { status: 'failed' };
    return { status: 'ok', uri };
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return { status: 'cancelled' };
    }
    return { status: 'failed' };
  }
}
