// Browser CSP violation reports, cleaned before they are forwarded to the monitoring project.
//
// The browser writes these reports itself: the sanitizer every SDK event goes through never sees
// them, and a report carries the full document URL. This site's URL can hold a Privy OAuth code
// (`privy_oauth_code`, present until the SDK strips it with replaceState) or a search query, so raw
// reports must not leave this server. Every URL loses its query and fragment, the remaining fields
// are an allowlist, and the forwarded body carries only what the CSP endpoint needs.

const MAX_REPORTS = 20;
const MAX_STRING = 200;
const MAX_SAMPLE = 100;

/** One violation in the Reporting API shape the monitoring endpoint accepts. */
export type ForwardedViolation = {
  age: number;
  type: 'csp-violation';
  url: string;
  body: {
    blockedURL: string;
    disposition: string;
    documentURL: string;
    effectiveDirective: string;
    lineNumber: number;
    columnNumber: number;
    sample: string;
    sourceFile: string;
    statusCode: number;
    violatedDirective: string;
  };
};

export type CspReportBody = {
  kind: 'legacy' | 'reporting-api';
  items: Record<string, unknown>[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Tells the two body shapes apart by content, not by Content-Type alone: Safari sends Reporting API
 * bodies under `application/csp-report` at times. Undefined means neither shape.
 */
export function parseCspBody(body: unknown): CspReportBody | undefined {
  if (Array.isArray(body)) {
    // The Reporting API batch carries a type per report; only violation reports are ours to
    // forward, and a report without one is not a CSP report this endpoint accepts.
    const items = body
      .filter(isRecord)
      .filter((item) => item.type === 'csp-violation')
      .slice(0, MAX_REPORTS);
    return items.length > 0 ? { kind: 'reporting-api', items } : undefined;
  }
  if (isRecord(body) && isRecord(body['csp-report'])) {
    return { kind: 'legacy', items: [body['csp-report']] };
  }
  return undefined;
}

/**
 * Drops every query parameter and fragment: the OAuth code and search terms never leave this server.
 * Two shapes would otherwise carry their whole payload through — an opaque scheme (`data:`,
 * `javascript:`, `blob:`) has no `?`/`#` to split on, and a query can arrive percent-encoded — so
 * the scheme alone survives, and an encoded `?` is treated as the query start.
 */
const OPAQUE_SCHEME = /^(data|javascript|blob|filesystem|about):/i;
const ENCODED_QUERY = /%3[fF]/;
const EXTENSION_SCHEME =
  /^(chrome-extension|moz-extension|safari-extension|safari-web-extension|ms-browser-extension|webkit-masked-url):/i;

export function stripUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const scheme = OPAQUE_SCHEME.exec(value);
  if (scheme) return `${scheme[1].toLowerCase()}:`;
  const start = ENCODED_QUERY.exec(value);
  const base = start ? value.slice(0, start.index) : value;
  const cut = base.split(/[?#]/, 1)[0];
  return cut.length > 0 ? cut.slice(0, MAX_STRING) : '';
}

function text(value: unknown, max = MAX_STRING): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, max);
}

/** A violation sample is page code (the blocked inline block), never user input; keep it bounded. */
function sample(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_SAMPLE) return '';
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function integer(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** Reads both the Reporting API field names and the report-uri dashed ones. */
function field(item: Record<string, unknown>, reportingKey: string, legacyKey: string): unknown {
  return item[reportingKey] ?? item[legacyKey];
}

/**
 * Keeps only actionable reports: violations triggered by browser extensions (`blockedURL` or
 * `sourceFile` under an extension scheme) are always dropped, and when a trustworthy public origin
 * is known, reports naming another site's document are dropped too. `origin` is undefined when the
 * deployment cannot tell us its public origin (see `publicOrigin`); then cross-origin documents are
 * not filtered, because dropping real reports silently is worse than accepting forged ones — a
 * monitoring channel that looks alive but is empty hides real outages.
 */
export function sanitizeViolations(
  { kind, items }: CspReportBody,
  origin?: string,
): ForwardedViolation[] {
  return items.flatMap((item) => {
    const candidate = kind === 'reporting-api' && isRecord(item.body) ? item.body : item;
    const documentURL = stripUrl(field(candidate, 'documentURL', 'document-uri'));
    if (origin && !sameOrigin(documentURL, origin)) return [];
    const blockedURL = stripUrl(field(candidate, 'blockedURL', 'blocked-uri'));
    const sourceFile = stripUrl(field(candidate, 'sourceFile', 'source-file'));
    if (isExtensionUrl(blockedURL) || isExtensionUrl(sourceFile)) return [];
    return [toViolation(candidate, documentURL, blockedURL, sourceFile)];
  });
}

/**
 * The site's public origin. The request's own URL is deliberately NOT used: behind a reverse proxy,
 * `request.url` carries the container host, not the domain the browser used (verified: sending
 * `x-forwarded-host` does not change it). The self-hosted deployment sets APP_ORIGIN to its public
 * origin.
 */
export function publicOrigin(): string | undefined {
  const candidate = process.env.APP_ORIGIN;
  if (!candidate) return undefined;
  try {
    const url = new URL(candidate.includes('://') ? candidate : `https://${candidate}`);
    return url.origin;
  } catch {
    return undefined;
  }
}

function sameOrigin(url: string, origin: string): boolean {
  if (!url) return false;
  try {
    return new URL(url, origin).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

function isExtensionUrl(url: string): boolean {
  return EXTENSION_SCHEME.test(url.trim());
}

function toViolation(
  body: Record<string, unknown>,
  documentURL: string,
  blockedURL: string,
  sourceFile: string,
): ForwardedViolation {
  return {
    age: 0,
    type: 'csp-violation',
    url: documentURL,
    body: {
      blockedURL,
      disposition: text(field(body, 'disposition', 'disposition'), 32),
      documentURL,
      effectiveDirective: text(field(body, 'effectiveDirective', 'effective-directive')),
      lineNumber: integer(field(body, 'lineNumber', 'line-number')),
      columnNumber: integer(field(body, 'columnNumber', 'column-number')),
      sample: sample(field(body, 'sample', 'script-sample')),
      sourceFile,
      statusCode: integer(field(body, 'statusCode', 'status-code')),
      violatedDirective: text(field(body, 'violatedDirective', 'violated-directive')),
    },
  };
}

/**
 * The DSN as the server reads it. A `NEXT_PUBLIC_*` value is baked in at build time (both bundles
 * get the literal), but it is absent from the process env on the deployment platform — so it
 * changes only by rebuilding. The non-public name is read first because it is plain runtime
 * configuration: setting it where the server runs is enough, and rotating a DSN needs no rebuild.
 */
export function serverDsn(): string | undefined {
  return process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;
}

/** The origin a violation report is forwarded to, derived from the DSN; undefined without one. */
export function sentryIngestOrigin(dsn: string | undefined): string | undefined {
  return parseDsn(dsn)?.origin;
}

/**
 * The parts of a DSN this module needs, parsed the way `@sentry/core` parses it
 * (`utils/dsn.js: dsnFromString`): the project id is the LAST path segment and must start with a
 * digit, and anything in front of it is the install's base path, which the endpoint URL keeps. A
 * DSN that parser would reject is rejected here too, rather than forwarded to a guessed URL.
 */
type DsnParts = { origin: string; basePath: string; projectId: string; publicKey: string };

function parseDsn(dsn: string | undefined): DsnParts | undefined {
  if (!dsn) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(dsn);
  } catch {
    return undefined;
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  const last = segments.at(-1);
  const digits = last?.match(/^\d+/)?.[0];
  if (!parsed.username || !digits) return undefined;
  return {
    origin: parsed.origin,
    basePath: segments.slice(0, -1).join('/'),
    projectId: digits,
    publicKey: parsed.username,
  };
}

/** The monitoring project's security endpoint — where a violation report ends up after the relay. */
export function sentryCspEndpoint(
  dsn: string | undefined,
  environment: string | undefined,
): string | undefined {
  const parts = parseDsn(dsn);
  if (!parts) return undefined;
  const base = parts.basePath ? `${parts.basePath}/` : '';
  const key = encodeURIComponent(parts.publicKey);
  const env = environment ? `&sentry_environment=${encodeURIComponent(environment)}` : '';
  return `${parts.origin}/api/${base}${encodeURIComponent(parts.projectId)}/security/?sentry_key=${key}${env}`;
}

/** This site's own collector; browsers post here, and only this server talks to the project. */
export function cspCollectorUrl(origin: string): string {
  return `${origin}/csp-report`;
}

export const CSP_COLLECTOR_PATH = '/csp-report';
