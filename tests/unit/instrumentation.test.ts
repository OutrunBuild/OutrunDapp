// @vitest-environment node
// Server instrumentation lazy-loads Sentry only when a DSN exists; without a DSN the SDK is
// never imported and request errors are a no-op. With a DSN the original outbound-safe options
// and captureRequestError forwarding are preserved.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sentry = vi.hoisted(() => ({
  imported: 0,
  init: vi.fn(),
  captureRequestError: vi.fn(),
}));

vi.mock('@sentry/nextjs', () => {
  sentry.imported += 1;
  return { init: sentry.init, captureRequestError: sentry.captureRequestError };
});

const DSN = 'https://key@o1.ingest.sentry.io/1';

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  sentry.imported = 0;
  sentry.init.mockClear();
  sentry.captureRequestError.mockClear();
  vi.stubEnv('NEXT_RUNTIME', 'nodejs');
  vi.stubEnv('SENTRY_DSN', '');
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('instrumentation register', () => {
  it('never imports or initializes Sentry when no DSN is configured', async () => {
    const instrumentation = await import('../../instrumentation');
    await instrumentation.register();
    expect(sentry.imported).toBe(0);
    expect(sentry.init).not.toHaveBeenCalled();
    instrumentation.onRequestError(new Error('boom'), {} as never, {} as never);
    expect(sentry.captureRequestError).not.toHaveBeenCalled();
  });

  it('lazy-loads Sentry on a DSN with the outbound-safe server options and forwards errors', async () => {
    vi.stubEnv('SENTRY_DSN', DSN);
    const instrumentation = await import('../../instrumentation');
    await instrumentation.register();
    expect(sentry.imported).toBe(1);
    expect(sentry.init).toHaveBeenCalledTimes(1);
    expect(sentry.init.mock.calls[0]?.[0]).toMatchObject({
      dsn: DSN,
      enabled: true,
      enableOpenTelemetrySetup: false,
      enableRuntimeChannelInjection: false,
    });

    const error = new Error('request boom');
    instrumentation.onRequestError(error, {} as never, {} as never);
    expect(sentry.captureRequestError).toHaveBeenCalledWith(error, {}, {});
  });

  it('does nothing on the edge runtime even when a DSN exists', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    vi.stubEnv('SENTRY_DSN', DSN);
    const instrumentation = await import('../../instrumentation');
    await instrumentation.register();
    expect(sentry.imported).toBe(0);
    expect(sentry.init).not.toHaveBeenCalled();
  });
});
