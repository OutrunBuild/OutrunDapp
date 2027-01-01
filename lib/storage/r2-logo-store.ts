import 'server-only';

import { createHash } from 'node:crypto';
import { AwsClient } from 'aws4fetch';

import { logoObjectKey, logoUriOk, type LogoImageFormat } from './logo';

type R2Config = {
  client: AwsClient;
  bucket: string;
  endpoint: string;
  publicBaseUrl: string;
};

// The PUT is idempotent on the content-addressed key, so one retry covers a transient 5xx/429;
// the single deadline bounds the whole call instead of aws4fetch's default 10-attempt backoff.
const R2_PUT_TIMEOUT_MS = 8_000;
const R2_PUT_RETRIES = 1;

function readR2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim() ?? '';
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim() ?? '';
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim() ?? '';
  const bucket = process.env.R2_BUCKET_NAME?.trim() ?? '';
  const publicBaseUrl = (process.env.R2_PUBLIC_BASE_URL?.trim() ?? '').replace(/\/+$/, '');
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicBaseUrl) return null;
  try {
    const base = new URL(publicBaseUrl);
    if (base.protocol !== 'https:' || base.search !== '' || base.hash !== '') return null;
    const rawEndpoint =
      process.env.R2_ENDPOINT?.trim() || `https://${accountId}.r2.cloudflarestorage.com`;
    const endpoint = new URL(rawEndpoint);
    const loopback = endpoint.hostname === '127.0.0.1' || endpoint.hostname === 'localhost';
    if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) return null;
    return {
      client: new AwsClient({
        accessKeyId,
        secretAccessKey,
        service: 's3',
        region: 'auto',
        retries: R2_PUT_RETRIES,
      }),
      bucket,
      endpoint: rawEndpoint.replace(/\/+$/, ''),
      publicBaseUrl,
    };
  } catch {
    return null;
  }
}

export type LogoStoreResult =
  { status: 'ok'; url: string } | { status: 'unconfigured' } | { status: 'upstream-error' };

/** Put the image into R2 under its content hash and return the public HTTPS URL. */
export async function storeLogoObject(input: {
  bytes: Uint8Array;
  format: LogoImageFormat;
}): Promise<LogoStoreResult> {
  const config = readR2Config();
  if (!config) return { status: 'unconfigured' };
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const key = logoObjectKey(sha256, input.format);
  const url = `${config.publicBaseUrl}/${key}`;
  if (!logoUriOk(url)) return { status: 'unconfigured' };
  try {
    const response = await config.client.fetch(`${config.endpoint}/${config.bucket}/${key}`, {
      method: 'PUT',
      body: input.bytes as BodyInit,
      headers: {
        'Content-Type': input.format.contentType,
        // R2 rejects a streamed PUT without a declared length (411 MissingContentLength);
        // the Next.js server runtime does not add it for us.
        'Content-Length': String(input.bytes.byteLength),
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
      signal: AbortSignal.timeout(R2_PUT_TIMEOUT_MS),
    });
    return response.ok ? { status: 'ok', url } : { status: 'upstream-error' };
  } catch {
    return { status: 'upstream-error' };
  }
}
