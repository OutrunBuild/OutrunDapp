// @vitest-environment jsdom
// Layer 2 · write prewarm: while the user types, the write they are about to submit is built
// in the background (chain probes, cached reads, and the spec assembly). A click on the same
// draft then reuses it — the confirm window opens with its review rows already final. The
// product is only trusted for the same draft, inside a short window, and while the wallet is
// still on the chain the build was made against.
import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Eip1193ProviderLike } from '../../lib/web3/active-provider';
import {
  invalidateWritePrewarms,
  readWritePrewarm,
  useWritePrewarm,
  WRITE_PREWARM_DEBOUNCE_MS,
  WRITE_PREWARM_TTL_MS,
} from '../../components/global/write-prewarm';

const CHAIN = 11155111;
const OTHER = 421614;

const chainRpc = vi.hoisted(() => ({ liveChain: 11155111 }));
const provider = {
  request: async ({ method }: { method: string }) => {
    if (method === 'eth_chainId') return `0x${chainRpc.liveChain.toString(16)}`;
    throw new Error(`unexpected ${method}`);
  },
} as unknown as Eip1193ProviderLike;

type Api = { resolve: () => Promise<{ draft: string } | null> };

const ACCOUNT_A = '0x1111111111111111111111111111111111111111';
const ACCOUNT_B = '0x2222222222222222222222222222222222222222';

function Harness({
  enabled,
  draftKey,
  build,
  api,
  account = ACCOUNT_A,
  maxAgeMs,
  providerOverride,
}: {
  enabled: boolean;
  draftKey: string;
  build: () => Promise<{ draft: string }>;
  api: { current: Api | null };
  account?: string;
  maxAgeMs?: number;
  providerOverride?: Eip1193ProviderLike;
}): null {
  const prewarm = useWritePrewarm({
    enabled,
    draftKey,
    account,
    ...(maxAgeMs != null ? { maxAgeMs } : {}),
    chainId: CHAIN,
    provider: providerOverride ?? provider,
    build,
  });
  api.current = prewarm;
  return null;
}

const settle = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

let api: { current: Api | null } = { current: null };

beforeEach(() => {
  vi.useFakeTimers();
  invalidateWritePrewarms();
  chainRpc.liveChain = CHAIN;
  api = { current: null };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useWritePrewarm', () => {
  it('builds once the draft has been still for the debounce window', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS - 1);
    expect(build).not.toHaveBeenCalled();
    await settle(1);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the surface is not armed (no wallet, invalid draft)', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    render(createElement(Harness, { enabled: false, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS * 3);
    expect(build).not.toHaveBeenCalled();
  });

  it('a newer draft replaces the pending build', async () => {
    const build = vi.fn(async () => ({ draft: 'later' }));
    const view = render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS - 100);
    view.rerender(createElement(Harness, { enabled: true, draftKey: 'draft-b', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS * 2);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('reuses the product when the click lands on the same draft', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);

    let resolved: { draft: string } | null = null;
    await act(async () => {
      resolved = await api.current!.resolve();
    });
    expect(resolved).toEqual({ draft: 'a' });
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('builds at click time when nothing was prewarmed', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    render(createElement(Harness, { enabled: false, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);

    let resolved: { draft: string } | null = null;
    await act(async () => {
      resolved = await api.current!.resolve();
    });
    expect(resolved).toEqual({ draft: 'a' });
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('rebuilds at click time once the product is older than the window', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    const view = render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);
    // Unmount stops the automatic expiry timer; the module-level product survives the close,
    // so only the click-time TTL guard can trigger the rebuild below.
    view.unmount();
    await settle(WRITE_PREWARM_TTL_MS + 1);
    api = { current: null };
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));

    let resolved: { draft: string } | null = null;
    await act(async () => {
      resolved = await api.current!.resolve();
    });
    expect(resolved).toEqual({ draft: 'a' });
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('does not build while the wallet is on another chain', async () => {
    chainRpc.liveChain = OTHER;
    const build = vi.fn(async () => ({ draft: 'a' }));
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS * 2);
    expect(build).not.toHaveBeenCalled();
  });

  it('drops a build made stale by a mid-flight chain switch', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const build = vi.fn(async () => {
      await gate;
      return { draft: 'a' };
    });
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);

    chainRpc.liveChain = OTHER;
    release();
    await act(async () => {
      await gate;
      await Promise.resolve();
    });

    // The click rebuilds instead of trusting a spec read on the chain the wallet left.
    build.mockImplementation(async () => ({ draft: 'fresh' }));
    chainRpc.liveChain = CHAIN;
    let resolved: { draft: string } | null = null;
    await act(async () => {
      resolved = await api.current!.resolve();
    });
    expect(resolved).toEqual({ draft: 'fresh' });
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('a send invalidates every product', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    invalidateWritePrewarms();

    await act(async () => {
      await api.current!.resolve();
    });
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('rebuilds by itself once the product expires (a long pause keeps the draft warm)', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);
    await settle(WRITE_PREWARM_TTL_MS + 1);
    // The expiry timer re-arms the draft instead of leaving it cold until a state change.
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('rebuilds as soon as the host re-enables after the TTL elapsed while disabled', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    const view = render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);

    // Disarm while the draft is invalid / a write is in flight; the TTL passes and a send
    // invalidates the cached product.
    view.rerender(createElement(Harness, { enabled: false, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_TTL_MS + 1);
    invalidateWritePrewarms();

    // Returning to the same draft does not stay cold: the expired attempt rebuilds at once.
    view.rerender(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(10);
    expect(build).toHaveBeenCalledTimes(2);

    let resolved: { draft: string } | null = null;
    await act(async () => {
      resolved = await api.current!.resolve();
    });
    expect(resolved).toEqual({ draft: 'a' });
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('re-arms the expiry timer when re-enabled after disable + invalidation within the TTL', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    const view = render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);

    // Cancel a staged write: disarm, invalidate, re-arm before the TTL.
    view.rerender(createElement(Harness, { enabled: false, draftKey: 'draft-a', build, api }));
    invalidateWritePrewarms();
    view.rerender(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(10);
    // The product is gone, so the click path would build; the background self-heal waits
    // for the remaining TTL instead of rebuilding immediately.
    expect(build).toHaveBeenCalledTimes(1);

    await settle(WRITE_PREWARM_TTL_MS);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('retries a failed build after the backoff without waiting for a state change', async () => {
    const build = vi
      .fn()
      .mockRejectedValueOnce(new Error('node down'))
      .mockResolvedValue({ draft: 'a' });
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);
    await settle(2_000 + WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(2);
  });
  it('a product for another draft (another verse) is never served inside the window', async () => {
    const build = vi.fn(async () => ({ draft: 'b' }));
    const view = render(
      createElement(Harness, { enabled: true, draftKey: 'verse-1:draft', build, api }),
    );
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);

    // Same account, same chain, same amount — a different verse component in the key.
    view.rerender(createElement(Harness, { enabled: true, draftKey: 'verse-2:draft', build, api }));
    let resolved: { draft: string } | null = null;
    await act(async () => {
      resolved = await api.current!.resolve();
    });
    expect(build).toHaveBeenCalledTimes(2);
    expect(resolved).toEqual({ draft: 'b' });
  });
  it('a product built for one account is never served to another', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    const view = render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);

    // Another wallet signs in while the draft is unchanged (same key, same chain).
    view.rerender(
      createElement(Harness, {
        enabled: true,
        draftKey: 'draft-a',
        build,
        api,
        account: ACCOUNT_B,
      }),
    );
    let resolved: { draft: string } | null = null;
    await act(async () => {
      resolved = await api.current!.resolve();
    });
    // The click rebuilds for the account that is actually signing.
    expect(build).toHaveBeenCalledTimes(2);
    expect(resolved).toEqual({ draft: 'a' });
  });

  it('a host freshness limit rebuilds on its own timer even without a click', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    render(
      createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api, maxAgeMs: 500 }),
    );
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);
    // Built at t=400ms; maxAgeMs=500 schedules the automatic rebuild at t=900ms.
    await settle(501);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('a click past the host freshness limit rebuilds even though the product is younger than the TTL', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    const view = render(
      createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api, maxAgeMs: 500 }),
    );
    await settle(WRITE_PREWARM_DEBOUNCE_MS); // t=400ms: build #1
    expect(build).toHaveBeenCalledTimes(1);
    // Unmount stops the automatic expiry timer; the module-level product survives the close.
    view.unmount();
    await settle(600); // t=1000ms: product age 600ms > maxAgeMs, far below the 10s TTL
    api = { current: null };
    render(
      createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api, maxAgeMs: 500 }),
    );
    // Click before the remounted hook's debounce: the click-time guard must rebuild.
    let resolved: { draft: string } | null = null;
    await act(async () => {
      resolved = await api.current!.resolve();
    });
    expect(build).toHaveBeenCalledTimes(2);
    expect(resolved).toEqual({ draft: 'a' });
  });

  it('readWritePrewarm rejects a product past maxAgeMs while the default TTL still accepts it', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    const view = render(
      createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api, maxAgeMs: 500 }),
    );
    await settle(WRITE_PREWARM_DEBOUNCE_MS); // product at t=400ms
    view.unmount();
    await settle(101); // t=501ms: age 101ms <= 500ms
    expect(readWritePrewarm(CHAIN, ACCOUNT_A, 'draft-a', 500)).toEqual({ draft: 'a' });
    await settle(400); // t=901ms: age 501ms > 500ms, still << 10s TTL
    expect(readWritePrewarm(CHAIN, ACCOUNT_A, 'draft-a')).toEqual({ draft: 'a' });
    expect(readWritePrewarm(CHAIN, ACCOUNT_A, 'draft-a', 500)).toBeNull();
  });

  it('a superseded draft switch during the chain probe never starts the new draft build early', async () => {
    let firstProbe = true;
    let release!: (value: string) => void;
    const gate = new Promise<string>((resolve) => {
      release = resolve;
    });
    const gatedProvider = {
      request: async ({ method }: { method: string }) => {
        if (method !== 'eth_chainId') throw new Error(`unexpected ${method}`);
        if (firstProbe) {
          firstProbe = false;
          return gate;
        }
        return `0x${CHAIN.toString(16)}`;
      },
    } as unknown as Eip1193ProviderLike;
    const buildA = vi.fn(async () => ({ draft: 'a' }));
    const buildB = vi.fn(async () => ({ draft: 'b' }));
    const view = render(
      createElement(Harness, {
        enabled: true,
        draftKey: 'draft-a',
        build: buildA,
        api,
        providerOverride: gatedProvider,
      }),
    );
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(buildA).not.toHaveBeenCalled();

    view.rerender(
      createElement(Harness, {
        enabled: true,
        draftKey: 'draft-b',
        build: buildB,
        api,
        providerOverride: gatedProvider,
      }),
    );
    await act(async () => {
      release(`0x${CHAIN.toString(16)}`);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(buildB).not.toHaveBeenCalled();
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(buildB).toHaveBeenCalledTimes(1);
  });

  it('unmounting during the chain probe starts no build', async () => {
    let release!: (value: string) => void;
    const gate = new Promise<string>((resolve) => {
      release = resolve;
    });
    const gatedProvider = {
      request: async () => gate,
    } as unknown as Eip1193ProviderLike;
    const build = vi.fn(async () => ({ draft: 'a' }));
    const view = render(
      createElement(Harness, {
        enabled: true,
        draftKey: 'draft-a',
        build,
        api,
        providerOverride: gatedProvider,
      }),
    );
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    view.unmount();
    await act(async () => {
      release(`0x${CHAIN.toString(16)}`);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(build).not.toHaveBeenCalled();
  });

  it('a stale build rejection does not schedule a retry bump', async () => {
    let rejectBuild!: (error: Error) => void;
    const buildGate = new Promise<{ draft: string }>((_, reject) => {
      rejectBuild = reject;
    });
    const build = vi.fn(() => buildGate);
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);
    // Invalidation supersedes the run without unmounting (disposed stays false, alive flips false).
    invalidateWritePrewarms();
    await act(async () => {
      rejectBuild(new Error('node down'));
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(2_000 + WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);
  });
  it('a failed build is not cached: the click tries again', async () => {
    const build = vi
      .fn<() => Promise<{ draft: string }>>()
      .mockRejectedValueOnce(new Error('node down'))
      .mockResolvedValue({ draft: 'a' });
    render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);

    let resolved: { draft: string } | null = null;
    await act(async () => {
      resolved = await api.current!.resolve();
    });
    expect(resolved).toEqual({ draft: 'a' });
  });

  it('defers background builds while the tab is hidden and starts on visibility resume', async () => {
    let visibility: DocumentVisibilityState = 'hidden';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    try {
      const build = vi.fn(async () => ({ draft: 'a' }));
      render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
      await settle(WRITE_PREWARM_DEBOUNCE_MS * 4);
      expect(build).not.toHaveBeenCalled();

      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      await settle(WRITE_PREWARM_DEBOUNCE_MS);
      expect(build).toHaveBeenCalledTimes(1);
    } finally {
      delete (document as { visibilityState?: unknown }).visibilityState;
    }
  });

  it('defers while offline and retries when the browser comes back online', async () => {
    let online = false;
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
    try {
      const build = vi.fn(async () => ({ draft: 'a' }));
      render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
      await settle(WRITE_PREWARM_DEBOUNCE_MS * 4);
      expect(build).not.toHaveBeenCalled();

      online = true;
      window.dispatchEvent(new Event('online'));
      await settle(WRITE_PREWARM_DEBOUNCE_MS);
      expect(build).toHaveBeenCalledTimes(1);
    } finally {
      delete (navigator as { onLine?: unknown }).onLine;
    }
  });

  it('unmounting clears every pending bump timer (no background rebuilds after teardown)', async () => {
    const build = vi.fn(async () => ({ draft: 'a' }));
    const view = render(createElement(Harness, { enabled: true, draftKey: 'draft-a', build, api }));
    await settle(WRITE_PREWARM_DEBOUNCE_MS);
    expect(build).toHaveBeenCalledTimes(1);

    view.unmount();
    await settle(WRITE_PREWARM_TTL_MS * 3);
    expect(build).toHaveBeenCalledTimes(1);
  });
});
