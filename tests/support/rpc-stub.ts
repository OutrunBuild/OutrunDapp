// Shared JSON-RPC fetch stub helpers for the browser read-channel suites.

export type MockRpcRequest = { url: string; id: unknown; method: string };

export function parseRpcRequest(input: RequestInfo | URL, init?: RequestInit): MockRpcRequest {
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const body = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string };
  return { url, id: body.id, method: body.method ?? '' };
}

export function rpcResult(id: unknown, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function rpcError(
  id: unknown,
  code: number,
  message: string,
  { data, status = 200 }: { data?: unknown; status?: number } = {},
): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, data } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
