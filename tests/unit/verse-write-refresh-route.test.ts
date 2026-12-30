// /api/verse-write-refresh route: validation before any cache touch, and single-flight
// coalescing per verse (the endpoint is unauthenticated, so duplicate POSTs must not
// amplify into repeated gate polls / invalidations / recomputes).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.hoisted(() => ({ impl: vi.fn() }));

vi.mock('@/lib/data/write-refresh', () => ({
  refreshVerseAfterWrite: (input: unknown) => refresh.impl(input),
}));

import { POST } from '../../app/api/verse-write-refresh/route';

function post(body: unknown) {
  return POST(
    new Request('http://localhost/api/verse-write-refresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  refresh.impl.mockReset().mockResolvedValue(undefined);
});

describe('POST /api/verse-write-refresh', () => {
  it('rejects unregistered chains and malformed hashes before running', async () => {
    expect((await post({ chainId: 999999, verseId: '7' })).status).toBe(400);
    expect((await post({ chainId: 11155111, verseId: '7', txHash: '0x1234' })).status).toBe(400);
    expect((await post({ chainId: 11155111, verseId: '-1' })).status).toBe(400);
    expect((await post({ chainId: 11155111, verseId: '7', stageOnly: 'genesis' })).status).toBe(
      400,
    );
    expect(refresh.impl).not.toHaveBeenCalled();
  });

  it('coalesces concurrent and immediate-repeat triggers for the same verse into one run', async () => {
    const gate = Promise.withResolvers<void>();
    refresh.impl.mockImplementationOnce(() => gate.promise);
    const first = post({ chainId: 11155111, verseId: '4242' });
    const second = post({ chainId: 11155111, verseId: '4242' });
    gate.resolve();
    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(refresh.impl).toHaveBeenCalledTimes(1);
    expect(refresh.impl).toHaveBeenCalledWith({ chainId: 11155111, verseId: '4242' });

    // Within the cooldown window a repeat delivery still coalesces.
    const third = await post({ chainId: 11155111, verseId: '4242' });
    expect(third.status).toBe(200);
    expect(refresh.impl).toHaveBeenCalledTimes(1);
  });

  it('runs once per distinct verse', async () => {
    await post({ chainId: 11155111, verseId: '5151' });
    await post({ chainId: 421614, verseId: '5151' });
    expect(refresh.impl).toHaveBeenCalledTimes(2);
  });

  it('keeps the run cache at most MAX_RUNS when a distinct verse arrives while every cached run is in flight', async () => {
    const MAX_RUNS = 512;
    const gates: Array<() => void> = [];
    refresh.impl.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          gates.push(resolve);
        }),
    );

    const initial = Array.from({ length: MAX_RUNS + 1 }, (_, i) =>
      post({ chainId: 11155111, verseId: String(i + 1) }),
    );
    await vi.waitFor(() => expect(refresh.impl).toHaveBeenCalledTimes(MAX_RUNS + 1));

    for (const resolve of gates) resolve();
    for (const res of await Promise.all(initial)) expect(res.status).toBe(200);
    expect(refresh.impl).toHaveBeenCalledTimes(MAX_RUNS + 1);

    // The overflow key (the 513th, skipped while all 512 slots were in flight) was never
    // cached: its repeat runs fresh, evicts the oldest settled entry, and is cached from then
    // on.
    refresh.impl.mockImplementation(() => Promise.resolve());
    const overflow = await post({ chainId: 11155111, verseId: String(MAX_RUNS + 1) });
    expect(await overflow.json()).toEqual({ ok: true });
    expect(refresh.impl).toHaveBeenCalledTimes(MAX_RUNS + 2);
    const overflowRepeat = await post({ chainId: 11155111, verseId: String(MAX_RUNS + 1) });
    expect(await overflowRepeat.json()).toEqual({ ok: true, coalesced: true });
    expect(refresh.impl).toHaveBeenCalledTimes(MAX_RUNS + 2);

    // The oldest settled key (verse 1) was evicted to make room, so its follow-up runs fresh
    // too; the cache stayed capped throughout.
    const evicted = await post({ chainId: 11155111, verseId: '1' });
    expect(await evicted.json()).toEqual({ ok: true });
    expect(refresh.impl).toHaveBeenCalledTimes(MAX_RUNS + 3);
  });
});
