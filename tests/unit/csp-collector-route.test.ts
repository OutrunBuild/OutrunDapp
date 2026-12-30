// The collector route's own contract: it is a public POST endpoint, so its limits are part of the
// design — an oversized body is dropped before it is read into memory, a wrong media type is
// refused, and without a configured project nothing is forwarded.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST, GET } from '../../app/csp-report/route';

function request(body: string, type = 'application/csp-report') {
  return new Request('http://localhost/csp-report', {
    method: 'POST',
    headers: { 'content-type': type },
    body,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.SENTRY_DSN;
  delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  delete process.env.APP_ORIGIN;
  delete process.env.SENTRY_ENVIRONMENT;
});

describe('CSP collector route', () => {
  it('answers a stray GET with 405 and an allow header', () => {
    const response = GET();
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it('accepts and drops without a DSN, forwarding nothing', async () => {
    const forward = vi.fn();
    vi.stubGlobal('fetch', forward);
    const response = await POST(
      request(JSON.stringify({ 'csp-report': { 'document-uri': 'http://localhost/a?b=c' } })),
    );
    expect(response.status).toBe(204);
    expect(forward).not.toHaveBeenCalled();
  });

  it('refuses a media type that is not a report body', async () => {
    // The DSN check runs first by design: without a project there is nothing to validate for.
    process.env.SENTRY_DSN = 'https://key123@o1.ingest.sentry.io/7';
    const response = await POST(request('{"a":1}', 'text/plain'));
    expect(response.status).toBe(415);
  });

  it('drops a body past the cap instead of buffering it', async () => {
    process.env.SENTRY_DSN = 'https://key@o1.ingest.sentry.io/7';
    const forward = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', forward);
    const oversized = JSON.stringify({ 'csp-report': { 'document-uri': 'x'.repeat(20_000) } });
    const response = await POST(request(oversized));
    expect(response.status).toBe(204);
    expect(forward).not.toHaveBeenCalled();
  });

  it('forwards a stripped body to the project endpoint when a DSN is configured', async () => {
    process.env.SENTRY_DSN = 'https://key123@o1.ingest.sentry.io/7';
    process.env.SENTRY_ENVIRONMENT = 'preview';
    const forward = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', forward);
    const response = await POST(
      request(
        JSON.stringify({
          'csp-report': {
            'document-uri': 'http://localhost/zh/portfolio?privy_oauth_code=SECRET',
            'blocked-uri': 'inline',
            'effective-directive': 'script-src',
          },
        }),
      ),
    );
    expect(response.status).toBe(204);
    expect(forward).toHaveBeenCalledTimes(1);
    const [url, init] = forward.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://o1.ingest.sentry.io/api/7/security/?sentry_key=key123&sentry_environment=preview',
    );
    const forwarded = String(init.body);
    expect(forwarded).not.toContain('SECRET');
    expect(forwarded).toContain('"documentURL":"http://localhost/zh/portfolio"');
    delete process.env.SENTRY_ENVIRONMENT;
  });

  // With a known public origin, a report about another site is not evidence of anything here.
  it('drops a report about another origin when the deployment knows its public origin', async () => {
    process.env.SENTRY_DSN = 'https://key123@o1.ingest.sentry.io/7';
    process.env.APP_ORIGIN = 'https://outrun.example.com';
    const forward = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', forward);
    try {
      const response = await POST(
        request(
          JSON.stringify({
            'csp-report': {
              'document-uri': 'https://someone-else.example/steal',
              'blocked-uri': 'inline',
            },
          }),
        ),
      );
      expect(response.status).toBe(204);
      expect(forward).not.toHaveBeenCalled();
    } finally {
      delete process.env.APP_ORIGIN;
    }
  });

  // Without one, nothing is filtered: an empty monitoring channel that looks alive is worse than
  // one carrying forged reports, and the misconfiguration is logged.
  it('forwards unfiltered and warns when no public origin is configured', async () => {
    process.env.SENTRY_DSN = 'https://key123@o1.ingest.sentry.io/7';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const forward = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', forward);
    const response = await POST(
      request(
        JSON.stringify({
          'csp-report': {
            'document-uri': 'https://someone-else.example/steal',
            'blocked-uri': 'inline',
          },
        }),
      ),
    );
    expect(response.status).toBe(204);
    expect(forward).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no public origin'));
  });

  it('returns 400 for a body that is neither report shape', async () => {
    process.env.SENTRY_DSN = 'https://key123@o1.ingest.sentry.io/7';
    const response = await POST(request('{"not":"a report"}'));
    expect(response.status).toBe(400);
  });

  it('still answers 204 when the forward fails', async () => {
    process.env.SENTRY_DSN = 'https://key123@o1.ingest.sentry.io/7';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    const response = await POST(
      request(JSON.stringify({ 'csp-report': { 'document-uri': 'https://app.example.com/a' } })),
    );
    expect(response.status).toBe(204);
  });

  it('drops extension-originated violations without forwarding to Sentry', async () => {
    process.env.SENTRY_DSN = 'https://key123@o1.ingest.sentry.io/7';
    process.env.APP_ORIGIN = 'https://outrun.example.com';
    const forward = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', forward);

    const response = await POST(
      request(
        JSON.stringify([
          {
            type: 'csp-violation',
            body: {
              documentURL: 'https://outrun.example.com/portfolio',
              blockedURL: 'chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/inpage.js',
            },
          },
          {
            type: 'csp-violation',
            body: {
              documentURL: 'https://outrun.example.com/portfolio',
              blockedURL: 'inline',
              sourceFile: 'SAFARI-WEB-EXTENSION://uuid/inject.js',
            },
          },
        ]),
        'application/reports+json',
      ),
    );

    expect(response.status).toBe(204);
    expect(forward).not.toHaveBeenCalled();
  });

  it('forwards only genuine site violations from a mixed Reporting API batch', async () => {
    process.env.SENTRY_DSN = 'https://key123@o1.ingest.sentry.io/7';
    process.env.APP_ORIGIN = 'https://outrun.example.com';
    const forward = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', forward);

    const response = await POST(
      request(
        JSON.stringify([
          {
            type: 'csp-violation',
            body: {
              documentURL: 'https://outrun.example.com/portfolio',
              blockedURL: 'moz-extension://uuid/content.js',
            },
          },
          {
            type: 'csp-violation',
            body: {
              documentURL: 'https://outrun.example.com/portfolio',
              blockedURL: 'https://untrusted.example/widget.js',
              sourceFile: 'https://outrun.example.com/_next/static/app.js',
            },
          },
        ]),
        'application/reports+json',
      ),
    );

    expect(response.status).toBe(204);
    expect(forward).toHaveBeenCalledTimes(1);
    const [, init] = forward.mock.calls[0] as unknown as [string, RequestInit];
    const forwarded = JSON.parse(String(init.body)) as Array<{ body: { blockedURL: string } }>;
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]?.body.blockedURL).toBe('https://untrusted.example/widget.js');
  });
});
