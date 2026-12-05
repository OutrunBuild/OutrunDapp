import * as Sentry from '@sentry/nextjs';

import { CLIENT_INTEGRATIONS, outboundOptions } from '@/lib/monitoring/sdk-options';

// Browser-side monitoring, loaded by Next before hydration (instrumentation-client file convention):
// unhandled errors and rejections, plus the error boundaries' explicit captures. Without a DSN the
// SDK stays off — nothing is created, nothing is sent.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

Sentry.init({
  // Spread first: a future key in the shared options must not be able to turn the client back on
  // when there is no DSN to send to.
  ...outboundOptions(CLIENT_INTEGRATIONS),
  dsn,
  enabled: Boolean(dsn),
});
