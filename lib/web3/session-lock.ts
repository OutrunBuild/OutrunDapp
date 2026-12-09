// Cross-tab session-write coordination for Kernel type-4 and direct sends.
//
// The lock serializes prepare → broadcast per (chain, eoa). Web Locks is the real
// cross-tab mutex: a request aborted before it is granted is dropped from the queue and
// its callback never runs — exactly the bounded-wait behavior the executor needs. A
// cancelled waiter can therefore never release a successor while the holder is still
// working. The in-memory FIFO is the fallback for tests and browsers without Web Locks.
//
// The floor is the next nonce this origin has broadcast. It is read and written inside
// the lock, so a second tab cannot prepare behind a lagging pending-nonce read. A floor
// left by a transaction the node dropped is cleared once it is older than the TTL and
// the hash is no longer known — a permanent floor would deadlock every later write.
import type { Hex } from 'viem';

/** Same key the executor uses for the session lock and floor (lower-case EOA). */
export function sessionKey(chainId: number, eoa: Hex): string {
  return `${chainId}:${eoa.toLowerCase()}`;
}

export function sessionLockName(chainId: number, eoa: Hex): string {
  return `outrun:session:${sessionKey(chainId, eoa)}`;
}

export function sessionFloorKey(chainId: number, eoa: Hex): string {
  return `outrun:session-floor:${sessionKey(chainId, eoa)}`;
}

export type SessionLockPort = {
  request<T>(name: string, signal: AbortSignal, work: () => Promise<T>): Promise<T>;
};

export type SessionFloor = {
  /** Next nonce this origin may broadcast. */
  nonce: number;
  /** Hash of the transaction that set the floor, when known. */
  hash: Hex | null;
  /** Wall-clock time of the write; the floor is cleared once it is older than the TTL
   *  and the transaction is no longer known to the node. */
  at: number;
};

export type SessionFloorStore = {
  read(key: string): SessionFloor | null;
  write(key: string, floor: SessionFloor): void;
  clear(key: string): void;
};

/** A dropped/reorged transaction's floor must not outlive the RPC lag window. */
export const SESSION_FLOOR_TTL_MS = 5 * 60_000;
/** Hard cap for an unreadable floor: after this the guard fails open so a permanently
 *  unreadable hash cannot lock the account's write path forever. */
export const SESSION_FLOOR_MAX_AGE_MS = 3 * SESSION_FLOOR_TTL_MS;
/** Small NTP/manual-clock skew tolerated on a persisted wall-clock stamp; anything more
 *  future than this is a corrupt/untrusted timestamp and fails open once. */
export const SESSION_FLOOR_CLOCK_SKEW_MS = 2_000;
/** Bound for the best-effort transaction read used by the floor guard. */
export const SESSION_FLOOR_READ_TIMEOUT_MS = 2_000;

type LockManagerLike = {
  request<T>(
    name: string,
    options: { signal: AbortSignal },
    callback: () => Promise<T> | T,
  ): Promise<T>;
};

function lockManager(): LockManagerLike | null {
  if (typeof navigator === 'undefined') return null;
  const locks = (navigator as Navigator & { locks?: LockManagerLike }).locks;
  return locks ?? null;
}

type Waiter = {
  signal: AbortSignal;
  resolve: () => void;
  reject: (error: DOMException) => void;
  onAbort: () => void;
};

function abortError(): DOMException {
  return new DOMException('The lock request was aborted.', 'AbortError');
}

/**
 * Same-tab fallback with Web Locks semantics: a timed-out waiter removes itself from the
 * queue and rejects; the holder keeps the lock and hands it to the next live waiter.
 */
class FifoLockPort implements SessionLockPort {
  private held = new Set<string>();
  private queues = new Map<string, Waiter[]>();

  async request<T>(name: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    await this.acquire(name, signal);
    try {
      return await work();
    } finally {
      this.release(name);
    }
  }

  private acquire(name: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(abortError());
    if (!this.held.has(name)) {
      this.held.add(name);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        signal,
        resolve,
        reject,
        onAbort: () => {
          const queue = this.queues.get(name);
          if (queue == null) return;
          const index = queue.indexOf(waiter);
          if (index < 0) return; // granted before the abort: Web Locks ignores it too
          queue.splice(index, 1);
          if (queue.length === 0) this.queues.delete(name);
          reject(abortError());
        },
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
      const queue = this.queues.get(name) ?? [];
      queue.push(waiter);
      this.queues.set(name, queue);
    });
  }

  private release(name: string): void {
    const queue = this.queues.get(name);
    const next = queue?.shift();
    if (next == null) {
      this.held.delete(name);
      if (queue != null && queue.length === 0) this.queues.delete(name);
      return;
    }
    if (queue != null && queue.length === 0) this.queues.delete(name);
    next.signal.removeEventListener('abort', next.onAbort);
    next.resolve();
  }
}

const fallbackLock = new FifoLockPort();
let defaultLock: SessionLockPort | null = null;

/** A fresh same-tab FIFO with Web Locks cancellation semantics, for tests. */
export function createFifoLockPort(): SessionLockPort {
  return new FifoLockPort();
}

export function defaultSessionLockPort(): SessionLockPort {
  if (defaultLock != null) return defaultLock;
  const locks = lockManager();
  defaultLock =
    locks == null
      ? fallbackLock
      : {
          request: (name, signal, work) => locks.request(name, { signal }, () => work()),
        };
  return defaultLock;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

export type SessionLockResult<T> = { acquired: true; value: T } | { acquired: false };

/**
 * Acquire the session lock with a bounded wait. `AbortError` means the request never
 * reached the holder and was removed from the queue; every other rejection is a real
 * lock-manager/programming failure and is rethrown for the caller's error taxonomy.
 */
export async function withSessionLock<T>(
  port: SessionLockPort | undefined,
  name: string,
  waitMs: number,
  work: () => Promise<T>,
): Promise<SessionLockResult<T>> {
  const lock = port ?? defaultSessionLockPort();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), waitMs);
  let granted = false;
  try {
    const value = await lock.request(name, controller.signal, async () => {
      granted = true;
      return work();
    });
    return { acquired: true as const, value };
  } catch (error) {
    // Only an abort before the grant means "did not get the lock". An AbortError thrown
    // by the work itself is a real failure and must reach the caller's error taxonomy.
    if (!granted && isAbortError(error)) return { acquired: false };
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function parseFloor(raw: string | null): SessionFloor | null {
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SessionFloor>;
    if (
      typeof parsed.nonce === 'number' &&
      Number.isInteger(parsed.nonce) &&
      parsed.nonce >= 0 &&
      (parsed.hash === null ||
        (typeof parsed.hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(parsed.hash))) &&
      typeof parsed.at === 'number' &&
      Number.isFinite(parsed.at)
    ) {
      return { nonce: parsed.nonce, hash: parsed.hash as Hex | null, at: parsed.at };
    }
  } catch {
    // Corrupt floor: ignore it and let the next write establish a fresh one.
  }
  return null;
}

const memoryFloor = new Map<string, SessionFloor>();
/** Keys whose last storage write threw: this tab's memory copy is the newest value. */
const pendingFloorWrites = new Set<string>();

function readStoredFloor(key: string): SessionFloor | null {
  const storage = safeLocalStorage();
  if (storage != null && !pendingFloorWrites.has(key)) {
    try {
      return parseFloor(storage.getItem(key));
    } catch {
      // Storage unavailable: fall through to the per-tab memory.
    }
  }
  return memoryFloor.get(key) ?? null;
}

function createDefaultSessionFloorStore(): SessionFloorStore {
  return {
    read: readStoredFloor,
    write(key, floor) {
      // Never lower a floor: a wallet-chosen direct nonce may race a higher session floor.
      const current = readStoredFloor(key);
      const next = current != null && current.nonce >= floor.nonce ? current : floor;
      memoryFloor.set(key, next);
      const storage = safeLocalStorage();
      if (storage == null) return;
      try {
        storage.setItem(key, JSON.stringify(next));
        pendingFloorWrites.delete(key);
      } catch {
        // Quota/private mode: the memory copy guards this tab, and readStoredFloor must
        // actually return it (the pending-write marker is what makes the fallback live).
        pendingFloorWrites.add(key);
      }
    },
    clear(key) {
      memoryFloor.delete(key);
      pendingFloorWrites.delete(key);
      const storage = safeLocalStorage();
      if (storage == null) return;
      try {
        storage.removeItem(key);
      } catch {
        // Storage unavailable: nothing persisted to clear.
      }
    },
  };
}

export const defaultSessionFloorStore: SessionFloorStore = createDefaultSessionFloorStore();

/**
 * Read the floor and clear it when it is older than the TTL and its transaction is no
 * longer known. A hash that is still pending/mined keeps the floor: the nonce is consumed
 * even if a lagging RPC has not caught up yet.
 *
 * `null` is a definitive "the node does not have this transaction" (clear the floor);
 * `undefined` is "the read failed or timed out" (unknown): keep the fail-closed guard
 * inside the grace window, and fail open only after the hard max age so a permanently
 * unreadable hash cannot lock the account's writes forever.
 */
export async function resolveSessionFloor(
  store: SessionFloorStore,
  key: string,
  getTransaction: (hash: Hex) => Promise<{ nonce: number } | null | undefined>,
  now = Date.now(),
): Promise<SessionFloor | null> {
  const floor = store.read(key);
  if (floor == null) return null;
  const age = now - floor.at;
  if (!Number.isFinite(age)) {
    store.clear(key);
    return null;
  }
  // Wall clocks can step backwards. Tolerate the small NTP/manual skew window; a grossly
  // future stamp is corrupt or a large rollback, and keeping it would bypass both the chain
  // read and the hard fail-open cap. Fail open once instead.
  if (age < -SESSION_FLOOR_CLOCK_SKEW_MS) {
    store.clear(key);
    return null;
  }
  const effectiveAge = Math.max(0, age);
  if (effectiveAge <= SESSION_FLOOR_TTL_MS) return floor;
  if (floor.hash != null) {
    const tx = await getTransaction(floor.hash).catch(() => undefined);
    if (tx != null) return floor;
    if (tx === undefined && effectiveAge <= SESSION_FLOOR_MAX_AGE_MS) return floor;
  }
  store.clear(key);
  return null;
}

function isTransactionNotFound(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current != null && typeof current === 'object'; depth += 1) {
    if ((current as { name?: unknown }).name === 'TransactionNotFoundError') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Bounded best-effort transaction read for the floor guard. It is the single primitive that
 * owns both safety properties: a not-found (viem's `TransactionNotFoundError`, thrown when
 * the node answers null) becomes `null` = definitive absence; any other rejection or a
 * timeout becomes `undefined` = unknown. A best-effort RPC read must never hold the
 * cross-tab session lock forever (the lock's 60s bound covers waiters, not the holder).
 */
export async function readTransactionBounded(
  read: () => Promise<{ nonce: number } | null>,
  timeoutMs = SESSION_FLOOR_READ_TIMEOUT_MS,
): Promise<{ nonce: number } | null | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read().then(
        (tx) => tx,
        (error) => (isTransactionNotFound(error) ? null : undefined),
      ),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
