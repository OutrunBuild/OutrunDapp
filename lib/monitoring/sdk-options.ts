// Options shared by every SDK client this app creates, browser and server. What may leave is
// decided here and in sanitize-event.ts, nowhere else.
//
// Integrations are kept by name rather than removed by name: a default integration a future SDK
// version adds stays out until someone adds it to a keep list. The collection the SDK does by
// default (cookies, headers, bodies, URL queries, local variables, source context) is switched off
// at the SDK level as well — the exit allowlist already drops it, and not collecting it keeps it out
// of memory and out of the envelope in the first place.
import type * as Sentry from '@sentry/nextjs';

import { sanitizeEvent, type SanitizedEvent } from './sanitize-event';

// The package exports values, not these type names; deriving them from its signatures keeps them
// tied to the installed SDK version.
type SdkOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;
type ErrorEvent = Parameters<NonNullable<SdkOptions['beforeSend']>>[0];
type Integration = ReturnType<typeof Sentry.getDefaultIntegrations>[number];
type DataCollection = NonNullable<SdkOptions['dataCollection']>;
/**
 * `Required` on purpose: an SDK upgrade that adds a `dataCollection` key fails to compile until this
 * object names it, instead of silently falling back to that key's "collect" default.
 */
type EveryCollectionSwitch = Required<DataCollection>;

/** Browser: the error-capture core and Next's stack-frame normalisation. Nothing else. */
export const CLIENT_INTEGRATIONS: ReadonlySet<string> = new Set([
  'EventFilters',
  'FunctionToString',
  'BrowserApiErrors',
  'GlobalHandlers',
  'LinkedErrors',
  'Dedupe',
  'NextjsClientStackFrameNormalization',
]);

/**
 * Server: the error-capture core only. Request data, context lines, local variables, the module
 * list, host context, sessions and the datastore / queue / AI auto-instrumentation are not installed.
 */
export const SERVER_INTEGRATIONS: ReadonlySet<string> = new Set([
  'EventFilters',
  'FunctionToString',
  'LinkedErrors',
  'Dedupe',
  'OnUncaughtException',
  'OnUnhandledRejection',
]);

// Every `dataCollection` default in SDK 11 is "collect"; each one is named here so none falls back.
const COLLECT_NOTHING: EveryCollectionSwitch = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
};

export function outboundOptions(keep: ReadonlySet<string>) {
  return {
    // No performance data leaves, whatever a later change does to the sampling rate. Static
    // lifecycle is what makes `beforeSendTransaction` apply at all (the SDK default, span
    // streaming, ignores it); no tracing integration is installed either way.
    tracesSampleRate: 0,
    traceLifecycle: 'static' as const,
    beforeSendTransaction: () => null,
    // The SDK's error-event type requires a `type` key (always undefined); the rebuilt event simply
    // has none, which is the same value to the SDK and one key less on the wire. After this runs the
    // SDK still adds its own metadata when it builds the envelope (`sdk.integrations`, `packages`,
    // `settings` — names and versions only, no user data), so the allowlist governs the event, not
    // the envelope the SDK wraps around it.
    beforeSend: (event: ErrorEvent) =>
      sanitizeEvent(event) as (SanitizedEvent & { type: undefined }) | null,
    dataCollection: COLLECT_NOTHING,
    maxBreadcrumbs: 0,
    integrations: (defaults: Integration[]) => defaults.filter((one) => keep.has(one.name)),
  };
}
