// Shared completion-paced polling for verse quote/ratio hooks. One cycle runs at a time: the
// next refresh is scheduled only after the previous read settles (a slow network never stacks
// overlapping requests). Hidden tabs and offline browsers pause polling; becoming visible or
// online resumes with an immediate cycle. Each hook supplies its own load function and owns its
// error state, so this helper only owns timing, visibility/online listeners and cleanup.

export function canPollLive(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  return true;
}

export function startLivePolling(options: {
  intervalMs: number;
  /** Wait before the first cycle; 0 starts immediately. */
  initialDelayMs?: number;
  task: () => Promise<void> | void;
}): () => void {
  const { intervalMs, initialDelayMs = 0, task } = options;
  let stopped = false;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = (): void => {
    if (timer != null) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const schedule = (): void => {
    if (stopped || timer != null || !canPollLive()) return;
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, intervalMs);
  };

  const run = async (): Promise<void> => {
    if (stopped || inFlight || !canPollLive()) return;
    inFlight = true;
    try {
      await task();
    } catch {
      // The hook's load owns its error UI state; a failed background cycle must not escape as
      // an unhandled rejection or stop future polls.
    } finally {
      inFlight = false;
      schedule();
    }
  };

  const onResume = (): void => {
    if (stopped || inFlight || !canPollLive()) return;
    clearTimer();
    void run();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onResume);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onResume);
  }
  if (initialDelayMs > 0) {
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, initialDelayMs);
  } else {
    void run();
  }

  return () => {
    stopped = true;
    clearTimer();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onResume);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onResume);
    }
  };
}
