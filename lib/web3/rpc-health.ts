// Shared request-driven RPC endpoint health gate (used by the server read client and the
// browser read channel). Application reverts stay on the endpoint that answered; transport /
// throttling failures quarantine it for a cooldown so sequential calls go straight to the
// fallback; after the cooldown exactly one real request probes the quarantined endpoint.
// No background health probes are ever created.
import {
  BaseError,
  ExecutionRevertedError,
  HttpRequestError,
  InternalRpcError,
  LimitExceededRpcError,
  RpcRequestError,
  shouldThrow as viemShouldThrow,
  TimeoutError,
  type Transport,
} from 'viem';

export const ENDPOINT_COOLDOWN_MS = 15_000;

/** viem wraps the HTTP or JSON-RPC response in a method-specific error. The underlying
 *  request error carries the response status and any nested provider error. */
function requestError(error: unknown) {
  return error instanceof BaseError
    ? error.walk((cause) => cause instanceof HttpRequestError || cause instanceof RpcRequestError)
    : null;
}

function isRevert(value: unknown): boolean {
  if (typeof value === 'string') return ExecutionRevertedError.nodeMessage.test(value);
  if (typeof value !== 'object' || value == null) return false;
  const { code, message } = value as { code?: unknown; message?: unknown };
  return code === ExecutionRevertedError.code || (typeof message === 'string' && isRevert(message));
}

/** Application reverts must not switch endpoints, even when wrapped in an internal error. */
export function shouldThrow(error: Error): boolean {
  if (error.name === 'AbortError' || viemShouldThrow(error) || isRevert(error)) return true;
  const raw = requestError(error);
  if (!(raw instanceof RpcRequestError)) return false;
  const data = raw.data;
  return (
    isRevert(data) ||
    (typeof data === 'object' &&
      data != null &&
      'originalError' in data &&
      isRevert(data.originalError))
  );
}

function isEndpointFailure(error: unknown): boolean {
  if (error instanceof TimeoutError) return true;
  const raw = requestError(error);
  if (!(raw instanceof HttpRequestError || raw instanceof RpcRequestError)) return false;
  // Request-specific 4xx responses (e.g. oversized log filters) do not quarantine the node.
  // Auth/not-found statuses indict the endpoint itself (dead key, wrong URL): quarantine,
  // or every request pays the primary attempt forever.
  if (raw.status != null)
    return (
      raw.status === 401 ||
      raw.status === 403 ||
      raw.status === 404 ||
      raw.status === 408 ||
      raw.status === 429 ||
      raw.status >= 500
    );
  if (raw instanceof HttpRequestError) return true;
  // Some providers report throttling or internal errors in a successful HTTP response.
  return [429, -32007, LimitExceededRpcError.code, InternalRpcError.code].includes(raw.code);
}

/** Only one real request probes after cooldown. The gate object's identity prevents late
 *  completions from a previous round from reopening or extending a newer cooldown. */
export function healthGatedTransport(
  base: Transport,
  cooldownMs: number = ENDPOINT_COOLDOWN_MS,
): Transport {
  // Healthy rounds also need distinct identities: a slow failure may outlive recovery.
  const healthy = () => ({ until: 0, probing: false });
  let health = healthy();
  return ((config: Parameters<Transport>[0]) => {
    const transport = base(config);
    return {
      ...transport,
      async request(...args: Parameters<typeof transport.request>) {
        const gate = health;
        const probe = gate.until !== 0;
        if (probe) {
          if (gate.probing || Date.now() < gate.until) throw new Error('RPC endpoint cooling down');
          gate.probing = true;
        }
        try {
          const result = await transport.request(...args);
          if (probe && health === gate) health = healthy();
          return result;
        } catch (error) {
          if (health === gate && !args[1]?.signal?.aborted) {
            if (!(error instanceof Error && shouldThrow(error)) && isEndpointFailure(error)) {
              health = { until: Date.now() + cooldownMs, probing: false };
            } else if (probe && requestError(error) != null) {
              health = healthy();
            }
          }
          throw error;
        } finally {
          if (probe) gate.probing = false;
        }
      },
    };
  }) as Transport;
}
