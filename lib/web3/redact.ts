// Provider URLs embed the API key in the path (`https://host/v2/<key>`, Infura `/v3/<key>`) and
// viem copies the full URL into every transport error field (message, details, shortMessage,
// metaMessages, url). Those errors flow into DataResult details that are logged and, in dev
// surfaces, rendered — the key must never leave the process. Redact the whole URL rather than
// just the key: the host alone is not useful for diagnosis either, and a single replacement
// covers every provider URL shape without maintaining a key-length table.
import type { Transport } from 'viem';

const URL_TOKEN = /https?:\/\/[^\s"'<>]+/gi;
const SECRET_PATH = /\/(?:v2|v3)\/[^\s/?#]+/i;
const SECRET_QUERY = /[?&](?:api[-_]?key|apikey|key|token|secret)=/i;

export function redactRpcSecrets(text: string): string {
  return text.replace(URL_TOKEN, (url) =>
    SECRET_PATH.test(url) || SECRET_QUERY.test(url) ? '<redacted>' : url,
  );
}

type ErrorFields = {
  message?: unknown;
  shortMessage?: unknown;
  details?: unknown;
  metaMessages?: unknown;
  url?: unknown;
  cause?: unknown;
};

/** Mutate a transport error's text fields in place (viem's BaseError keeps them writable), then
 *  walk the cause chain — the outer error copies the cause's message, but callers that inspect
 *  `cause` must not find the key there either. Non-Error values pass through untouched.
 *  Assignments are guarded: a third-party error with a read-only field must surface as itself,
 *  never as a redaction-time TypeError. */
export function redactProviderError<T>(error: T): T {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    redactErrorText(current);
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

function redactErrorText(error: Error): void {
  const fields = error as unknown as ErrorFields;
  for (const key of ['message', 'shortMessage', 'details', 'url'] as const) {
    const value = fields[key];
    if (typeof value !== 'string') continue;
    try {
      fields[key] = redactRpcSecrets(value);
    } catch {
      // read-only field: leave it untouched rather than masking the original failure
    }
  }
  if (Array.isArray(fields.metaMessages)) {
    try {
      fields.metaMessages = fields.metaMessages.map((entry) =>
        typeof entry === 'string' ? redactRpcSecrets(entry) : entry,
      );
    } catch {
      // read-only field: same rule as above
    }
  }
}

/** Transport wrapper: every request error leaving the public client is redacted before any
 *  caller folds it into a DataResult and logs it. */
export function redactingTransport<T extends Transport>(base: T): T {
  return ((config: Parameters<T>[0]) => {
    const transport = base(config);
    return {
      ...transport,
      async request(...args: Parameters<typeof transport.request>) {
        try {
          return await transport.request(...args);
        } catch (error) {
          throw redactProviderError(error);
        }
      },
    };
  }) as T;
}
