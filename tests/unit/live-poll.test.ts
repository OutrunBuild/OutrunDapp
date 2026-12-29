// @vitest-environment jsdom
// Completion-paced live polling helper: serialized cycles, hidden/offline pause, immediate
// resume, and clean teardown (no detached timers or listeners).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startLivePolling } from '../../components/verse/live-poll';

let visibility: DocumentVisibilityState = 'visible';
let online = true;

function setVisibility(next: DocumentVisibilityState): void {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
}

function setOnline(next: boolean): void {
  online = next;
  window.dispatchEvent(new Event('online'));
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  online = true;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
});

afterEach(() => {
  vi.useRealTimers();
  delete (document as { visibilityState?: unknown }).visibilityState;
  delete (navigator as { onLine?: unknown }).onLine;
});

describe('startLivePolling', () => {
  it('never overlaps a slow cycle and schedules the next one after completion', async () => {
    let resolve!: () => void;
    const task = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    const stop = startLivePolling({ intervalMs: 10_000, task });
    expect(task).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(task).toHaveBeenCalledTimes(1);

    resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(task).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(task).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(task).toHaveBeenCalledTimes(2);
    stop();
  });

  it('pauses while hidden or offline and resumes immediately when available', async () => {
    const task = vi.fn(async () => undefined);
    const stop = startLivePolling({ intervalMs: 10_000, task });
    await vi.advanceTimersByTimeAsync(0);
    expect(task).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(task).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(task).toHaveBeenCalledTimes(2);

    setOnline(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(task).toHaveBeenCalledTimes(2);

    setOnline(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(task).toHaveBeenCalledTimes(3);
    stop();
  });

  it('stops cleanly: no timer or listener fires after cleanup', async () => {
    const task = vi.fn(async () => undefined);
    const stop = startLivePolling({ intervalMs: 10_000, initialDelayMs: 400, task });
    stop();
    await vi.advanceTimersByTimeAsync(30_000);
    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(task).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
