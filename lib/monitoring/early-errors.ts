// First-party queue for uncaught errors/rejections that arrive before the monitoring SDK is
// initialized. The SDK's own global handlers are not installed until its deferred init completes;
// without this queue those early events would be lost. Bounded and listener-safe: recording must
// never affect page execution.

export type QueuedEarlyError =
  | {
      readonly kind: 'error';
      readonly error: unknown;
      readonly message: string;
      readonly filename: string | undefined;
      readonly lineno: number | undefined;
      readonly colno: number | undefined;
    }
  | {
      readonly kind: 'rejection';
      readonly reason: unknown;
    };

export type EarlyErrorQueue = {
  readonly size: number;
  /** Stop listening and hand over everything queued so far; later calls return an empty list. */
  take(): QueuedEarlyError[];
  /** Stop listening and discard anything still queued. */
  dispose(): void;
};

export type EarlyErrorTarget = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

const MAX_EARLY_ERRORS = 20;

export function installEarlyErrorQueue(target: EarlyErrorTarget = window): EarlyErrorQueue {
  const items: QueuedEarlyError[] = [];
  let active = true;

  const record = (item: QueuedEarlyError): void => {
    if (!active) return;
    items.push(item);
    if (items.length > MAX_EARLY_ERRORS) items.shift();
  };

  const onError = (event: Event): void => {
    if (!active) return;
    try {
      const errorEvent = event as ErrorEvent;
      const error = errorEvent.error;
      const message = typeof errorEvent.message === 'string' ? errorEvent.message : '';
      if ((error === undefined || error === null) && message.length === 0) return;
      record({
        kind: 'error',
        error,
        message,
        filename: typeof errorEvent.filename === 'string' ? errorEvent.filename : undefined,
        lineno: typeof errorEvent.lineno === 'number' ? errorEvent.lineno : undefined,
        colno: typeof errorEvent.colno === 'number' ? errorEvent.colno : undefined,
      });
    } catch {
      // Monitoring must never interfere with the page.
    }
  };

  const onRejection = (event: Event): void => {
    if (!active) return;
    try {
      record({ kind: 'rejection', reason: (event as PromiseRejectionEvent).reason });
    } catch {
      // Monitoring must never interfere with the page.
    }
  };

  const stop = (): void => {
    if (!active) return;
    active = false;
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };

  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);

  return {
    get size() {
      return items.length;
    },
    take() {
      stop();
      const taken = items.slice();
      items.length = 0;
      return taken;
    },
    dispose() {
      stop();
      items.length = 0;
    },
  };
}
