// Outbound monitoring event sanitizer lock.
//
// Every monitoring event leaves the browser and the server through `sanitizeEvent`. The contract is
// "construct from an allowlist, never copy from the input": the output is rebuilt field by field, so
// whatever the SDK adds (locals, source context lines, request bodies, breadcrumbs, user, device
// and culture contexts, a field a future SDK version introduces) is absent by construction. These
// tests feed one event shaped like the real SDK types with every sensitive carrier filled in, and
// pin the exact output — a new top-level key fails here, not in production.
import { describe, expect, it } from 'vitest';

import {
  NO_CUSTOM_FIELDS,
  sanitizeEvent,
  scrubText,
  type ScrubPolicy,
} from '../../lib/monitoring/sanitize-event';

const ADDRESS = '0x1111111111111111111111111111111111111111';
const TX_HASH = `0x${'a'.repeat(64)}`;
const SIGNATURE = `0x${'b'.repeat(130)}`;
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ3YWxsZXQifQ.c2lnbmF0dXJlLVNIQVBFLQ';
const POLICY: ScrubPolicy = {
  allowedTagKeys: new Set(['category', 'method_class', 'chain_id', 'failure_type', 'phase']),
  allowedExtraKeys: new Set(['duration_ms', 'phase']),
};

/** Every field of the SDK's `Event` type, each nested structure, plus one unknown future field. */
const FULL_EVENT = {
  event_id: '0123456789abcdef0123456789abcdef',
  timestamp: 1762700000.123,
  start_timestamp: 1762699999.9,
  level: 'error',
  platform: 'javascript',
  logger: 'rpc',
  server_name: 'ip-10-0-0-1',
  release: 'outrun@1.2.3+abcdef0',
  dist: '42',
  environment: 'production',
  sdk: {
    name: 'sentry.javascript.nextjs',
    version: '11.28.0',
    integrations: ['Breadcrumbs'],
    packages: [{ name: 'npm:@sentry/nextjs', version: '11.28.0' }],
    settings: { infer_ip: 'always' },
  },
  request: {
    url: 'https://app.example.com/zh/portfolio?privy_oauth_code=SECRET_CODE&state=SECRET_STATE',
    method: 'GET',
    headers: {
      cookie: `outrun_account=${ADDRESS}; session=SECRET_SESSION`,
      authorization: 'Bearer SECRET_BEARER',
    },
    cookies: { outrun_account: ADDRESS },
    data: { signature: SIGNATURE, txHash: TX_HASH },
    query_string: { privy_oauth_code: 'SECRET_CODE' },
    env: { REMOTE_ADDR: '203.0.113.7' },
  },
  transaction: '/zh/portfolio',
  modules: { '@sentry/nextjs': '11.28.0' },
  fingerprint: [`0x${'c'.repeat(64)}`],
  exception: {
    values: [
      {
        type: 'TransactionExecutionError',
        value: `Failed to send ${SIGNATURE} from ${ADDRESS} (https://rpc.example.com/v1?key=SECRET_KEY)`,
        module: 'viem',
        thread_id: 7,
        mechanism: { type: 'generic', handled: false, data: { signature: SIGNATURE } },
        stacktrace: {
          frames: [
            {
              filename: 'file:///home/someone/outrun/lib/web3/tx-executor.ts',
              abs_path: '/home/someone/outrun/lib/web3/tx-executor.ts',
              function: 'execute',
              module: 'lib/web3/tx-executor',
              lineno: 120,
              colno: 34,
              in_app: true,
              context_line: 'const signed = sign(tx);',
              pre_context: ['before'],
              post_context: ['after'],
              vars: { rawTx: SIGNATURE, address: ADDRESS },
            },
            {
              filename: '/_next/static/chunks/abc.js',
              function: 't',
              lineno: 1,
              colno: 2,
              in_app: false,
              vars: { token: 'SECRET_TOKEN' },
            },
          ],
          frames_omitted: [2, 9],
        },
      },
      { type: 'Error', value: `raw: ${JWT} Bearer abc.DEF.ghi-jkl_mno` },
    ],
  },
  breadcrumbs: [
    {
      timestamp: 1,
      category: 'fetch',
      data: { url: 'https://rpc.example.com', body: SIGNATURE },
      message: 'ok',
    },
    { category: 'ui.click', message: `[button]Copy ${ADDRESS}` },
    { category: 'console', message: 'privy: token SECRET_TOKEN' },
  ],
  contexts: {
    browser: { name: 'Chrome', version: '144.0.3719.92' },
    os: { name: 'macOS', version: '15.6.1', build: '24G90' },
    device: { family: 'Mac', model: 'MacBookPro18,1' },
    culture: { locale: 'zh-CN', timezone: 'Asia/Shanghai' },
    trace: { trace_id: 'd'.repeat(32), span_id: 'e'.repeat(16) },
    app: { app_start_time: 1 },
    runtime: { name: 'node', version: '26.15.1' },
    state: { state: 'x' },
  },
  tags: {
    url: 'https://app.example.com/zh/portfolio?privy_oauth_code=SECRET_CODE',
    browser: 'Chrome 144',
    category: 'rpc',
    method_class: 'eth_call',
    chain_id: '421614',
    failure_type: 'timeout',
    phase: 'simulate',
    address: ADDRESS,
    user_email: 'someone@example.com',
    raw: SIGNATURE,
  },
  extra: {
    address: ADDRESS,
    duration_ms: 1200,
    phase: 'simulate',
    nested: { signature: SIGNATURE },
  },
  user: {
    id: 'user_123',
    email: 'someone@example.com',
    ip_address: '203.0.113.7',
    username: ADDRESS,
    extra: { wallet: ADDRESS },
  },
  type: undefined,
  spans: [{ start_timestamp: 1 }],
  measurements: { lcp: { value: 1 } },
  debug_meta: { images: [] },
  sdkProcessingMetadata: { localVariables: { signature: SIGNATURE } },
  transaction_info: { source: 'url' },
  threads: { values: [{ id: 7, crashed: true, name: 'main' }] },
  future_field: { anything: 'SECRET_FUTURE' },
};

describe('sanitizeEvent — allowlist construction', () => {
  it('rebuilds the event from the allowlist: the output is exactly these keys and values', () => {
    expect(sanitizeEvent(FULL_EVENT, POLICY)).toEqual({
      event_id: '0123456789abcdef0123456789abcdef',
      timestamp: 1762700000.123,
      level: 'error',
      platform: 'javascript',
      environment: 'production',
      release: 'outrun@1.2.3+abcdef0',
      sdk: { name: 'sentry.javascript.nextjs', version: '11.28.0' },
      logger: 'rpc',
      transaction: '/zh/portfolio',
      exception: {
        values: [
          {
            type: 'TransactionExecutionError',
            value: 'Failed to send [hex] from [address] (https://rpc.example.com/v1)',
            module: 'viem',
            mechanism: { type: 'generic', handled: false },
            stacktrace: {
              frames: [
                {
                  filename: 'lib/web3/tx-executor.ts',
                  function: 'execute',
                  module: 'lib/web3/tx-executor',
                  lineno: 120,
                  colno: 34,
                  in_app: true,
                },
                {
                  filename: '_next/static/chunks/abc.js',
                  function: 't',
                  lineno: 1,
                  colno: 2,
                  in_app: false,
                },
              ],
            },
          },
          { type: 'Error', value: 'raw: [jwt] Bearer [token]' },
        ],
      },
      contexts: {
        browser: { name: 'Chrome', version: '144' },
        os: { name: 'macOS', version: '15' },
      },
      tags: {
        category: 'rpc',
        method_class: 'eth_call',
        chain_id: '421614',
        failure_type: 'timeout',
        phase: 'simulate',
      },
      extra: { duration_ms: 1200, phase: 'simulate' },
    });
  });

  it('carries no field outside the allowlist, top level or nested', () => {
    const out = sanitizeEvent(FULL_EVENT, POLICY)!;
    expect(Object.keys(out).sort()).toEqual(
      [
        'contexts',
        'environment',
        'event_id',
        'exception',
        'extra',
        'level',
        'logger',
        'platform',
        'release',
        'sdk',
        'tags',
        'timestamp',
        'transaction',
      ].sort(),
    );
    expect(Object.keys(out.contexts!)).toEqual(['browser', 'os']);
    const frame = out.exception!.values[0]!.stacktrace!.frames[0]!;
    expect(Object.keys(frame)).toEqual([
      'filename',
      'function',
      'module',
      'lineno',
      'colno',
      'in_app',
    ]);
    expect(Object.keys(out.exception!.values[0]!)).toEqual([
      'type',
      'value',
      'module',
      'mechanism',
      'stacktrace',
    ]);
    expect(Object.keys(out.sdk!)).toEqual(['name', 'version']);
  });

  it('keeps an exception value that carries only one allowlisted field', () => {
    const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [{ type: 'Error' }, { type: 'Error' }],
      [{ value: 'boom' }, { value: 'boom' }],
      [{ module: 'viem' }, { module: 'viem' }],
      [{ mechanism: { type: 'generic' } }, { mechanism: { type: 'generic' } }],
      [
        { stacktrace: { frames: [{ filename: 'a.ts' }] } },
        { stacktrace: { frames: [{ filename: 'a.ts' }] } },
      ],
    ];
    for (const [input, expected] of cases) {
      expect(sanitizeEvent({ exception: { values: [input] } })).toEqual({
        exception: { values: [expected] },
      });
    }
  });

  // The shape Sentry.captureRequestError produces for a server request error: route facts are the
  // way to tell render, route handler, server action and proxy failures apart, so they are kept —
  // as enums and pathnames. The request headers it stashes in processing metadata are not read.
  it('keeps the Next route facts of a server request error and drops everything request-specific', () => {
    const out = sanitizeEvent(
      {
        event_id: FULL_EVENT.event_id,
        transaction: 'GET /app/[locale]/memeverse/[verseId]/page',
        sdkProcessingMetadata: {
          normalizedRequest: { headers: { cookie: `outrun_account=${ADDRESS}` }, method: 'GET' },
        },
        contexts: {
          nextjs: {
            request_path: `/memeverse/21?privy_oauth_code=SECRET_CODE#frag`,
            router_kind: 'App Router',
            router_path: '/app/[locale]/memeverse/[verseId]/page',
            route_type: 'render',
          },
        },
        exception: {
          values: [
            {
              type: 'Error',
              value: 'digest boom',
              mechanism: {
                handled: false,
                type: 'auto.function.nextjs.on_request_error',
                data: { cause: SIGNATURE },
              },
            },
          ],
        },
      },
      POLICY,
    )!;
    expect(out.contexts).toEqual({
      nextjs: {
        router_kind: 'App Router',
        router_path: '/app/[locale]/memeverse/[verseId]/page',
        route_type: 'render',
        request_path: '/memeverse/21',
      },
    });
    expect(out.exception!.values[0]!.mechanism).toEqual({
      type: 'auto.function.nextjs.on_request_error',
      handled: false,
    });
    const dumped = JSON.stringify(out);
    expect(dumped).not.toContain('SECRET_CODE');
    expect(dumped).not.toContain(ADDRESS);
    expect(dumped).not.toContain(SIGNATURE);
  });

  it('drops route facts whose value is not one of the known router kinds or route types', () => {
    const out = sanitizeEvent(
      {
        event_id: FULL_EVENT.event_id,
        message: 'boom',
        contexts: { nextjs: { router_kind: 'Weird Router', route_type: 'SECRET_TYPE' } },
      },
      POLICY,
    )!;
    expect(out.contexts).toBeUndefined();
  });

  it('never emits locals, source context, absolute paths, or server name', () => {
    const dumped = JSON.stringify(sanitizeEvent(FULL_EVENT, POLICY));
    for (const secret of [
      'SECRET_CODE',
      'SECRET_STATE',
      'SECRET_SESSION',
      'SECRET_BEARER',
      'SECRET_KEY',
      'SECRET_TOKEN',
      'SECRET_FUTURE',
      'someone@example.com',
      '203.0.113.7',
      'ip-10-0-0-1',
      'user_123',
      'MacBookPro18',
      'Asia/Shanghai',
      'zh-CN',
      'const signed = sign(tx)',
      'abs_path',
      'context_line',
      'vars',
      'rawTx',
      '/home/someone',
      ADDRESS,
      TX_HASH,
      SIGNATURE,
      JWT,
    ]) {
      expect(dumped, `leaked: ${secret}`).not.toContain(secret);
    }
  });

  it('is idempotent: sanitizing its own output changes nothing', () => {
    const once = sanitizeEvent(FULL_EVENT, POLICY);
    expect(sanitizeEvent(once, POLICY)).toEqual(once);
  });

  it('drops event types that are not plain errors (transactions, replays, feedback, profiles)', () => {
    for (const type of ['transaction', 'replay_event', 'feedback', 'profile']) {
      expect(sanitizeEvent({ ...FULL_EVENT, type }, POLICY), type).toBeNull();
    }
  });

  it('drops input that is not an object, or an event with nothing reportable in it', () => {
    expect(sanitizeEvent(null, POLICY)).toBeNull();
    expect(sanitizeEvent('error', POLICY)).toBeNull();
    expect(sanitizeEvent([FULL_EVENT], POLICY)).toBeNull();
    expect(
      sanitizeEvent({ event_id: FULL_EVENT.event_id, exception: { values: [] } }, POLICY),
    ).toBeNull();
    expect(
      sanitizeEvent({ event_id: FULL_EVENT.event_id, exception: { values: 'not-a-list' } }, POLICY),
    ).toBeNull();
  });
});

describe('sanitizeEvent — free text', () => {
  it('keeps message events but scrubs them the same way', () => {
    expect(
      sanitizeEvent(
        {
          event_id: FULL_EVENT.event_id,
          message: `wallet ${ADDRESS}`,
          logentry: { message: `signed ${SIGNATURE}`, params: [SIGNATURE] },
        },
        POLICY,
      ),
    ).toEqual({
      event_id: FULL_EVENT.event_id,
      message: 'wallet [address]',
      logentry: { message: 'signed [hex]' },
    });
  });

  it('derives the page path from request.url when there is no transaction, without the query', () => {
    expect(
      sanitizeEvent(
        {
          event_id: FULL_EVENT.event_id,
          message: 'boom',
          transaction: '/memeverse/21?privy_oauth_code=SECRET_CODE',
          request: { url: 'https://app.example.com/zh/portfolio?privy_oauth_code=SECRET_CODE' },
        },
        POLICY,
      ),
    ).toEqual({ event_id: FULL_EVENT.event_id, message: 'boom', transaction: '/memeverse/21' });

    expect(
      sanitizeEvent(
        {
          event_id: FULL_EVENT.event_id,
          message: 'boom',
          request: { url: 'https://app.example.com/zh/portfolio?privy_oauth_code=SECRET_CODE#x' },
        },
        POLICY,
      ),
    ).toEqual({
      event_id: FULL_EVENT.event_id,
      message: 'boom',
      transaction: '/zh/portfolio',
    });
  });

  it('truncates long text and long frame lists', () => {
    const frames = Array.from({ length: 80 }, (_, index) => ({
      filename: `f${index}.ts`,
      lineno: index,
    }));
    const out = sanitizeEvent(
      {
        event_id: FULL_EVENT.event_id,
        message: `x${'y'.repeat(5000)}`,
        exception: { values: [{ type: 'Error', value: 'v'.repeat(5000), stacktrace: { frames } }] },
      },
      POLICY,
    )!;
    expect(out.message).toHaveLength(300);
    expect(out.exception!.values[0]!.value).toHaveLength(300);
    expect(out.exception!.values[0]!.stacktrace!.frames).toHaveLength(50);
    expect(out.exception!.values[0]!.stacktrace!.frames[0]!.filename).toBe('f0.ts');
  });
});

describe('sanitizeEvent — structural validation', () => {
  const base = { event_id: FULL_EVENT.event_id, message: 'boom' };

  it('drops identifiers, environment, release and level values that do not look like identifiers', () => {
    const out = sanitizeEvent(
      {
        ...base,
        event_id: 'not-hex',
        level: 'loud',
        platform: 'Java Script 9!',
        environment: 'prod https://x.example?t=SECRET_T',
        release: '<script>alert(1)</script>',
        logger: 'rpc; drop table',
        sdk: { name: 'sentry.javascript.nextjs', version: 'x'.repeat(40) },
        transaction: '/ok',
      },
      POLICY,
    )!;
    expect(out).toEqual({ message: 'boom', transaction: '/ok' });
  });

  it('keeps only name and major version for browser and os contexts', () => {
    const out = sanitizeEvent(
      {
        ...base,
        contexts: {
          browser: { name: 'Firefox', version: 'unknown' },
          os: { name: 'Android', version: '16.0.1', build: 'BUILD' },
        },
      },
      POLICY,
    )!;
    expect(out.contexts).toEqual({
      browser: { name: 'Firefox' },
      os: { name: 'Android', version: '16' },
    });
  });

  it('keeps numeric frame positions only when they are non-negative integers', () => {
    const out = sanitizeEvent(
      {
        ...base,
        exception: {
          values: [
            {
              type: 'Error',
              stacktrace: {
                frames: [
                  { filename: 'a.ts', lineno: -1, colno: 1.5, in_app: 'yes' },
                  { filename: 'b.ts', lineno: 3, colno: 4 },
                ],
              },
            },
          ],
        },
      },
      POLICY,
    )!;
    expect(out.exception!.values[0]!.stacktrace!.frames).toEqual([
      { filename: 'a.ts' },
      { filename: 'b.ts', lineno: 3, colno: 4 },
    ]);
  });
});

describe('sanitizeEvent — stack frame file paths', () => {
  it('reports a file from its repo root on, never the build machine directories before it', () => {
    const files = [
      '/home/someone/outrun/lib/web3/tx-executor.ts',
      'file:///home/someone/outrun/components/global/wallet.tsx',
      '/var/task/.next/server/app/[locale]/page.js',
      '/var/task/node_modules/.pnpm/viem@2.1.0/node_modules/viem/_esm/errors/rpc.js',
      'webpack://_N_E/./lib/web3/account.ts',
      '/_next/static/chunks/abc.js',
      '<anonymous>',
    ];
    const out = sanitizeEvent(
      {
        event_id: FULL_EVENT.event_id,
        exception: {
          values: [
            { type: 'Error', stacktrace: { frames: files.map((filename) => ({ filename })) } },
          ],
        },
      },
      POLICY,
    )!;
    expect(out.exception!.values[0]!.stacktrace!.frames.map((frame) => frame.filename)).toEqual([
      // The machine directories are cut; the repo-owned part of the path stays.
      'lib/web3/tx-executor.ts',
      'components/global/wallet.tsx',
      '.next/server/app/[locale]/page.js',
      'node_modules/.pnpm/viem@2.1.0/node_modules/viem/_esm/errors/rpc.js',
      'lib/web3/account.ts',
      '_next/static/chunks/abc.js',
      '<anonymous>',
    ]);
  });

  // Without withSentryConfig the SDK does not rewrite frame paths, so a server crash reports the
  // absolute build path. The project root is cut; anything else machine-shaped keeps the file name
  // only, because a path segment is not a reliable indicator of who owns it.
  it('never sends the build machine layout of this checkout or of a deploy root', () => {
    const files = [
      '/home/someone/outrun/proxy.ts',
      '/home/someone/outrun/scripts/check-csp-policy.mjs',
      '/home/someone/outrun/vendor/typescript-bridge/lib/typescript.js',
      'file:///home/someone/outrun/app/error.tsx',
      '/var/task/server.js',
      '/tmp/build/private/name.js',
    ];
    const out = sanitizeEvent(
      {
        event_id: FULL_EVENT.event_id,
        exception: {
          values: [
            { type: 'Error', stacktrace: { frames: files.map((filename) => ({ filename })) } },
          ],
        },
      },
      POLICY,
    )!;
    const names = out.exception!.values[0]!.stacktrace!.frames.map((frame) => frame.filename);
    expect(names).toEqual([
      'proxy.ts',
      'scripts/check-csp-policy.mjs',
      'vendor/typescript-bridge/lib/typescript.js',
      'app/error.tsx',
      'server.js',
      'name.js',
    ]);
    expect(names.join(' ')).not.toMatch(/home|Users|\/tmp|var\/task/);
  });

  // The server build reports absolute paths because `withSentryConfig` is not used (its dist-dir
  // rewrite is what would turn them into `app:///_next`). These are the shapes a Next server
  // actually produces; none may carry the checkout directory.
  it('strips this checkout from every server frame shape a Next build produces', () => {
    const cwd = process.cwd();
    const files = [
      `${cwd}/app/[locale]/memeverse/[verseId]/page.tsx`,
      `${cwd}/lib/data/onchain-source.ts`,
      `${cwd}/proxy.ts`,
      `${cwd}/instrumentation.ts`,
      `${cwd}/node_modules/.pnpm/viem@2.58.14/node_modules/viem/_esm/errors/rpc.js`,
      `${cwd}/.next/server/chunks/abc.js`,
      `${cwd}/scripts/check-csp-policy.mjs`,
      '/var/task/server.js',
    ];
    const out = sanitizeEvent(
      {
        event_id: FULL_EVENT.event_id,
        exception: {
          values: [
            { type: 'Error', stacktrace: { frames: files.map((filename) => ({ filename })) } },
          ],
        },
      },
      POLICY,
    )!;
    const names = out.exception!.values[0]!.stacktrace!.frames.map((frame) => frame.filename);
    expect(names.join(' ')).not.toContain(cwd);
    expect(names).toEqual([
      'app/[locale]/memeverse/[verseId]/page.tsx',
      'lib/data/onchain-source.ts',
      'proxy.ts',
      'instrumentation.ts',
      'node_modules/.pnpm/viem@2.58.14/node_modules/viem/_esm/errors/rpc.js',
      '.next/server/chunks/abc.js',
      'scripts/check-csp-policy.mjs',
      'server.js',
    ]);
  });

  // A Windows checkout reports backslash paths, and the machine directories in them (a user name,
  // a drive letter) must not survive. Normalising before the segment rule is what covers them.
  it('strips a Windows path down to the repository root', () => {
    const files = [
      'C:\\Users\\bob\\app\\x.ts',
      '\\Users\\bob\\lib\\y.ts',
      'D:\\work\\project\\components\\a.tsx',
    ];
    const out = sanitizeEvent(
      {
        event_id: FULL_EVENT.event_id,
        exception: {
          values: [
            { type: 'Error', stacktrace: { frames: files.map((filename) => ({ filename })) } },
          ],
        },
      },
      POLICY,
    )!;
    const names = out.exception!.values[0]!.stacktrace!.frames.map((frame) => frame.filename);
    expect(names).toEqual(['app/x.ts', 'lib/y.ts', 'components/a.tsx']);
    expect(names.join(' ')).not.toMatch(/bob|Users|work/);
  });

  // This module also runs in the browser, where a `process` polyfill may have no `cwd`. An earlier
  // version read `process.cwd()` to find the project root; the browser polyfill returns `/`, so the
  // rule silently stopped stripping machine paths on the client. Removing `cwd` here fails any
  // regression that reintroduces the dependency.
  it('strips machine paths even when process.cwd is unavailable', () => {
    const realCwd = process.cwd;
    // @ts-expect-error hiding the method for this test
    process.cwd = undefined;
    try {
      const files = [
        '/home/someone/outrun/lib/web3/tx-executor.ts',
        '/var/task/.next/server/app/[locale]/page.js',
        'app:///_next/static/chunks/abc.js',
        '/tmp/build/private/name.js',
      ];
      const out = sanitizeEvent(
        {
          event_id: FULL_EVENT.event_id,
          exception: {
            values: [
              { type: 'Error', stacktrace: { frames: files.map((filename) => ({ filename })) } },
            ],
          },
        },
        POLICY,
      )!;
      const names = out.exception!.values[0]!.stacktrace!.frames.map((frame) => frame.filename);
      expect(names.join(' ')).not.toMatch(/\/home\/|\/var\/task|\/tmp\//);
      expect(names).toContain('_next/static/chunks/abc.js');
    } finally {
      process.cwd = realCwd;
    }
  });

  it('does not leak the checkout directory when cwd is an ancestor or has a build-root name', () => {
    const realCwd = process.cwd;
    process.cwd = () => '/home/azkrale/Web3Project';
    try {
      const files = [
        '/home/azkrale/Web3Project/OutrunDapp/lib/data/onchain-source.ts',
        '/home/vendor/checkout/lib/x.ts',
        '/home/node_modules/checkout/lib/x.ts',
      ];
      const out = sanitizeEvent(
        {
          event_id: FULL_EVENT.event_id,
          exception: {
            values: [
              { type: 'Error', stacktrace: { frames: files.map((filename) => ({ filename })) } },
            ],
          },
        },
        POLICY,
      )!;
      const names = out.exception!.values[0]!.stacktrace!.frames.map((frame) => frame.filename);
      expect(names).toEqual(['lib/data/onchain-source.ts', 'lib/x.ts', 'lib/x.ts']);
      expect(names.join(' ')).not.toMatch(/home|Web3Project|checkout/);
    } finally {
      process.cwd = realCwd;
    }
  });

  it("reports this checkout's own paths relative to the repository root", () => {
    const out = sanitizeEvent(
      {
        event_id: FULL_EVENT.event_id,
        exception: {
          values: [
            {
              type: 'Error',
              stacktrace: {
                frames: [
                  { filename: `${process.cwd()}/scripts/check-csp-policy.mjs` },
                  { filename: `${process.cwd()}/proxy.ts` },
                ],
              },
            },
          ],
        },
      },
      POLICY,
    )!;
    expect(out.exception!.values[0]!.stacktrace!.frames.map((frame) => frame.filename)).toEqual([
      'scripts/check-csp-policy.mjs',
      'proxy.ts',
    ]);
  });

  it('drops an ancestor directory whose name is itself a known root segment', () => {
    const frame = (filename: string) =>
      sanitizeEvent({
        exception: {
          values: [{ type: 'Error', stacktrace: { frames: [{ filename }] } }],
        },
      })?.exception?.values[0]?.stacktrace?.frames[0]?.filename;
    expect(frame('/app/outrun/lib/web3/tx-executor.ts')).toBe('lib/web3/tx-executor.ts');
    expect(frame('/home/app/checkout/components/global/wallet.tsx')).toBe(
      'components/global/wallet.tsx',
    );
  });
});

describe('sanitizeEvent — tags and extra', () => {
  const base = { event_id: FULL_EVENT.event_id, message: 'boom' };

  it('emits no tags or extra without an explicit policy', () => {
    expect(
      sanitizeEvent({ ...base, tags: { category: 'rpc' }, extra: { duration_ms: 1 } }),
    ).toEqual(base);
    expect(NO_CUSTOM_FIELDS.allowedTagKeys.size).toBe(0);
    expect(NO_CUSTOM_FIELDS.allowedExtraKeys.size).toBe(0);
  });

  it('keeps only the allowed keys, only primitive values, scrubbed', () => {
    const out = sanitizeEvent(
      {
        ...base,
        tags: {
          category: 'rpc',
          allowed: SIGNATURE,
          skipped: { nested: true },
          chain_id: 421614,
          ok: true,
        },
        extra: { phase: `send ${ADDRESS}`, dropped: 'nope', nested: { a: 1 }, at: SIGNATURE },
      },
      {
        allowedTagKeys: new Set(['category', 'allowed', 'chain_id', 'ok', 'skipped']),
        allowedExtraKeys: new Set(['phase', 'at']),
      },
    )!;
    expect(out.tags).toEqual({ category: 'rpc', allowed: '[hex]', chain_id: 421614, ok: true });
    expect(out.extra).toEqual({ phase: 'send [address]', at: '[hex]' });
  });

  it('caps the number of tags and extra entries', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`k${index}`, index]));
    const keys = new Set(Object.keys(many));
    const out = sanitizeEvent(
      { ...base, tags: many, extra: many },
      { allowedTagKeys: keys, allowedExtraKeys: keys },
    )!;
    expect(Object.keys(out.tags!)).toHaveLength(20);
    expect(Object.keys(out.extra!)).toHaveLength(20);
  });
});

describe('scrubText', () => {
  it('rewrites each sensitive shape this app can produce', () => {
    expect(scrubText(`from ${ADDRESS}`)).toBe('from [address]');
    expect(scrubText(`tx ${TX_HASH}`)).toBe('tx [hex]');
    expect(scrubText(`sig ${SIGNATURE}`)).toBe('sig [hex]');
    expect(scrubText('https://app.example.com/cb?privy_oauth_code=SECRET&state=S#frag')).toBe(
      'https://app.example.com/cb',
    );
    expect(scrubText(`(https://rpc.example.com/v1?key=SECRET_KEY)`)).toBe(
      '(https://rpc.example.com/v1)',
    );
    // A key in the path is cut, and the host still names the provider in the report.
    expect(scrubText('https://mainnet.infura.io/v3/0123456789abcdef0123456789abcdef')).toBe(
      'https://mainnet.infura.io/v[redacted]',
    );
    expect(scrubText(`Bearer abc.DEF.ghi-jkl_mno`)).toBe('Bearer [token]');
    expect(scrubText(`id ${JWT}`)).toBe('id [jwt]');
    expect(
      scrubText(
        `{"method":"eth_sendRawTransaction","signature":"${SIGNATURE}","access_token":"SECRET"}`,
      ),
    ).toBe(
      '{"method":"eth_sendRawTransaction","signature":"[redacted]","access_token":"[redacted]"}',
    );
    expect(scrubText('boom\u0000\u001f')).toBe('boom');
  });

  it('cuts a provider key in the path but keeps the host, and strips URL userinfo', () => {
    // The key these providers put in the path is not a query parameter, so the tail strip alone
    // would leave it in the report.
    expect(scrubText('https://base-mainnet.g.alchemy.com/v2/abcSECRETkey123')).toBe(
      'https://base-mainnet.g.alchemy.com/v[redacted]',
    );
    expect(scrubText('https://user:pass@rpc.example.com/path')).toBe(
      'https://rpc.example.com/path',
    );
  });

  it('rewrites upper-case 0X and bare 64-hex key material', () => {
    const key = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
    expect(scrubText(`key ${key} end`)).toBe('key [hex] end');
    expect(scrubText(`key 0X${key.toUpperCase()} end`)).toBe('key [hex] end');
  });

  it('leaves ordinary text, chain ids and selectors alone, and truncates at the cap', () => {
    expect(scrubText('Chain 421614 (0x67a3e), selector 0xa9059cbb')).toBe(
      'Chain 421614 (0x67a3e), selector 0xa9059cbb',
    );
    expect(scrubText('Error: execution reverted: InsufficientBalance()')).toBe(
      'Error: execution reverted: InsufficientBalance()',
    );
    expect(scrubText('z'.repeat(1000))).toHaveLength(300);
  });
});
