import {
  parseCspBody,
  publicOrigin,
  sanitizeViolations,
  sentryCspEndpoint,
  serverDsn,
} from '@/lib/monitoring/csp-report';

// The site's own CSP violation collector. Browsers post here (report-to / report-uri point at this
// origin); this handler strips every URL down to its pathname and forwards the bounded result to
// the monitoring project. The response body is always empty: the browser ignores it either way.
//
// Volume is not limited here on purpose. This is an unauthenticated endpoint whose whole job is to
// accept whatever a browser sends, and in-process counters would neither bound a multi-instance
// deployment nor survive a restart — they would only look like protection. Rate limiting and bot
// filtering belong to the platform in front of the app (a WAF rule on this path); the body cap and
// the origin filter below bound what a single accepted request can cost.
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 16 * 1024;

/**
 * Reads the body while counting, and stops as soon as it passes the cap: `request.text()` would
 * buffer whatever a sender chose to upload before the size check could run.
 */
async function readBounded(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return undefined;
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}
const ACCEPTED_TYPES = new Set([
  'application/csp-report',
  'application/reports+json',
  'application/json',
]);

export async function POST(request: Request) {
  const endpoint = sentryCspEndpoint(
    serverDsn(),
    process.env.SENTRY_ENVIRONMENT ?? process.env.VERCEL_ENV,
  );
  // No project configured: accept and drop, so the browser does not retry against a 4xx.
  if (!endpoint) return new Response(null, { status: 204 });

  const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!ACCEPTED_TYPES.has(type)) return new Response(null, { status: 415 });

  const raw = await readBounded(request);
  if (raw === undefined) return new Response(null, { status: 204 });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400 });
  }
  const parsed = parseCspBody(body);
  if (!parsed) return new Response(null, { status: 400 });

  // Filter to this site's own reports when the deployment tells us its public origin. Without one,
  // forward everything: a monitoring channel that silently drops everything is worse than one that
  // also carries forged reports. The warning makes the misconfiguration visible in the logs.
  const origin = publicOrigin();
  if (!origin) {
    console.warn(
      '[csp-report] no public origin (APP_ORIGIN / VERCEL_PROJECT_PRODUCTION_URL / VERCEL_URL): forwarding unfiltered',
    );
  }
  const violations = sanitizeViolations(parsed, origin);
  if (violations.length === 0) return new Response(null, { status: 204 });

  try {
    await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/reports+json' },
      body: JSON.stringify(violations),
    });
  } catch {
    // A failed forward must not turn into a browser-visible error; the report is best effort.
  }
  return new Response(null, { status: 204 });
}

export function GET() {
  // Browsers use the endpoint name only for reports; a stray GET gets a plain answer.
  return new Response(null, { status: 405, headers: { allow: 'POST' } });
}
