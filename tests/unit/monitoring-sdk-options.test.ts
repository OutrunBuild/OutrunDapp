// SDK option lock.
//
// Three things fail here instead of silently in production: a keep list naming an integration the
// installed SDK no longer ships (an SDK upgrade that renames or removes it would open a monitoring
// gap nobody notices), a collector finding its way onto a keep list, and a `dataCollection` switch
// left to the SDK's "collect" default.
import { createRequire } from 'node:module';
import { dirname } from 'node:path';

import * as Sentry from '@sentry/nextjs';
import { describe, expect, it } from 'vitest';

import {
  CLIENT_INTEGRATIONS,
  SERVER_INTEGRATIONS,
  outboundOptions,
} from '../../lib/monitoring/sdk-options';

type Named = { name: string };

// The browser package is a transitive dependency: resolve it from @sentry/nextjs, not from the root.
const require = createRequire(import.meta.url);
const browser: { getDefaultIntegrations: (options: object) => Named[] } = require(
  require.resolve('@sentry/browser', {
    paths: [dirname(require.resolve('@sentry/nextjs/package.json'))],
  }),
);

const browserDefaultNames = browser.getDefaultIntegrations({}).map((one) => one.name);
const serverDefaultNames = Sentry.getDefaultIntegrations({ tracesSampleRate: 0 }).map(
  (one) => one.name,
);

describe('monitoring SDK keep lists', () => {
  it('name only integrations the installed SDK really has', () => {
    // The Next client build adds this one on top of the browser defaults; it is not exported.
    const nextClientOnly = new Set(['NextjsClientStackFrameNormalization']);
    for (const name of CLIENT_INTEGRATIONS) {
      expect(
        browserDefaultNames.includes(name) || nextClientOnly.has(name),
        `${name} is not a default client integration of the installed SDK`,
      ).toBe(true);
    }
    for (const name of SERVER_INTEGRATIONS) {
      expect(
        serverDefaultNames,
        `${name} is not a default server integration of the installed SDK`,
      ).toContain(name);
    }
  });

  it('keeps the integrations that capture errors in the first place', () => {
    for (const name of ['GlobalHandlers', 'BrowserApiErrors']) {
      expect(CLIENT_INTEGRATIONS.has(name)).toBe(true);
    }
    for (const name of ['OnUncaughtException', 'OnUnhandledRejection']) {
      expect(SERVER_INTEGRATIONS.has(name)).toBe(true);
    }
  });

  it('never keeps a collector', () => {
    const collectors = [
      'Breadcrumbs',
      'Console',
      'HttpContext',
      'CultureContext',
      'BrowserSession',
      'BrowserTracing',
      'ConversationId',
      'RequestData',
      'ContextLines',
      'LocalVariablesAsync',
      'Modules',
      'Context',
      'ProcessSession',
      'Postgres',
    ];
    for (const name of collectors) {
      expect(CLIENT_INTEGRATIONS.has(name), `${name} is on the client keep list`).toBe(false);
      expect(SERVER_INTEGRATIONS.has(name), `${name} is on the server keep list`).toBe(false);
    }
  });

  it('installs exactly the kept integrations from a default list', () => {
    const named = (name: string): Named => ({ name });
    const defaults = [
      named('GlobalHandlers'),
      named('Breadcrumbs'),
      named('Console'),
      named('Dedupe'),
      named('SomeIntegrationAFutureSdkAdds'),
    ];
    expect(
      outboundOptions(CLIENT_INTEGRATIONS)
        .integrations(defaults)
        .map((one) => one.name),
    ).toEqual(['GlobalHandlers', 'Dedupe']);
    expect(
      outboundOptions(SERVER_INTEGRATIONS)
        .integrations(defaults)
        .map((one) => one.name),
    ).toEqual(['Dedupe']);
  });
});

describe('monitoring SDK outbound options', () => {
  it('switches every dataCollection entry off', () => {
    const off = (value: unknown, path: string): void => {
      if (typeof value === 'boolean') {
        expect(value, `${path} is on`).toBe(false);
      } else if (Array.isArray(value)) {
        expect(value, `${path} is not empty`).toHaveLength(0);
      } else if (typeof value === 'number') {
        expect(value, `${path} is not zero`).toBe(0);
      } else if (typeof value === 'object' && value !== null) {
        for (const [key, inner] of Object.entries(value)) off(inner, `${path}.${key}`);
      } else {
        throw new Error(`${path} is neither a switch nor a group: ${String(value)}`);
      }
    };
    off(outboundOptions(CLIENT_INTEGRATIONS).dataCollection, 'dataCollection');
  });

  it('sends no performance data and sanitizes error events at the exit', () => {
    const options = outboundOptions(SERVER_INTEGRATIONS);
    expect(options.tracesSampleRate).toBe(0);
    expect(options.beforeSendTransaction()).toBeNull();
    const event = {
      event_id: '0123456789abcdef0123456789abcdef',
      message: 'boom',
      user: { id: 'wallet-owner' },
      request: { url: 'https://app.example.com/zh/portfolio?privy_oauth_code=SECRET' },
    };
    expect(options.beforeSend(event as never)).toEqual({
      event_id: '0123456789abcdef0123456789abcdef',
      message: 'boom',
      transaction: '/zh/portfolio',
    });
  });
});
