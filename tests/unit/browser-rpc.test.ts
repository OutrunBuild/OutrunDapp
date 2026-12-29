import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPublicClient } from 'viem';
import { arbitrumSepolia } from 'viem/chains';

import { TESTNET_CHAIN_IDS } from '../../lib/web3/chains';
import {
  browserReadChainIds,
  browserRpcOrigins,
  browserRpcUrls,
  buildBrowserRpcTransport,
  getBrowserReadClient,
} from '../../lib/web3/browser-rpc';

// The browser read-channel table carries exactly the deployed
// testnet chains — a mainnet row may only land with the deployment certification round.
describe('browser RPC endpoint table', () => {
  it('carries exactly the deployed testnet chains', () => {
    expect([...browserReadChainIds()].sort((a, b) => a - b)).toEqual(
      [...TESTNET_CHAIN_IDS].sort((a, b) => a - b),
    );
  });

  it("names one chain's endpoints in failover order and nothing outside the table", () => {
    const origins = browserRpcOrigins();
    for (const chainId of TESTNET_CHAIN_IDS) {
      const urls = browserRpcUrls(chainId);
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((url) => origins.includes(new URL(url).origin))).toBe(true);
    }
    expect(browserRpcUrls(1)).toEqual([]);
    expect(browserRpcUrls(999)).toEqual([]);
  });

  it('returns null outside the table (fail-closed; undeployed mainnet)', () => {
    expect(getBrowserReadClient(1)).toBeNull();
    expect(getBrowserReadClient(8453)).toBeNull();
    expect(getBrowserReadClient(999)).toBeNull();
  });

  it('caches one client per chain', () => {
    // non-null precondition: toBe on two nulls would pass vacuously and hide a
    // deployment-resolution regression (the only guard for it in this file)
    expect(getBrowserReadClient(11155111)).not.toBeNull();
    expect(getBrowserReadClient(11155111)).toBe(getBrowserReadClient(11155111));
  });
});

function parseRpcRequest(input: RequestInfo | URL, init?: RequestInit) {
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

function rpcError(id: unknown, code: number, message: string, status = 200): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('browser RPC transport resilience', () => {
  it('cools a failed primary down, fails over, and probes it again after the cooldown', async () => {
    vi.useFakeTimers();
    let primaryHealthy = false;
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, id } = parseRpcRequest(input, init);
        urls.push(url);
        if (url.includes('primary.test') && !primaryHealthy) throw new TypeError('fetch failed');
        return rpcResult(id, url.includes('primary.test') ? '0xprimary' : '0xfallback');
      }),
    );
    const client = createPublicClient({
      chain: arbitrumSepolia,
      transport: buildBrowserRpcTransport(['https://primary.test', 'https://fallback.test'], {
        timeoutMs: 1_000,
        cooldownMs: 15_000,
      }),
    });

    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xfallback');
    expect(urls).toHaveLength(2);

    // Primary is healthy again, but the cooldown still skips it.
    primaryHealthy = true;
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xfallback');
    expect(urls).toHaveLength(3);
    expect(urls[2]).toContain('fallback.test');

    await vi.advanceTimersByTimeAsync(15_000);
    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0xprimary');
    expect(urls).toHaveLength(4);
    expect(urls[3]).toContain('primary.test');
  });

  it('tries each endpoint once on a dual outage (no hidden retry loop)', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url } = parseRpcRequest(input, init);
        calls.push(url);
        throw new TypeError('fetch failed');
      }),
    );
    const client = createPublicClient({
      chain: arbitrumSepolia,
      transport: buildBrowserRpcTransport(['https://primary.test', 'https://fallback.test'], {
        timeoutMs: 1_000,
        cooldownMs: 15_000,
      }),
    });
    await expect(client.request({ method: 'eth_blockNumber' })).rejects.toThrow();
    expect(calls).toHaveLength(2);
  });

  it('does not fail over or cool down on an application revert', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, id, method } = parseRpcRequest(input, init);
        urls.push(new URL(url).origin);
        if (method === 'eth_call') return rpcError(id, 3, 'execution reverted: nope');
        return rpcResult(id, '0x2a');
      }),
    );
    const client = createPublicClient({
      chain: arbitrumSepolia,
      transport: buildBrowserRpcTransport(['https://primary.test', 'https://fallback.test'], {
        timeoutMs: 1_000,
        cooldownMs: 15_000,
      }),
    });
    await expect(
      client.request({
        method: 'eth_call',
        params: [{ to: '0x0000000000000000000000000000000000000001', data: '0x' }, 'latest'],
      }),
    ).rejects.toThrow(/execution reverted/);
    expect(urls).toEqual(['https://primary.test']);

    await expect(client.request({ method: 'eth_blockNumber' })).resolves.toBe('0x2a');
    expect(urls).toEqual(['https://primary.test', 'https://primary.test']);
  });
});
