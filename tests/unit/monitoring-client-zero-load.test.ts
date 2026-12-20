// @vitest-environment jsdom
// No DSN is the zero-load path: the monitoring bootstrap must neither install early listeners nor
// import @sentry/nextjs (so no SDK code or network requests reach the client).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sentryMock = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  loadCount: { value: 0 },
}));

vi.mock('@sentry/nextjs', () => {
  sentryMock.loadCount.value += 1;
  return {
    init: sentryMock.init,
    captureException: sentryMock.captureException,
    captureMessage: sentryMock.captureMessage,
  };
});

let monitoring: typeof import('../../lib/monitoring/client-monitoring') | null = null;

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

afterEach(() => {
  monitoring?.resetClientMonitoringForTests();
  monitoring = null;
  vi.unstubAllEnvs();
});

describe('monitoring zero-load', () => {
  it('loads nothing without a DSN', async () => {
    monitoring = await import('../../lib/monitoring/client-monitoring');
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    const addListener = vi.spyOn(window, 'addEventListener');

    monitoring.startClientMonitoring();
    await monitoring.initializeClientMonitoring();
    await monitoring.captureClientException(new Error('boundary boom'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(addListener).not.toHaveBeenCalledWith('error', expect.any(Function));
    expect(addListener).not.toHaveBeenCalledWith('unhandledrejection', expect.any(Function));
    expect(sentryMock.loadCount.value).toBe(0);
    expect(sentryMock.init).not.toHaveBeenCalled();
    expect(sentryMock.captureException).not.toHaveBeenCalled();
    expect(sentryMock.captureMessage).not.toHaveBeenCalled();
    addListener.mockRestore();
  });
});
