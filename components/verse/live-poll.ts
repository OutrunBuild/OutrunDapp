// Shared completion-paced polling for verse quote/ratio and registration hooks. One cycle runs at
// a time: the next refresh is scheduled only after the previous read settles (a slow network never
// stacks overlapping requests). Hidden tabs and offline browsers pause polling; becoming visible
// or online resumes with an immediate cycle. Each caller supplies its own load function (returning
// `false` stops polling permanently) and owns its error state, so this helper only owns timing,
// visibility/online listeners and cleanup.

import { canPollLive } from './verse-safe-a-poll-availability'

export type PollInterval = number | ((elapsedMs: number) => number)

export function startLivePolling(options: {
  intervalMs: PollInterval;
  /** Wait before the first cycle; 0 starts immediately. */
  initialDelayMs?: number;
  /** Return `false` to stop polling permanently (e.g. once a terminal state is reached). */
  task: () => Promise<boolean | void> | boolean | void;
}): () => void {
  const { intervalMs, initialDelayMs = 0, task } = options;
  const startedAt = Date.now();
  let stopped = false;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = (): void => {
    if (timer != null) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearTimer();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onAvailabilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onAvailabilityChange);
      window.removeEventListener('offline', onAvailabilityChange);
    }
  };

  const nextDelayMs = (): number =>
    typeof intervalMs === 'function'
      ? intervalMs(Math.max(0, Date.now() - startedAt))
      : intervalMs;

  const schedule = (): void => {
    if (stopped || timer != null || !canPollLive()) return;
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, nextDelayMs());
  };

  const run = async (): Promise<void> => {
    if (stopped || inFlight || !canPollLive()) return;
    inFlight = true;
    try {
      const keepPolling = await task();
      if (keepPolling === false) {
        stop();
      }
    } catch {
      // The caller's load owns its error UI state; a failed background cycle must not escape as
      // an unhandled rejection or stop future polls.
    } finally {
      inFlight = false;
      schedule();
    }
  };

  const onAvailabilityChange = (): void => {
    if (stopped) return;
    if (!canPollLive()) {
      clearTimer();
      return;
    }
    if (inFlight) return;
    clearTimer();
    void run();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onAvailabilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onAvailabilityChange);
    window.addEventListener('offline', onAvailabilityChange);
  }
  if (initialDelayMs > 0) {
    if (canPollLive()) {
      timer = setTimeout(() => {
        timer = undefined;
        void run();
      }, initialDelayMs);
    }
  } else {
    void run();
  }

  return stop;
}
