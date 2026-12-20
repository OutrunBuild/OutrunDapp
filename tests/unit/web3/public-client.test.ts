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

function rpcError(id: unknown, code: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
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

  it('fails over on a network error and recovers to the healthy primary', async () => {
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

    primaryHealthy = true;
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xprimary');
    expect(urls).toHaveLength(3);
    expect(urls[2]).toContain(PRIMARY_HOST);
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
  });
});
