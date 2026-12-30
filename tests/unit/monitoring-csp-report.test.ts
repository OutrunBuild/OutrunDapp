// CSP collector body lock.
//
// The one thing these tests exist for: a browser CSP report carries the full document URL, and this
// site's URL can hold a Privy OAuth code or a search query. Nothing that leaves the server may
// contain either — every URL is reduced to its pathname before the forward.
import { describe, expect, it } from 'vitest';

import {
  cspCollectorUrl,
  parseCspBody,
  sanitizeViolations,
  sentryCspEndpoint,
  sentryIngestOrigin,
  serverDsn,
  stripUrl,
} from '../../lib/monitoring/csp-report';

const DOCUMENT = 'https://app.example.com/zh/portfolio?privy_oauth_code=SECRET_CODE&state=S#frag';

describe('parseCspBody', () => {
  it('reads the report-uri wrapper and the Reporting API array', () => {
    const legacy = parseCspBody({ 'csp-report': { 'document-uri': DOCUMENT } });
    expect(legacy?.kind).toBe('legacy');
    expect(legacy?.items).toHaveLength(1);

    const reporting = parseCspBody([
      { type: 'csp-violation', url: DOCUMENT, body: { documentURL: DOCUMENT } },
      'not-a-report',
    ]);
    expect(reporting?.kind).toBe('reporting-api');
    expect(reporting?.items).toHaveLength(1);
  });

  it('drops Reporting API reports that are not csp-violation', () => {
    const parsed = parseCspBody([
      { type: 'csp-violation', body: { documentURL: 'https://app.example.com/a' } },
      { type: 'deprecation', body: { id: 'x' } },
      { body: { documentURL: 'https://app.example.com/b' } },
    ]);
    expect(parsed?.items).toHaveLength(1);
  });

  it('rejects anything that is neither shape', () => {
    expect(parseCspBody(null)).toBeUndefined();
    expect(parseCspBody({})).toBeUndefined();
    expect(parseCspBody([])).toBeUndefined();
    expect(parseCspBody('report')).toBeUndefined();
  });

  it('caps the number of reports in one body', () => {
    const many = Array.from({ length: 50 }, (_, index) => ({
      type: 'csp-violation',
      body: { documentURL: `https://app.example.com/${index}` },
    }));
    expect(parseCspBody(many)?.items).toHaveLength(20);
  });
});

describe('sanitizeViolations', () => {
  it('strips the query and fragment from every URL field', () => {
    const [report] = sanitizeViolations({
      kind: 'reporting-api',
      items: [
        {
          type: 'csp-violation',
          body: {
            documentURL: DOCUMENT,
            blockedURL: 'https://cdn.example.com/x.js?token=SECRET#y',
            sourceFile: 'https://app.example.com/_next/static/a.js?v=1',
            effectiveDirective: 'script-src',
            violatedDirective: 'script-src',
            disposition: 'enforce',
            lineNumber: 12,
            columnNumber: 3,
            statusCode: 200,
            sample: 'inline-handler()',
          },
        },
      ],
    });
    expect(report).toEqual({
      age: 0,
      type: 'csp-violation',
      url: 'https://app.example.com/zh/portfolio',
      body: {
        documentURL: 'https://app.example.com/zh/portfolio',
        blockedURL: 'https://cdn.example.com/x.js',
        sourceFile: 'https://app.example.com/_next/static/a.js',
        effectiveDirective: 'script-src',
        violatedDirective: 'script-src',
        disposition: 'enforce',
        lineNumber: 12,
        columnNumber: 3,
        statusCode: 200,
        sample: 'inline-handler()',
      },
    });
    expect(JSON.stringify(report)).not.toContain('SECRET');
  });

  it('reads the report-uri dashed field names too', () => {
    const [report] = sanitizeViolations({
      kind: 'legacy',
      items: [
        {
          'document-uri': DOCUMENT,
          'blocked-uri': 'inline',
          'source-file': 'https://app.example.com/page?x=1',
          'effective-directive': 'script-src',
          'violated-directive': 'script-src',
          disposition: 'enforce',
          'line-number': 4,
          'column-number': 5,
          'status-code': 200,
          'script-sample': 'x()',
        },
      ],
    });
    expect(report.body.documentURL).toBe('https://app.example.com/zh/portfolio');
    expect(report.body.blockedURL).toBe('inline');
    expect(report.body.sourceFile).toBe('https://app.example.com/page');
    expect(report.body.lineNumber).toBe(4);
    expect(report.body.sample).toBe('x()');
  });

  it('drops a sample that is too long or negative positions, and neutralises control characters', () => {
    const [report] = sanitizeViolations({
      kind: 'legacy',
      items: [
        {
          'document-uri': DOCUMENT,
          'script-sample': 'x'.repeat(101),
          'line-number': -3,
          'column-number': 1.5,
          disposition: 'enforce\u0000\n',
        },
      ],
    });
    expect(report.body.sample).toBe('');
    expect(report.body.lineNumber).toBe(0);
    expect(report.body.columnNumber).toBe(0);
    expect(report.body.disposition).toBe('enforce');
  });

  it('keeps the sample short enough to be page code, not user input', () => {
    const [report] = sanitizeViolations({
      kind: 'reporting-api',
      items: [{ body: { documentURL: DOCUMENT, sample: `alert(${'x'.repeat(200)})` } }],
    });
    expect(report.body.sample).toBe('');
  });

  it('drops browser-extension noise in blockedURL or sourceFile regardless of case or whitespace', () => {
    const extensionUrls = [
      'chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/inpage.js',
      '  CHROME-EXTENSION://acmacodkjbdgmoleebolmdjonilkdbch/scripts/inpage.js  ',
      'moz-extension://12345678-1234-1234-1234-1234567890ab/content.js',
      'SAFARI-EXTENSION://com.wallet.extension/inject.js',
      'safari-web-extension://abcdef01-2345-6789-abcd-ef0123456789/inpage.js',
      'ms-browser-extension://wallet-id/inpage.js',
      'webkit-masked-url://hidden/',
    ];

    const blockedBatch = sanitizeViolations({
      kind: 'reporting-api',
      items: extensionUrls.map((blockedURL) => ({
        type: 'csp-violation',
        body: {
          documentURL: DOCUMENT,
          blockedURL,
          sourceFile: 'https://app.example.com/zh/portfolio',
          effectiveDirective: 'script-src',
        },
      })),
    });
    expect(blockedBatch).toEqual([]);

    const sourceBatch = sanitizeViolations({
      kind: 'legacy',
      items: extensionUrls.map((sourceFile) => ({
        'document-uri': DOCUMENT,
        'blocked-uri': 'inline',
        'source-file': sourceFile,
        'effective-directive': 'script-src',
      })),
    });
    expect(sourceBatch).toEqual([]);
  });

  it('keeps genuine web violations alongside dropped extension noise', () => {
    const genuineBlockedUrls = [
      'https://cdn.example.com/x.js',
      'http://insecure.example.com/y.js',
      'inline',
      'eval',
      'data:text/javascript,alert(1)',
      'blob:https://app.example.com/1234',
      'https://app.example.com/chrome-extension:not-a-scheme',
    ];

    const reports = sanitizeViolations(
      {
        kind: 'reporting-api',
        items: [
          {
            type: 'csp-violation',
            body: {
              documentURL: DOCUMENT,
              blockedURL: 'chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/inpage.js',
            },
          },
          ...genuineBlockedUrls.map((blockedURL) => ({
            type: 'csp-violation',
            body: {
              documentURL: DOCUMENT,
              blockedURL,
              sourceFile: 'https://app.example.com/_next/static/app.js',
            },
          })),
          {
            type: 'csp-violation',
            body: {
              documentURL: DOCUMENT,
              blockedURL: 'inline',
              sourceFile: 'moz-extension://uuid/content.js',
            },
          },
        ],
      },
      'https://app.example.com',
    );

    expect(reports).toHaveLength(genuineBlockedUrls.length);
    expect(reports.map((entry) => entry.body.blockedURL)).toEqual([
      'https://cdn.example.com/x.js',
      'http://insecure.example.com/y.js',
      'inline',
      'eval',
      'data:',
      'blob:',
      'https://app.example.com/chrome-extension:not-a-scheme',
    ]);
  });
});

describe('serverDsn', () => {
  it('prefers the server-only name: NEXT_PUBLIC_* is inlined into the browser bundle only', () => {
    const before = { server: process.env.SENTRY_DSN, public: process.env.NEXT_PUBLIC_SENTRY_DSN };
    try {
      process.env.SENTRY_DSN = 'https://server@o1.ingest.sentry.io/1';
      process.env.NEXT_PUBLIC_SENTRY_DSN = 'https://public@o2.ingest.sentry.io/2';
      expect(serverDsn()).toBe('https://server@o1.ingest.sentry.io/1');
      delete process.env.SENTRY_DSN;
      expect(serverDsn()).toBe('https://public@o2.ingest.sentry.io/2');
      delete process.env.NEXT_PUBLIC_SENTRY_DSN;
      expect(serverDsn()).toBeUndefined();
    } finally {
      if (before.server === undefined) delete process.env.SENTRY_DSN;
      else process.env.SENTRY_DSN = before.server;
      if (before.public === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
      else process.env.NEXT_PUBLIC_SENTRY_DSN = before.public;
    }
  });
});

describe('stripUrl', () => {
  it('keeps the pathname only, for absolute and relative URLs alike', () => {
    expect(stripUrl('https://app.example.com/a/b?c=d#e')).toBe('https://app.example.com/a/b');
    expect(stripUrl('/zh/portfolio?privy_oauth_code=x')).toBe('/zh/portfolio');
    expect(stripUrl('inline')).toBe('inline');
    expect(stripUrl(undefined)).toBe('');
    expect(stripUrl(42)).toBe('');
  });
});

describe('stripUrl — shapes the tail split alone would miss', () => {
  // An opaque scheme carries its payload after the colon with no `?`/`#` to split on, so the
  // tail split leaves the whole body intact. Only the scheme survives.
  it('reduces an opaque scheme to the scheme alone', () => {
    expect(stripUrl('data:text/html,<script>SECRET</script>')).toBe('data:');
    expect(stripUrl('javascript:alert(SECRET)')).toBe('javascript:');
    expect(stripUrl('blob:https://app.example/SECRET')).toBe('blob:');
    expect(stripUrl('about:blank')).toBe('about:');
  });

  it('treats a percent-encoded query marker as the query start', () => {
    expect(stripUrl('https://app.example/%3Fcode%3DSECRET')).toBe('https://app.example/');
  });

  it('leaves an ordinary URL path alone', () => {
    expect(stripUrl('https://app.example/zh/portfolio')).toBe('https://app.example/zh/portfolio');
    expect(stripUrl('inline')).toBe('inline');
  });
});

describe('endpoint derivation', () => {
  it('derives the project origin and the security endpoint from the public DSN', () => {
    const dsn = 'https://abc123@o42.ingest.sentry.io/7';
    expect(sentryIngestOrigin(dsn)).toBe('https://o42.ingest.sentry.io');
    expect(sentryCspEndpoint(dsn, 'preview')).toBe(
      'https://o42.ingest.sentry.io/api/7/security/?sentry_key=abc123&sentry_environment=preview',
    );
    expect(sentryCspEndpoint(dsn, undefined)).toBe(
      'https://o42.ingest.sentry.io/api/7/security/?sentry_key=abc123',
    );
  });

  it('keeps a self-hosted base path in front of the project id', () => {
    // Same rule as @sentry/core's dsnFromString: the project id is the last path segment, and
    // everything in front of it is the install's base path (kept in the endpoint URL).
    const selfHosted = 'https://key@sentry.example.com/sentry/42';
    expect(sentryCspEndpoint(selfHosted, 'preview')).toBe(
      'https://sentry.example.com/api/sentry/42/security/?sentry_key=key&sentry_environment=preview',
    );
    expect(sentryIngestOrigin(selfHosted)).toBe('https://sentry.example.com');
  });

  it('rejects a DSN whose last segment does not start with a digit', () => {
    // @sentry/core requires a numeric project id; anything else is not a DSN it would accept.
    expect(sentryCspEndpoint('https://key@o1.ingest.sentry.io/project', 'x')).toBeUndefined();
    expect(sentryIngestOrigin('https://key@sentry.example.com/sentry/latest')).toBeUndefined();
  });

  it('yields nothing without a DSN, or from a DSN that lacks a key or a project', () => {
    expect(sentryIngestOrigin(undefined)).toBeUndefined();
    expect(sentryCspEndpoint(undefined, 'preview')).toBeUndefined();
    expect(sentryIngestOrigin('https://o42.ingest.sentry.io/7')).toBeUndefined();
    expect(sentryCspEndpoint('https://o42.ingest.sentry.io/7', 'preview')).toBeUndefined();
    expect(sentryIngestOrigin('not a url')).toBeUndefined();
  });

  it('builds the collector URL from the request origin', () => {
    expect(cspCollectorUrl('https://outrun.example')).toBe('https://outrun.example/csp-report');
  });
});
