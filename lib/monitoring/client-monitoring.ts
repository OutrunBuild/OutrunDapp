// Browser monitoring bootstrap. `@sentry/nextjs` is loaded with a dynamic import only after the
// page is idle (or on demand when an error boundary reports a crash), so the app shell does not
// carry the SDK in its initial bundle. Until init completes, uncaught errors/rejections are held by
// a tiny first-party queue and replayed once afterwards. Without a DSN nothing is installed,
// loaded or sent.
import type * as SentrySdk from '@sentry/nextjs';

import {
  installEarlyErrorQueue,
  type EarlyErrorQueue,
  type QueuedEarlyError,
} from './early-errors';

type MonitoringSdk = typeof SentrySdk;

const INIT_IDLE_TIMEOUT_MS = 2_000;

let started = false;
let retried = false;
let queue: EarlyErrorQueue | null = null;
let sdk: MonitoringSdk | null = null;
let initPromise: Promise<void> | null = null;
let cancelScheduledInit: (() => void) | null = null;

function publicDsn(): string | undefined {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  return dsn ? dsn : undefined;
}

function scheduleIdle(task: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(task, { timeout: INIT_IDLE_TIMEOUT_MS });
    return () => {
      window.cancelIdleCallback(id);
    };
  }
  // Bounded idle approximation for browsers without requestIdleCallback: wait out the same
  // upper bound instead of racing hydration/LCP on the next macrotask.
  const id = window.setTimeout(task, INIT_IDLE_TIMEOUT_MS);
  return () => {
    window.clearTimeout(id);
  };
}

function replayQueuedErrors(sentry: MonitoringSdk, queued: readonly QueuedEarlyError[]): void {
  for (const item of queued) {
    try {
      if (item.kind === 'rejection') {
        sentry.captureException(item.reason);
        continue;
      }
      if (item.error !== undefined && item.error !== null) {
        sentry.captureException(item.error);
      } else if (item.message) {
        const error = new Error(item.message);
        const location = [item.filename, item.lineno, item.colno]
          .filter((part) => part !== undefined && part !== '')
          .join(':');
        if (location) error.stack = `${error.name}: ${item.message}\n    at ${location}`;
        sentry.captureException(error);
      }
    } catch {
      // Replay must not stop later queued events or page boot.
    }
  }
}

async function loadAndInit(dsn: string): Promise<void> {
  try {
    const [Sentry, { CLIENT_INTEGRATIONS, outboundOptions }] = await Promise.all([
      import('@sentry/nextjs'),
      import('./sdk-options'),
    ]);
    Sentry.init({
      // Spread first: a future key in the shared options must not be able to turn the client back
      // on when there is no DSN to send to.
      ...outboundOptions(CLIENT_INTEGRATIONS),
      dsn,
      enabled: Boolean(dsn),
    });
    sdk = Sentry;
    const queued = queue?.take() ?? [];
    queue = null;
    replayQueuedErrors(Sentry, queued);
  } catch {
    initPromise = null;
    // Retain early errors for one retry only. A later boundary may still request the SDK
    // explicitly, but an offline browser must not keep listeners or a retry loop forever.
    if (queue && !retried) {
      retried = true;
      const timer = window.setTimeout(() => {
        cancelScheduledInit = null;
        void initializeClientMonitoring();
      }, INIT_IDLE_TIMEOUT_MS);
      cancelScheduledInit = () => window.clearTimeout(timer);
    } else {
      queue?.dispose();
      queue = null;
    }
  }
}

/** Start the deferred browser monitoring setup (no-op without a DSN). */
export function startClientMonitoring(): void {
  if (started || sdk || typeof window === 'undefined') return;
  if (!publicDsn()) return;
  started = true;
  queue = installEarlyErrorQueue();
  cancelScheduledInit = scheduleIdle(() => {
    cancelScheduledInit = null;
    void initializeClientMonitoring();
  });
}

/** Load and initialize the SDK once; repeat calls share the same in-flight/ready state. */
export function initializeClientMonitoring(): Promise<void> {
  if (sdk) return Promise.resolve();
  if (initPromise) return initPromise;
  const dsn = publicDsn();
  if (!dsn) return Promise.resolve();
  cancelScheduledInit?.();
  cancelScheduledInit = null;
  initPromise = loadAndInit(dsn);
  return initPromise;
}

/**
 * Report an error boundary crash. Initializes the SDK on demand when it is not ready yet; all
 * failures are swallowed because reporting must never break the recovery surface.
 */
export async function captureClientException(error: unknown): Promise<void> {
  try {
    if (!publicDsn()) return;
    await initializeClientMonitoring();
    if (!sdk) return;
    sdk.captureException(error);
  } catch {
    // Reporting must never be the reason the recovery surface fails.
  }
}

export function resetClientMonitoringForTests(): void {
  cancelScheduledInit?.();
  cancelScheduledInit = null;
  queue?.dispose();
  queue = null;
  sdk = null;
  initPromise = null;
  started = false;
  retried = false;
}
