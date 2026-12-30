// @vitest-environment jsdom
// Delayed browser monitoring bootstrap: no DSN must never load the SDK, early window errors and
// unhandled rejections are queued and replayed once after init, init is idempotent, and boundary
// captures initialize on demand without ever rejecting into the recovery surface.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installEarlyErrorQueue } from '../../lib/monitoring/early-errors';

const sentryMock = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

vi.mock('@sentry/nextjs', () => ({
  init: sentryMock.init,
  captureException: sentryMock.captureException,
  captureMessage: sentryMock.captureMessage,
}));

const DSN = 'https://key@o1.ingest.sentry.io/1';

type ErrorReport = {
  error?: unknown;
  message?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
};

function errorEvent(report: ErrorReport): Event {
  const event = new Event('error');
  for (const [key, value] of Object.entries(report)) {
    if (value !== undefined) Object.defineProperty(event, key, { value });
  }
  return event;
}

type MonitoringModule = typeof import('../../lib/monitoring/client-monitoring');
let monitoring: MonitoringModule | null = null;

async function loadMonitoring(): Promise<MonitoringModule> {
  monitoring = await import('../../lib/monitoring/client-monitoring');
  return monitoring;
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  sentryMock.init.mockReset();
});

afterEach(() => {
  monitoring?.resetClientMonitoringForTests();
  monitoring = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('delayed monitoring bootstrap', () => {
  it('queues early window errors and replays each once after init', async () => {
    const mod = await loadMonitoring();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    mod.startClientMonitoring();
    const error = new Error('early boom');
    window.dispatchEvent(
      errorEvent({
        error,
        message: 'early boom',
        filename: 'https://app.example/static/app.js',
        lineno: 12,
        colno: 3,
      }),
    );

    expect(sentryMock.init).not.toHaveBeenCalled();
    expect(sentryMock.captureException).not.toHaveBeenCalled();

    await mod.initializeClientMonitoring();
    expect(sentryMock.init).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException).toHaveBeenCalledWith(error);

    await mod.initializeClientMonitoring();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sentryMock.init).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException).toHaveBeenCalledTimes(1);
  });

  it('replays message-only window errors with their reported location', async () => {
    const mod = await loadMonitoring();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    mod.startClientMonitoring();
    window.dispatchEvent(
      errorEvent({
        message: 'Script error.',
        filename: 'https://cdn.example/app.js',
        lineno: 4,
        colno: 9,
      }),
    );

    await mod.initializeClientMonitoring();
    expect(sentryMock.captureMessage).not.toHaveBeenCalled();
    expect(sentryMock.captureException).toHaveBeenCalledTimes(1);
    const replayed = sentryMock.captureException.mock.calls[0]?.[0];
    expect(replayed).toBeInstanceOf(Error);
    expect((replayed as Error).message).toBe('Script error.');
    expect((replayed as Error).stack).toContain('https://cdn.example/app.js:4:9');
  });

  it('waits for the bounded idle fallback instead of loading on the next macrotask', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    const mod = await loadMonitoring();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    mod.startClientMonitoring();

    await vi.advanceTimersByTimeAsync(10);
    expect(sentryMock.init).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1990);
    await Promise.resolve();
    expect(sentryMock.init).toHaveBeenCalledTimes(1);
  });

  it('queues and replays unhandled rejections once', async () => {
    const mod = await loadMonitoring();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    mod.startClientMonitoring();
    const reason = new Error('rejected');
    const event = new Event('unhandledrejection');
    Object.defineProperty(event, 'reason', { value: reason });
    window.dispatchEvent(event);

    await mod.initializeClientMonitoring();
    expect(sentryMock.init).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException).toHaveBeenCalledWith(reason);
  });

  it('keeps error location fields in the early queue and empties it on take', () => {
    const target = new EventTarget();
    const queue = installEarlyErrorQueue(target);
    const error = new Error('queued');
    target.dispatchEvent(
      new ErrorEvent('error', {
        error,
        message: 'queued',
        filename: 'https://app.example/static/app.js',
        lineno: 12,
        colno: 3,
      }),
    );
    expect(queue.size).toBe(1);
    expect(queue.take()).toEqual([
      {
        kind: 'error',
        error,
        message: 'queued',
        filename: 'https://app.example/static/app.js',
        lineno: 12,
        colno: 3,
      },
    ]);
    expect(queue.size).toBe(0);
    expect(queue.take()).toEqual([]);
  });

  it('initializes once and keeps the shared SDK option invariants', async () => {
    const mod = await loadMonitoring();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    mod.startClientMonitoring();
    mod.startClientMonitoring();
    const early = new Error('early once');
    window.dispatchEvent(errorEvent({ error: early, message: 'early once' }));

    const first = mod.initializeClientMonitoring();
    const second = mod.initializeClientMonitoring();
    expect(first).toBe(second);
    await Promise.all([first, second]);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(sentryMock.init).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException).toHaveBeenCalledWith(early);

    const options = sentryMock.init.mock.calls[0]?.[0];
    expect(options).toMatchObject({
      dsn: DSN,
      enabled: true,
      tracesSampleRate: 0,
      traceLifecycle: 'static',
      maxBreadcrumbs: 0,
    });
    expect(options.beforeSendTransaction()).toBeNull();
    expect(
      options.beforeSend({
        event_id: '0123456789abcdef0123456789abcdef',
        message: 'boom',
        user: { id: 'wallet-owner' },
        request: { url: 'https://app.example/zh/portfolio?privy_oauth_code=SECRET' },
      }),
    ).toEqual({
      event_id: '0123456789abcdef0123456789abcdef',
      message: 'boom',
      transaction: '/zh/portfolio',
    });
    expect(
      options
        .integrations([{ name: 'GlobalHandlers' }, { name: 'Breadcrumbs' }])
        .map((one: { name: string }) => one.name),
    ).toEqual(['GlobalHandlers']);
  });

  it('replays early errors after a transient init failure with one deferred retry', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    const mod = await loadMonitoring();
    sentryMock.init.mockImplementationOnce(() => {
      throw new Error('SDK unavailable');
    });
    mod.startClientMonitoring();
    const early = new Error('early');
    window.dispatchEvent(errorEvent({ error: early }));
    await mod.initializeClientMonitoring();
    expect(sentryMock.init).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.dynamicImportSettled();
    expect(sentryMock.init).toHaveBeenCalledTimes(2);
    expect(sentryMock.captureException).toHaveBeenCalledExactlyOnceWith(early);
  });

  it('disposes early listeners after a second failure, but a boundary can still recover', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    const mod = await loadMonitoring();
    const remove = vi.spyOn(window, 'removeEventListener');
    const fail = () => {
      throw new Error('offline');
    };
    sentryMock.init.mockImplementationOnce(fail).mockImplementationOnce(fail);
    mod.startClientMonitoring();
    await mod.initializeClientMonitoring();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(60000);
    expect(sentryMock.init).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith('error', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('unhandledrejection', expect.any(Function));
    remove.mockRestore();
    const crash = new Error('boundary');
    await mod.captureClientException(crash);
    expect(sentryMock.captureException).toHaveBeenCalledExactlyOnceWith(crash);
  });

  it('initializes on demand for boundary captures and swallows reporting failures', async () => {
    const mod = await loadMonitoring();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    const error = new Error('boundary boom');

    await mod.captureClientException(error);
    expect(sentryMock.init).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException).toHaveBeenCalledWith(error);

    sentryMock.captureException.mockImplementationOnce(() => {
      throw new Error('monitoring is down');
    });
    let report: Promise<void> | undefined;
    expect(() => {
      report = mod.captureClientException(new Error('second'));
    }).not.toThrow();
    await expect(report).resolves.toBeUndefined();
  });
});

function sentryStaticRuntimeImports(source: string): string[] {
  const hits: string[] = [];
  const file = ts.createSourceFile('boundary.tsx', source, ts.ScriptTarget.Latest);
  function visit(node: Parameters<typeof ts.forEachChild>[0]) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      if (clause?.isTypeOnly) return;
      const bindings = ts.isImportDeclaration(node)
        ? node.importClause?.namedBindings
        : node.exportClause;
      if (
        bindings &&
        'elements' in bindings &&
        bindings.elements.length &&
        bindings.elements.every((item) => item.isTypeOnly) &&
        !(ts.isImportDeclaration(node) && node.importClause?.name)
      )
        return;
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        hits.push(node.moduleSpecifier.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return hits.filter((name) => name === '@sentry/nextjs');
}

describe('client monitoring bundle boundary', () => {
  it('never statically imports @sentry/nextjs from the client boot or boundary modules', () => {
    const files = [
      'instrumentation-client.ts',
      'app/error.tsx',
      'app/global-error.tsx',
      'lib/monitoring/client-monitoring.ts',
      'lib/monitoring/early-errors.ts',
    ];
    for (const relative of files) {
      const source = readFileSync(resolve(process.cwd(), relative), 'utf8');
      expect(sentryStaticRuntimeImports(source), relative).toEqual([]);
    }
    const bootstrap = readFileSync(
      resolve(process.cwd(), 'lib/monitoring/client-monitoring.ts'),
      'utf8',
    );
    expect(bootstrap).toMatch(/import\('@sentry\/nextjs'\)/);
  });

  it.each([
    "import { init } from '@sentry/nextjs'",
    "import {\n  init,\n} from '@sentry/nextjs'",
    "export {\n  init,\n} from '@sentry/nextjs'",
    "import '@sentry/nextjs'",
  ])('detects static value imports even across multiple lines: %s', (source) => {
    expect(sentryStaticRuntimeImports(source)).toEqual(['@sentry/nextjs']);
  });

  it('ignores the erased type-only import', () => {
    expect(sentryStaticRuntimeImports("import type * as SentrySdk from '@sentry/nextjs'")).toEqual(
      [],
    );
  });
});
