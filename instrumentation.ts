import type { Instrumentation } from 'next';
import * as Sentry from '@sentry/nextjs';

import { serverDsn } from '@/lib/monitoring/csp-report';
import { SERVER_INTEGRATIONS, outboundOptions } from '@/lib/monitoring/sdk-options';

// Server-side monitoring. Without a DSN the SDK stays off: nothing is created, nothing is sent.
// Every request error Next surfaces (render, route handler, server action, proxy) goes through
// onRequestError; uncaught exceptions and unhandled rejections in this process go through the two
// integrations kept in SERVER_INTEGRATIONS.
export function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const dsn = serverDsn();
  Sentry.init({
    // Spread first: a future key in the shared options must not be able to turn the client back on
    // when there is no DSN to send to.
    ...outboundOptions(SERVER_INTEGRATIONS),
    dsn,
    enabled: Boolean(dsn),
    // No tracing here, so no OpenTelemetry provider and no load-time hooks for datastore modules.
    enableOpenTelemetrySetup: false,
    enableRuntimeChannelInjection: false,
  });
}

export const onRequestError: Instrumentation.onRequestError = Sentry.captureRequestError;
