// Outbound event sanitizer — the single exit every monitoring event passes through before it
// leaves the browser or the server.
//
// Construct, never copy: the output is rebuilt field by field from the allowlist that is
// `SanitizedEvent`, so whatever the SDK adds now or later (locals, source context lines, request
// bodies, breadcrumbs, user, device and culture contexts, a field a future SDK version introduces)
// is absent by construction rather than by remembering to delete it. Free text (error messages,
// file names) cannot be allowlisted the same way: it goes through `scrubText`, which rewrites the
// sensitive shapes this app can produce and truncates. That part is best effort — a message
// carrying user data in an unrecognised shape still leaves — which is why the usual carriers
// (frame `vars`, request and response bodies, breadcrumbs) are never read in the first place.

type SanitizedPrimitive = string | number | boolean;
type UnknownRecord = Record<string, unknown>;

/** The outbound shape. Every key is on the allowlist; nothing outside this type is ever emitted. */
export type SanitizedEvent = {
  /** Always absent: a typed event (transaction, replay, feedback, profile) is dropped, never rebuilt. */
  type?: undefined;
  event_id?: string;
  timestamp?: number;
  level?: 'fatal' | 'error' | 'warning' | 'log' | 'info' | 'debug';
  platform?: string;
  environment?: string;
  release?: string;
  sdk?: { name: string; version: string };
  logger?: string;
  /** Page path or route name, without query or fragment. */
  transaction?: string;
  message?: string;
  logentry?: { message: string };
  exception?: { values: SanitizedException[] };
  contexts?: {
    browser?: { name: string; version?: string };
    os?: { name: string; version?: string };
    nextjs?: SanitizedNextjsContext;
  };
  tags?: Record<string, SanitizedPrimitive>;
  extra?: Record<string, SanitizedPrimitive>;
};

export type SanitizedException = {
  type?: string;
  value?: string;
  module?: string;
  /** Only the kind of capture — `type` is what the SDK's type requires; `mechanism.data` is free-form and stays out. */
  mechanism?: { type: string; handled?: boolean };
  stacktrace?: { frames: SanitizedFrame[] };
};

/**
 * Route facts Next's `onRequestError` attaches to a server request error: where it happened. Never
 * what was sent — the request path is the pathname, the request headers are not read.
 */
export type SanitizedNextjsContext = {
  router_kind?: 'App Router' | 'Pages Router';
  router_path?: string;
  route_type?: 'render' | 'route' | 'action' | 'proxy';
  request_path?: string;
};

export type SanitizedFrame = {
  filename?: string;
  function?: string;
  module?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
};

export type ScrubPolicy = {
  /** Tag keys instrumentation may set; every other tag is dropped. */
  allowedTagKeys: ReadonlySet<string>;
  /** `extra` keys instrumentation may set; every other entry is dropped. */
  allowedExtraKeys: ReadonlySet<string>;
};

/** Nothing beyond the event itself is allowed until an instrumentation site declares a key. */
export const NO_CUSTOM_FIELDS: ScrubPolicy = Object.freeze({
  allowedTagKeys: new Set<string>(),
  allowedExtraKeys: new Set<string>(),
});

const MAX_TEXT_LENGTH = 300;
const MAX_FRAME_COUNT = 50;
const MAX_EXCEPTION_COUNT = 10;
const MAX_PAIR_COUNT = 20;
const ROUTER_KINDS: ReadonlySet<'App Router' | 'Pages Router'> = new Set([
  'App Router',
  'Pages Router',
]);
const ROUTE_TYPES: ReadonlySet<'render' | 'route' | 'action' | 'proxy'> = new Set([
  'render',
  'route',
  'action',
  'proxy',
]);

const EVENT_ID = /^[0-9a-f]{32}$/;
const LEVELS: ReadonlySet<string> = new Set(['fatal', 'error', 'warning', 'log', 'info', 'debug']);
/** Lower-case tokens: `platform`, `environment`, `logger`. */
const TOKEN = /^[a-z0-9_.-]{1,64}$/;
/** A release name, e.g. `package@1.2.3+<sha>`. */
const RELEASE = /^[A-Za-z0-9._@:+/-]{1,128}$/;
const SDK_NAME = /^[a-z0-9._-]{1,64}$/;
const SDK_VERSION = /^[0-9A-Za-z.-]{1,32}$/;
const MAJOR_VERSION = /^(\d+)/;

// The shapes this app can put into an error message: wallet addresses, tx hashes, raw transactions
// and signatures, URL queries and fragments, JWTs, bearer tokens, JSON values under credential-like
// keys. An unrecognised shape is not caught — see the header.
const URL_TAIL = /(https?:\/\/[^\s"'<>?#)\]]+)(?:\?[^\s"'<>#)\]]*)?(?:#[^\s"'<>#)\]]*)?/g;
const CREDENTIAL_VALUE =
  /("(?:signature|authorization|private_?key|access_?token|refresh_?token|id_?token|session_?token|secret|password|api_?key)"\s*:\s*)"[^"]*"/gi;
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/g;
// `0X` occurs in serialised keys; a bare 64-hex run is how a private key is often printed.
const HASH_OR_SIGNATURE = /\b0[xX][0-9a-fA-F]{64,}\b/g;
const BARE_KEY = /\b[0-9a-fA-F]{64}\b/g;
const WALLET_ADDRESS = /\b0[xX][0-9a-fA-F]{40}\b/g;
/** `scheme://user:pass@host` — the credential pair is never useful in a stack message. */
const PROVIDER_KEY_PATH = /\/v[23]\/[^\s/?#"'<>]+/gi;
const URL_USERINFO = /\b(https?:\/\/)[^\s/@"'<>]+:[^\s/@"'<>]+@/g;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Rewrites the known sensitive shapes and caps the length of one piece of free text. A provider key
 * can sit in the URL path (`https://host/v3/<key>`, Infura's shape), which the tail strip below
 * would keep, so that segment is cut in place — the host still identifies the provider. Everything
 * the tail strip removes (query, fragment, userinfo) is where the other credential shapes live.
 * `redactRpcSecrets` is deliberately not reused here: it replaces a whole URL, which would swallow
 * the punctuation around it and make the message harder to read for no extra protection.
 */
export function scrubText(input: string): string {
  return input
    .replace(PROVIDER_KEY_PATH, '/v[redacted]')
    .replace(URL_USERINFO, '$1')
    .replace(URL_TAIL, '$1')
    .replace(CREDENTIAL_VALUE, '$1"[redacted]"')
    .replace(JWT, '[jwt]')
    .replace(BEARER, 'Bearer [token]')
    .replace(HASH_OR_SIGNATURE, '[hex]')
    .replace(BARE_KEY, '[hex]')
    .replace(WALLET_ADDRESS, '[address]')
    .replace(CONTROL, '')
    .slice(0, MAX_TEXT_LENGTH);
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLevel(value: unknown): value is SanitizedEvent['level'] {
  return typeof value === 'string' && LEVELS.has(value);
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Scrubbed free text, or undefined when nothing is left worth sending. */
function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = scrubText(value);
  return clean.length > 0 ? clean : undefined;
}

function token(value: unknown): string | undefined {
  return typeof value === 'string' && TOKEN.test(value) ? value : undefined;
}

function release(value: unknown): string | undefined {
  return typeof value === 'string' && RELEASE.test(value) ? value : undefined;
}

function position(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function primitive(value: unknown): SanitizedPrimitive | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  return text(value);
}

/**
 * Drops everything after `?` or `#`; an http(s) URL keeps only its pathname. A `webpack://` module
 * path is passed through untouched: `new URL()` would turn it into an absolute path and hide the
 * build-relative form the frame sanitiser relies on.
 */
function pathOnly(value: string): string {
  if (!value.includes('://') || value.startsWith('webpack:')) return value.split(/[?#]/, 1)[0];
  try {
    return new URL(value).pathname;
  } catch {
    return value.split(/[?#]/, 1)[0];
  }
}

/**
 * Turns a stack-frame filename into something that locates the code without carrying the build
 * machine's layout. The privacy rule comes first: a path from a deploy root or another checkout
 * must not keep its directory names, and every segment before the repository root — a home
 * directory, a user name, a deploy directory, a drive letter — is dropped by construction.
 *
 * Server frames from the running checkout are stripped against `process.cwd()` first. When that
 * fast path is unavailable (browser polyfill, another machine's stack), the path is cut at a
 * build-output root (`.next`, `node_modules`, `vendor`) or at the last source root segment.
 * The trade-off is deliberate: a repo-relative path that itself nests a root-named directory
 * (e.g. `app/docs/`) loses its leading prefix rather than risking a machine directory leak.
 *
 * This runs in the browser too, where `process.cwd()` is a polyfill returning `/`; the checkout
 * fast path is skipped there and the segment fallback handles the frame.
 */
const REPO_ROOTS = new Set([
  'app',
  'components',
  'lib',
  'scripts',
  'tests',
  'vendor',
  'subgraph',
  'contracts',
  'deployments',
  'docs',
  '.next',
  'node_modules',
]);
const BUILD_OUTPUT_ROOTS = new Set(['.next', 'node_modules', 'vendor']);
const SITE_ASSET = /^\/?(?:_next|fonts|app:\/\/_next)\//;
const SYNTHETIC = /^<[^>]*>$/;

type NodeProcessLike = { cwd?: () => string };

function checkoutRoot(): string | undefined {
  // `process.cwd` is a Node API that Turbopack flags when this shared sanitizer is pulled into
  // the Edge instrumentation graph. Read it through globalThis at runtime; Node exposes it,
  // Edge/browser bundles get undefined and fall through to the segment rule.
  const nodeProcess = (globalThis as { process?: NodeProcessLike }).process;
  if (typeof nodeProcess?.cwd !== 'function') return undefined;
  try {
    const cwd = nodeProcess.cwd();
    if (typeof cwd !== 'string') return undefined;
    const normalized = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
    return normalized.length > 1 ? normalized : undefined;
  } catch {
    return undefined;
  }
}

function fromRoot(input: string): string {
  // Windows frames arrive backslash-separated; normalise before any segment logic so one rule
  // covers both. `file://` and query/fragment are stripped for the same reason.
  const path = input
    .replace(/^file:\/\//, '')
    .split(/[?#]/, 1)[0]!
    .replace(/\\/g, '/');
  if (SYNTHETIC.test(path) || path.startsWith('node:')) return path;
  // A browser frame is a site asset (`/_next/...`) or the SDK's `app://` form of it.
  if (SITE_ASSET.test(path)) return path.replace(/^\/?app:\/\//, '').replace(/^\//, '');
  // A webpack module path is already relative to the build root.
  const relative = path.replace(/^webpack:\/\/[^/]*\/\.\//, '');
  const cwd = checkoutRoot();
  if (cwd !== undefined && (relative === cwd || relative.startsWith(`${cwd}/`))) {
    if (relative === cwd) return '';
    const rest = relative.slice(cwd.length + 1);
    // Only trust cwd as the checkout root when the remainder actually starts at a tracked
    // repo root; an ancestor cwd (monorepo parent) must fall through to the segment rule so
    // the checkout directory name is not leaked.
    if (REPO_ROOTS.has(rest.split('/')[0]!)) return rest;
  }
  const segments = relative.split('/').filter(Boolean);
  // Build-output roots win over any ancestor or nested source directory: `.next/server/app/...`
  // and `node_modules/.../node_modules/...` keep their leading build-output prefix. A build-root
  // name directly under `/` or a home directory followed by a real source root is an ancestor,
  // not build output (`/home/vendor/checkout/lib/x.ts`), so it falls through to the source root.
  const buildAt = segments.findIndex((segment, index) => {
    if (!BUILD_OUTPUT_ROOTS.has(segment)) return false;
    if (index <= 1) {
      const hasSourceRootAfter = segments.slice(index + 1).some((later) => REPO_ROOTS.has(later));
      if (hasSourceRootAfter) return false;
    }
    return true;
  });
  if (buildAt !== -1) return segments.slice(buildAt).join('/');
  // For source roots, the last match wins so an ancestor named `app` or `lib` cannot outrank the
  // checkout's own root. When nothing matches, report the file name alone.
  let rootAt = -1;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (REPO_ROOTS.has(segments[index]!)) {
      rootAt = index;
      break;
    }
  }
  return rootAt === -1 ? (segments.at(-1) ?? '') : segments.slice(rootAt).join('/');
}

function pagePath(value: unknown): string | undefined {
  return typeof value === 'string' ? text(pathOnly(value)) : undefined;
}

function frameFile(value: unknown): string | undefined {
  return typeof value === 'string' ? text(fromRoot(pathOnly(value))) : undefined;
}

function sanitizedSdk(value: unknown): { name: string; version: string } | undefined {
  if (!isRecord(value)) return undefined;
  const name = typeof value.name === 'string' && SDK_NAME.test(value.name) ? value.name : undefined;
  const version =
    typeof value.version === 'string' && SDK_VERSION.test(value.version)
      ? value.version
      : undefined;
  return name && version ? { name, version } : undefined;
}

function namedVersion(value: unknown): { name: string; version?: string } | undefined {
  if (!isRecord(value)) return undefined;
  const name = text(value.name);
  if (!name) return undefined;
  const version =
    typeof value.version === 'string' ? MAJOR_VERSION.exec(value.version)?.[1] : undefined;
  return version ? { name, version } : { name };
}

function memberOf<T extends string>(value: unknown, allowed: ReadonlySet<T>): T | undefined {
  return typeof value === 'string' && allowed.has(value as T) ? (value as T) : undefined;
}

function sanitizedNextjs(value: unknown): SanitizedNextjsContext | undefined {
  if (!isRecord(value)) return undefined;
  const routerKind = memberOf(value.router_kind, ROUTER_KINDS);
  const routerPath = pagePath(value.router_path);
  const routeType = memberOf(value.route_type, ROUTE_TYPES);
  const requestPath = pagePath(value.request_path);
  if (!routerKind && !routerPath && !routeType && !requestPath) return undefined;
  const out: SanitizedNextjsContext = {};
  if (routerKind) out.router_kind = routerKind;
  if (routerPath) out.router_path = routerPath;
  if (routeType) out.route_type = routeType;
  if (requestPath) out.request_path = requestPath;
  return out;
}

function sanitizedContexts(value: unknown): NonNullable<SanitizedEvent['contexts']> | undefined {
  if (!isRecord(value)) return undefined;
  const browser = namedVersion(value.browser);
  const os = namedVersion(value.os);
  const nextjs = sanitizedNextjs(value.nextjs);
  if (!browser && !os && !nextjs) return undefined;
  const out: NonNullable<SanitizedEvent['contexts']> = {};
  if (browser) out.browser = browser;
  if (os) out.os = os;
  if (nextjs) out.nextjs = nextjs;
  return out;
}

function captureMechanism(
  value: unknown,
): NonNullable<SanitizedException['mechanism']> | undefined {
  if (!isRecord(value)) return undefined;
  const type = text(value.type);
  if (!type) return undefined;
  return typeof value.handled === 'boolean' ? { type, handled: value.handled } : { type };
}

function sanitizedFrame(frame: UnknownRecord): SanitizedFrame {
  const filename = frameFile(frame.filename);
  const fn = text(frame.function);
  const module = text(frame.module);
  const lineno = position(frame.lineno);
  const colno = position(frame.colno);
  const inApp = typeof frame.in_app === 'boolean' ? frame.in_app : undefined;
  const out: SanitizedFrame = {};
  if (filename) out.filename = filename;
  if (fn) out.function = fn;
  if (module) out.module = module;
  if (lineno !== undefined) out.lineno = lineno;
  if (colno !== undefined) out.colno = colno;
  if (inApp !== undefined) out.in_app = inApp;
  return out;
}

function sanitizedException(value: UnknownRecord): SanitizedException | undefined {
  const type = text(value.type);
  const message = text(value.value);
  const module = text(value.module);
  const mechanism = captureMechanism(value.mechanism);
  const frames = list(isRecord(value.stacktrace) ? value.stacktrace.frames : undefined)
    .filter(isRecord)
    .slice(0, MAX_FRAME_COUNT)
    .map(sanitizedFrame);
  const out: SanitizedException = {};
  if (type) out.type = type;
  if (message) out.value = message;
  if (module) out.module = module;
  if (mechanism) out.mechanism = mechanism;
  if (frames.length > 0) out.stacktrace = { frames };
  return type || message || module || mechanism || frames.length > 0 ? out : undefined;
}

function sanitizedPairs(
  bag: unknown,
  allowed: ReadonlySet<string>,
): Record<string, SanitizedPrimitive> | undefined {
  if (!isRecord(bag)) return undefined;
  const out: Record<string, SanitizedPrimitive> = {};
  for (const [key, value] of Object.entries(bag)) {
    if (Object.keys(out).length >= MAX_PAIR_COUNT) break;
    if (!allowed.has(key)) continue;
    const clean = primitive(value);
    if (clean !== undefined) out[key] = clean;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Rebuilds one SDK event from the allowlist, or returns null when nothing may be sent: a non-event,
 * or an event of another type (transaction, replay, feedback, profile — other telemetry, dropped
 * whole).
 */
export function sanitizeEvent(
  input: unknown,
  policy: ScrubPolicy = NO_CUSTOM_FIELDS,
): SanitizedEvent | null {
  if (!isRecord(input) || input.type !== undefined) return null;

  const out: SanitizedEvent = {};
  const eventId =
    typeof input.event_id === 'string' && EVENT_ID.test(input.event_id)
      ? input.event_id
      : undefined;
  if (eventId) out.event_id = eventId;
  if (typeof input.timestamp === 'number' && Number.isFinite(input.timestamp))
    out.timestamp = input.timestamp;
  if (isLevel(input.level)) out.level = input.level;
  const platform = token(input.platform);
  if (platform) out.platform = platform;
  const environment = token(input.environment);
  if (environment) out.environment = environment;
  const releaseName = release(input.release);
  if (releaseName) out.release = releaseName;
  const sdk = sanitizedSdk(input.sdk);
  if (sdk) out.sdk = sdk;
  const logger = token(input.logger);
  if (logger) out.logger = logger;
  // Server events carry the URL on `request`, browser events carry the route on `transaction`.
  const transaction =
    pagePath(input.transaction) ??
    pagePath(isRecord(input.request) ? input.request.url : undefined);
  if (transaction) out.transaction = transaction;
  const message = text(input.message);
  if (message) out.message = message;
  const logMessage = isRecord(input.logentry) ? text(input.logentry.message) : undefined;
  if (logMessage) out.logentry = { message: logMessage };
  const values = list(isRecord(input.exception) ? input.exception.values : undefined)
    .filter(isRecord)
    .slice(0, MAX_EXCEPTION_COUNT)
    .map(sanitizedException)
    .filter((value): value is SanitizedException => value !== undefined);
  if (values.length > 0) out.exception = { values };
  const contexts = sanitizedContexts(input.contexts);
  if (contexts) out.contexts = contexts;
  const tags = sanitizedPairs(input.tags, policy.allowedTagKeys);
  if (tags) out.tags = tags;
  const extra = sanitizedPairs(input.extra, policy.allowedExtraKeys);
  if (extra) out.extra = extra;

  return out.exception || out.message || out.logentry ? out : null;
}
