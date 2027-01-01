// @vitest-environment node
// b17-14: unexpected errors are folded to a sanitized 500 INTERNAL_ERROR envelope, but the
// caught error and requestId are discarded with no server-side log or Sentry capture, contrary
// to docs/architecture.md §13 (Sentry records route handler errors).
import { inspect } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

const sentry = vi.hoisted(() => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  init: vi.fn(),
}));
vi.mock('@sentry/nextjs', () => sentry);

// Force a non-AirdropServerError out of the real route handler's try block.
vi.mock('@/lib/airdrop/route', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/airdrop/route')>()),
  enforceAirdropRateLimit: async () => {
    throw new TypeError('unexpected airdrop proxy failure');
  },
}));

import { GET as getConfigRoute } from '../../app/api/airdrop/config/route';

afterEach(() => {
  vi.restoreAllMocks();
  sentry.captureException.mockReset();
  sentry.captureMessage.mockReset();
});

describe('airdrop error response server-side trace', () => {
  it('reports the unknown route-handler error with its requestId while keeping the response sanitized', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const request = new Request('http://localhost/api/airdrop/config', {
      headers: { 'x-request-id': 'req-trace-1' },
    });
    const response = await getConfigRoute(request);
    const body = (await response.json()) as unknown;

    expect(response.status).toBe(500);
    expect(body).toMatchObject({
      error: { code: 'INTERNAL_ERROR', message: 'Unexpected airdrop proxy error' },
      requestId: 'req-trace-1',
    });
    expect(response.headers.get('x-request-id')).toBe('req-trace-1');

    const traces = [
      ...errorSpy.mock.calls.map((call) => ['console.error', ...call] as const),
      ...warnSpy.mock.calls.map((call) => ['console.warn', ...call] as const),
      ...logSpy.mock.calls.map((call) => ['console.log', ...call] as const),
      ...sentry.captureException.mock.calls.map(
        (call) => ['sentry.captureException', ...call] as const,
      ),
      ...sentry.captureMessage.mock.calls.map(
        (call) => ['sentry.captureMessage', ...call] as const,
      ),
    ];
    const rendered = inspect(traces, { depth: 8, breakLength: Infinity });

    expect(traces.length).toBeGreaterThan(0);
    expect(rendered).toContain('req-trace-1');
    expect(rendered).toContain('unexpected airdrop proxy failure');
  });
});
