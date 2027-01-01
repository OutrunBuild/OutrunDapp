import type { Instrumentation } from 'next';

import { serverDsn } from '@/lib/monitoring/csp-report';
import { assertRuntimeEnvironment } from '@/lib/web3/chains.server';
import { SERVER_INTEGRATIONS, outboundOptions } from '@/lib/monitoring/sdk-options';

// Server-side monitoring. Without a DSN the SDK is never imported: nothing is created, nothing
// is sent. Every request error Next surfaces (render, route handler, server action, proxy) goes
// through onRequestError when Sentry is initialized; uncaught exceptions and unhandled rejections
// in this process go through the two integrations kept in SERVER_INTEGRATIONS.
let captureRequestError: Instrumentation.onRequestError | null = null;

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  assertRuntimeEnvironment();
  const dsn = serverDsn();
  if (!dsn) return;
  const Sentry = await import('@sentry/nextjs');
  Sentry.init({
    // Spread first: a future key in the shared options must not be able to turn the client back on
    // when there is no DSN to send to.
    ...outboundOptions(SERVER_INTEGRATIONS),
    dsn,
    enabled: true,
    // No tracing here, so no OpenTelemetry provider and no load-time hooks for datastore modules.
    enableOpenTelemetrySetup: false,
    enableRuntimeChannelInjection: false,
  });
  captureRequestError = Sentry.captureRequestError;
}

export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  captureRequestError?.(error, request, context);
};
