// lib/web3 public-client tests: the read-side client only exists for chains that
// resolve with provisioned RPC; undeployed (mainnet) and env-missing cases return null, and the
// client is a per-chain singleton. No network access happens at creation time.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const RPC_VARS = [
  'ALCHEMY_KEY_ARB_SEPOLIA',
  'INFURA_KEY_ARB_SEPOLIA',
  'ALCHEMY_KEY_BASE_SEPOLIA',
  'INFURA_KEY_BASE_SEPOLIA',
  'ALCHEMY_KEY_ETHEREUM_SEPOLIA',
  'INFURA_KEY_ETHEREUM_SEPOLIA',
] as const;

const PRIMARY_HOST = 'arb-sepolia.g.alchemy.com';
const FALLBACK_HOST = 'arbitrum-sepolia.infura.io';

// the config cache lives at module level: each test re-imports a fresh module under its own env
beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type MockRpcRequest = { url: string; id: unknown; method: string };

function parseRpcRequest(input: RequestInfo | URL, init?: RequestInit): MockRpcRequest {
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const body = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string };
  return { url, id: body.id, method: body.method ?? '' };
}

function rpcResult(id: unknown, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function rpcError(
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

function stubPrimary(
  reply: (request: MockRpcRequest, init?: RequestInit) => Response | Promise<Response>,
) {
  const hosts: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = parseRpcRequest(input, init);
    const host = new URL(request.url).hostname;
    hosts.push(host);
    return host === PRIMARY_HOST ? reply(request, init) : rpcResult(request.id, '0xfallback');
  });
  return hosts;
}

async function loadArbClient() {
  for (const v of RPC_VARS) vi.stubEnv(v, 'test-key');
  const { getPublicClient } = await import('../../../lib/web3/public-client');
  const client = getPublicClient(421614);
  if (!client) throw new Error('expected arbitrum sepolia client to be provisioned');
  return client;
}

describe('public client factory', () => {
  it('returns null for every chain when RPC env is unprovisioned', async () => {
    for (const v of RPC_VARS) vi.stubEnv(v, '');
    const { getPublicClient } = await import('../../../lib/web3/public-client');
    expect(getPublicClient(421614)).toBeNull();
    expect(getPublicClient(84532)).toBeNull();
    expect(getPublicClient(11155111)).toBeNull();
  });

  it('creates a cached client per provisioned testnet chain', async () => {
    for (const v of RPC_VARS) vi.stubEnv(v, 'test-key');
    const { getPublicClient } = await import('../../../lib/web3/public-client');
    const arb = getPublicClient(421614);
    expect(arb).not.toBeNull();
    expect(arb!.chain!.id).toBe(421614);
    expect(getPublicClient(421614)).toBe(arb); // per-chain singleton
    expect(getPublicClient(11155111)!.chain!.id).toBe(11155111);
  });

  it('returns null for structurally undeployed mainnet chains regardless of env', async () => {
    for (const v of RPC_VARS) vi.stubEnv(v, 'test-key');
    const { getPublicClient } = await import('../../../lib/web3/public-client');
    expect(getPublicClient(1)).toBeNull();
    expect(getPublicClient(8453)).toBeNull();
    expect(getPublicClient(56)).toBeNull();
    expect(getPublicClient(1337)).toBeNull();
  });
});

describe('public client RPC failover', () => {
  it('makes no network requests while idle', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await loadArbClient();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the primary endpoint first', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { id } = parseRpcRequest(input, init);
      return rpcResult(id, '0x2a');
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = await loadArbClient();
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0x2a');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [firstInput, firstInit] = fetchMock.mock.calls[0]!;
    expect(parseRpcRequest(firstInput, firstInit).url).toContain(PRIMARY_HOST);
  });

  it('cools a failed primary down, fails over, then retries primary after cooldown', async () => {
    vi.useFakeTimers();
    let primaryHealthy = false;
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { url, id } = parseRpcRequest(input, init);
      urls.push(url);
      if (url.includes(PRIMARY_HOST) && !primaryHealthy) throw new TypeError('fetch failed');
      return rpcResult(id, url.includes(PRIMARY_HOST) ? '0xprimary' : '0xfallback');
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = await loadArbClient();

    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xfallback');
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain(PRIMARY_HOST);
    expect(urls[1]).toContain(FALLBACK_HOST);

    // Even after recovery, the cooldown window skips the primary instead of paying another
    // endpoint timeout on every request.
    primaryHealthy = true;
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xfallback');
    expect(urls).toHaveLength(3);
    expect(urls[2]).toContain(FALLBACK_HOST);

    // The first real request after the cooldown retries the primary and clears the gate.
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xprimary');
    expect(urls).toHaveLength(4);
    expect(urls[3]).toContain(PRIMARY_HOST);

    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xprimary');
    expect(urls).toHaveLength(5);
    expect(urls[4]).toContain(PRIMARY_HOST);
  });

  it('lets only one real request probe a cooled-down primary after the cooldown expires', async () => {
    vi.useFakeTimers();
    let primaryCalls = 0;
    let releaseProbe!: () => void;
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { url, id } = parseRpcRequest(input, init);
      if (url.includes(PRIMARY_HOST)) {
        primaryCalls += 1;
        if (primaryCalls === 1) throw new TypeError('fetch failed');
        if (primaryCalls === 2) {
          await probeGate;
          return rpcResult(id, '0xprimary');
        }
        return rpcResult(id, '0xprimary');
      }
      return rpcResult(id, '0xfallback');
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = await loadArbClient();
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xfallback');
    expect(primaryCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(15_000);
    const probe = client.request({ method: 'eth_blockNumber' });
    for (let i = 0; i < 10 && primaryCalls < 2; i++) await Promise.resolve();
    expect(primaryCalls).toBe(2);

    // The probe is still waiting on the primary: another request must stay on the fallback.
    const follower = client.request({ method: 'eth_blockNumber' });
    await expect(follower).resolves.toBe('0xfallback');
    expect(primaryCalls).toBe(2);

    releaseProbe();
    await expect(probe).resolves.toBe('0xprimary');
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xprimary');
    expect(primaryCalls).toBe(3);
  });

  it('clears the cooldown when the probe gets an application error instead of a transport failure', async () => {
    vi.useFakeTimers();
    let primaryCalls = 0;
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { url, id } = parseRpcRequest(input, init);
      urls.push(url);
      if (url.includes(PRIMARY_HOST)) {
        primaryCalls += 1;
        if (primaryCalls === 1) throw new TypeError('fetch failed');
        return rpcError(id, 3, 'execution reverted: nope');
      }
      return rpcResult(id, '0xfallback');
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = await loadArbClient();
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xfallback');
    await vi.advanceTimersByTimeAsync(15_000);

    const call = () =>
      client.request({
        method: 'eth_call',
        params: [{ to: '0x0000000000000000000000000000000000000001', data: '0x' }, 'latest'],
      });
    await expect(call()).rejects.toThrow(/execution reverted/);
    expect(urls.at(-1)).toContain(PRIMARY_HOST);
    await expect(call()).rejects.toThrow(/execution reverted/);
    expect(urls.at(-1)).toContain(PRIMARY_HOST);
    expect(primaryCalls).toBe(3);
  });

  it.each([429, -32007, -32005, -32603])(
    'cools the primary down on HTTP 200 with RPC code %i, including a failed probe',
    async (code) => {
      vi.useFakeTimers();
      const hosts = stubPrimary(({ id }) => rpcError(id, code, 'provider busy'));
      const client = await loadArbClient();
      const read = () => client.request({ method: 'eth_blockNumber' });

      await expect(read()).resolves.toBe('0xfallback');
      await expect(read()).resolves.toBe('0xfallback');
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(read()).resolves.toBe('0xfallback');
      await expect(read()).resolves.toBe('0xfallback');
      expect(hosts).toEqual([
        PRIMARY_HOST,
        FALLBACK_HOST,
        FALLBACK_HOST,
        PRIMARY_HOST,
        FALLBACK_HOST,
        FALLBACK_HOST,
      ]);
    },
  );

  it.each([
    { code: -32005, message: 'provider error: execution reverted: nope' },
    { code: -32603, message: 'internal error: execution reverted: nope' },
    {
      code: -32603,
      message: 'internal error',
      data: { originalError: { code: 3, message: 'nope' } },
    },
    { code: -32603, message: 'internal error', data: { message: 'execution reverted: nope' } },
    { code: 429, message: 'internal error', data: 'execution reverted: nope' },
  ])(
    'does not fail over or cool down on an embedded revert: %j',
    async ({ code, message, data }) => {
      const hosts = stubPrimary(({ id, method }) =>
        method === 'eth_call' ? rpcError(id, code, message, { data }) : rpcResult(id, '0x2a'),
      );
      const client = await loadArbClient();
      await expect(
        client.request({
          method: 'eth_call',
          params: [{ to: '0x0000000000000000000000000000000000000001', data: '0x' }, 'latest'],
        }),
      ).rejects.toMatchObject({ code });
      await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0x2a');
      expect(hosts).toEqual([PRIMARY_HOST, PRIMARY_HOST]);
    },
  );

  it.each([
    { status: 400 },
    { status: 413 },
    { status: 400, code: -32603 },
    { status: 413, code: -32005 },
  ])(
    'keeps the primary for unrelated reads after a request-specific HTTP error: %j',
    async ({ status, code }) => {
      const hosts = stubPrimary(({ id, method }) => {
        if (method === 'eth_blockNumber') return rpcResult(id, '0x2a');
        return code
          ? rpcError(id, code, 'bad request', { status })
          : new Response('bad request', { status });
      });
      const client = await loadArbClient();
      await expect(client.request({ method: 'eth_getLogs', params: [{}] })).resolves.toBe(
        '0xfallback',
      );
      await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0x2a');
      expect(hosts).toEqual([PRIMARY_HOST, FALLBACK_HOST, PRIMARY_HOST]);
    },
  );

  it.each([401, 403, 404, 408, 429, 503])(
    'cools down on HTTP %i even with an unrelated RPC code',
    async (status) => {
      const hosts = stubPrimary(({ id }) => rpcError(id, -32602, 'not available', { status }));
      const client = await loadArbClient();
      await client.request({ method: 'eth_blockNumber' });
      await client.request({ method: 'eth_chainId' });
      expect(hosts).toEqual([PRIMARY_HOST, FALLBACK_HOST, FALLBACK_HOST]);
    },
  );

  it('ignores a late failure from before a successful recovery probe', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const hosts = stubPrimary(async ({ id }) => {
      const call = ++calls;
      if (call === 1) await gate;
      return call <= 2 ? rpcError(id, -32005, 'provider busy') : rpcResult(id, '0x2a');
    });
    const client = await loadArbClient();
    const read = () => client.request({ method: 'eth_blockNumber' });
    const delayed = read();
    await expect(read()).resolves.toBe('0xfallback');
    vi.setSystemTime(Date.now() + 15_001);
    await expect(read()).resolves.toBe('0x2a');
    release();
    await expect(delayed).resolves.toBe('0xfallback');
    await expect(read()).resolves.toBe('0x2a');
    expect(hosts).toEqual([
      PRIMARY_HOST,
      PRIMARY_HOST,
      FALLBACK_HOST,
      PRIMARY_HOST,
      FALLBACK_HOST,
      PRIMARY_HOST,
    ]);
  });

  it('does not undo a new cooldown when an earlier primary request completes late', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hosts = stubPrimary(async ({ id, method }) => {
      if (method === 'eth_chainId') return rpcError(id, -32005, 'provider busy');
      await gate;
      return rpcResult(id, '0x2a');
    });
    const client = await loadArbClient();
    const pending = client.request({ method: 'eth_blockNumber' });
    await expect(client.request({ method: 'eth_chainId' })).resolves.toBe('0xfallback');
    release();
    await expect(pending).resolves.toBe('0x2a');
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xfallback');
    expect(hosts).toEqual([PRIMARY_HOST, PRIMARY_HOST, FALLBACK_HOST, FALLBACK_HOST]);
  });

  it('forwards cancellation all the way to HTTP without changing primary health', async () => {
    let abortRequest!: () => void;
    const started = new Promise<void>((resolve) => {
      abortRequest = resolve;
    });
    const hosts = stubPrimary(async ({ id, method }, init) => {
      if (method === 'eth_chainId') return rpcResult(id, '0x2a');
      const signal = init?.signal;
      if (!signal) throw new Error('missing signal');
      abortRequest();
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(rpcResult(id, '0x2a')), 300);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(signal.reason);
        });
      });
    });
    const controller = new AbortController();
    const client = await loadArbClient();
    const pending = client.request({ method: 'eth_blockNumber' }, { signal: controller.signal });
    await started;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(client.request({ method: 'eth_chainId' })).resolves.toBe('0x2a');
    expect(hosts).toEqual([PRIMARY_HOST, PRIMARY_HOST]);
  });

  it('cools the primary down on an HTTP 429 JSON-RPC error', async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { url, id } = parseRpcRequest(input, init);
      urls.push(url);
      if (url.includes(PRIMARY_HOST)) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            error: { code: -32005, message: 'limit exceeded' },
          }),
          { status: 429, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return rpcResult(id, '0xfallback');
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = await loadArbClient();
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xfallback');
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xfallback');

    expect(urls).toHaveLength(3);
    expect(urls[0]).toContain(PRIMARY_HOST);
    expect(urls[1]).toContain(FALLBACK_HOST);
    expect(urls[2]).toContain(FALLBACK_HOST);
  });

  it('tries primary and fallback once when both endpoints fail, with no hidden retry loop', async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { url } = parseRpcRequest(input, init);
      urls.push(url);
      throw new TypeError('fetch failed');
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = await loadArbClient();
    const settled = client.request({ method: 'eth_blockNumber' }).then(
      () => 'resolved',
      () => 'rejected',
    );
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(settled).resolves.toBe('rejected');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(urls[0]).toContain(PRIMARY_HOST);
    expect(urls[1]).toContain(FALLBACK_HOST);
  });

  it('does not fail over on an application revert', async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { url, id } = parseRpcRequest(input, init);
      urls.push(url);
      return rpcError(id, 3, 'execution reverted: nope');
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = await loadArbClient();
    await expect(
      client.request({
        method: 'eth_call',
        params: [{ to: '0x0000000000000000000000000000000000000001', data: '0x' }, 'latest'],
      }),
    ).rejects.toThrow(/execution reverted/);

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain(PRIMARY_HOST);

    // A revert proves the endpoint is reachable: it must not cool the primary down.
    await expect(
      client.request({
        method: 'eth_call',
        params: [{ to: '0x0000000000000000000000000000000000000001', data: '0x' }, 'latest'],
      }),
    ).rejects.toThrow(/execution reverted/);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain(PRIMARY_HOST);
  });
});
