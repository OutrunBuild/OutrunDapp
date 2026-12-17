// Write-after-write visibility (spec §7, the recompute paragraph): a confirmed write asks the
// worker's loopback recompute endpoint to materialise the verse row and its market cap now,
// instead of waiting up to the structure lane's cadence. The wire contract is pinned by the
// backend: POST /recompute, `x-recompute-token`, body `{ chainId, verseId }` with verseId as a
// DECIMAL STRING (JSON numbers above 2^53 are already rounded by JSON.parse). Any failure is a
// `false` result with a log line — never an exception into the write path.
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { recomputeVerse } from '../../../lib/data/recompute';
import {
  orchestrateVerseRefresh,
  type WriteRefreshDeps,
} from '../../../lib/data/write-refresh-core';

const ENDPOINT = 'http://127.0.0.1:4176/recompute';
const LARGE_VERSE_ID = '9007199254740993'; // 2^53 + 1 — unrepresentable as a JSON number

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const jsonResponse = (status: number) =>
  new Response(JSON.stringify({ ok: status === 200 }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('recomputeVerse', () => {
  it('posts the pinned body with a decimal-string verseId and returns true on 200', async () => {
    vi.stubEnv('RECOMPUTE_TOKEN', 'shared-secret');
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200));
    vi.stubGlobal('fetch', fetchMock);

    await expect(recomputeVerse({ chainId: 421614, verseId: LARGE_VERSE_ID })).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'content-type': 'application/json',
      'x-recompute-token': 'shared-secret',
    });
    const body = JSON.parse(String(init.body)) as { chainId: unknown; verseId: unknown };
    expect(body).toEqual({ chainId: 421614, verseId: LARGE_VERSE_ID });
    expect(typeof body.verseId).toBe('string');
  });

  it('matches the shared backend recompute contract fixture', async () => {
    const contract = JSON.parse(
      readFileSync(
        new URL('../../../contracts/outrun-backend/recompute.json', import.meta.url),
        'utf8',
      ),
    ) as {
      url: string;
      method: string;
      header: string;
      body: { example: { chainId: number; verseId: string } };
    };
    vi.stubEnv('RECOMPUTE_TOKEN', 'shared-secret');
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200));
    vi.stubGlobal('fetch', fetchMock);

    await expect(recomputeVerse(contract.body.example)).resolves.toBe(true);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(contract.url);
    expect(init.method).toBe(contract.method);
    expect(init.headers).toMatchObject({ [contract.header]: 'shared-secret' });
    expect(JSON.parse(String(init.body))).toEqual(contract.body.example);
  });

  it.each([201, 400, 401, 502, 504])('treats status %i as failure', async (status) => {
    vi.stubEnv('RECOMPUTE_TOKEN', 'shared-secret');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(status)));
    await expect(recomputeVerse({ chainId: 421614, verseId: '21' })).resolves.toBe(false);
  });

  it('never throws on a network error', async () => {
    vi.stubEnv('RECOMPUTE_TOKEN', 'shared-secret');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(recomputeVerse({ chainId: 421614, verseId: '21' })).resolves.toBe(false);
  });

  it('is a no-op without a configured token (never calls the endpoint)', async () => {
    vi.stubEnv('RECOMPUTE_TOKEN', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(recomputeVerse({ chainId: 421614, verseId: '21' })).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a non-decimal verseId without a round trip', async () => {
    vi.stubEnv('RECOMPUTE_TOKEN', 'shared-secret');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(recomputeVerse({ chainId: 421614, verseId: '0x15' })).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('write-refresh with the recompute endpoint down', () => {
  const depsOf = (state: {
    primed: string | null;
    invalidatedVerse: bigint | null;
    recompute: (chainId: number, verseId: string) => Promise<boolean>;
  }): WriteRefreshDeps => ({
    getWriteBlock: async () => null,
    getReceiptBlock: async () => null,
    getIndexedBlock: async () => null,
    getStageHead: async () => null,
    invalidateVerse: (verseId) => {
      state.invalidatedVerse = verseId;
    },
    invalidateLists: () => {},
    invalidateVerseConfig: () => {},
    primeVerse: async (verseId) => {
      state.primed = verseId;
    },
    recompute: state.recompute,
    invalidateRanked: () => {},
    // An ordinary (non stage-only) write never defers anything.
    deferAfterResponse: () => {},
    sleep: async () => {},
  });

  it('completes invalidation and priming when the endpoint refuses connections', async () => {
    vi.stubEnv('RECOMPUTE_TOKEN', 'shared-secret');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('ECONNREFUSED')));
    const state = {
      primed: null as string | null,
      invalidatedVerse: null as bigint | null,
      recompute: (chainId: number, verseId: string) => recomputeVerse({ chainId, verseId }),
    };

    await expect(
      orchestrateVerseRefresh(depsOf(state), { chainId: 421614, verseId: '21' }),
    ).resolves.toBeUndefined();
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBe('21');
  });

  it('gives up within 3 s when the endpoint hangs and the write flow still completes', async () => {
    vi.stubEnv('RECOMPUTE_TOKEN', 'shared-secret');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError')),
            );
          }),
      ),
    );
    let recomputed: boolean | null = null;
    const state = {
      primed: null as string | null,
      invalidatedVerse: null as bigint | null,
      recompute: async (chainId: number, verseId: string) => {
        recomputed = await recomputeVerse({ chainId, verseId });
        return recomputed;
      },
    };

    // Monotonic clock: a host clock adjustment must not fabricate a negative elapsed.
    const started = performance.now();
    await expect(
      orchestrateVerseRefresh(depsOf(state), { chainId: 421614, verseId: '21' }),
    ).resolves.toBeUndefined();
    const elapsed = performance.now() - started;

    expect(recomputed).toBe(false);
    expect(elapsed).toBeLessThanOrEqual(3_000);
    // The bound was actually exercised (not an instant refusal).
    expect(elapsed).toBeGreaterThanOrEqual(2_000);
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBe('21');
  });

  it('a throwing recompute dependency cannot break the refresh', async () => {
    const state = {
      primed: null as string | null,
      invalidatedVerse: null as bigint | null,
      recompute: async () => {
        throw new Error('unexpected recompute crash');
      },
    };

    await expect(
      orchestrateVerseRefresh(depsOf(state), { chainId: 421614, verseId: '21' }),
    ).resolves.toBeUndefined();
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBe('21');
  });
});
