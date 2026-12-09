// @vitest-environment jsdom
// Session-lock invariants: the cross-tab mutex's cancellation semantics, the shared nonce
// floor's fail-closed lifecycle, and the bounded best-effort transaction read. These are the
// negative paths the executor integration tests cannot reach through the real Web Locks.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import {
  createFifoLockPort,
  defaultSessionFloorStore,
  readTransactionBounded,
  resolveSessionFloor,
  SESSION_FLOOR_CLOCK_SKEW_MS,
  SESSION_FLOOR_MAX_AGE_MS,
  SESSION_FLOOR_TTL_MS,
  withSessionLock,
  type SessionFloor,
  type SessionFloorStore,
  type SessionLockPort,
} from '../../../lib/web3/session-lock';

const NOW = 1_800_000_000_000;
const HASH = `0x${'11'.repeat(32)}` as Hex;

function floor(overrides: Partial<SessionFloor> = {}): SessionFloor {
  return { nonce: 5, hash: HASH, at: NOW - SESSION_FLOOR_TTL_MS - 1, ...overrides };
}

function memoryFloorStore(initial: SessionFloor | null): SessionFloorStore & {
  current(): SessionFloor | null;
} {
  let current = initial;
  return {
    read: () => current,
    write: (_key, value) => {
      current = value;
    },
    clear: () => {
      current = null;
    },
    current: () => current,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveSessionFloor', () => {
  it('keeps a fresh floor without reading the chain', async () => {
    const store = memoryFloorStore(floor({ at: NOW - 1 }));
    const read = vi.fn(async () => ({ nonce: 4 }));
    expect(await resolveSessionFloor(store, 'k', read, NOW)).toEqual(floor({ at: NOW - 1 }));
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps an old floor whose transaction the node still knows', async () => {
    const store = memoryFloorStore(floor());
    expect(await resolveSessionFloor(store, 'k', async () => ({ nonce: 4 }), NOW)).toEqual(floor());
    expect(store.current()).toEqual(floor());
  });

  it('clears only a definitive not-found result', async () => {
    const store = memoryFloorStore(floor());
    expect(await resolveSessionFloor(store, 'k', async () => null, NOW)).toBeNull();
    expect(store.current()).toBeNull();
  });

  it('keeps the floor when the transaction read fails (unknown is not absence)', async () => {
    const store = memoryFloorStore(floor());
    expect(
      await resolveSessionFloor(
        store,
        'k',
        async () => {
          throw new Error('rpc 429');
        },
        NOW,
      ),
    ).toEqual(floor());
    expect(store.current()).toEqual(floor());
  });

  it('keeps an unknown floor inside the grace window and fails open after the hard cap', async () => {
    const inside = memoryFloorStore(floor({ at: NOW - SESSION_FLOOR_MAX_AGE_MS + 1 }));
    expect(await resolveSessionFloor(inside, 'k', async () => undefined, NOW)).toEqual(
      floor({ at: NOW - SESSION_FLOOR_MAX_AGE_MS + 1 }),
    );
    const expired = memoryFloorStore(floor({ at: NOW - SESSION_FLOOR_MAX_AGE_MS - 1 }));
    expect(await resolveSessionFloor(expired, 'k', async () => undefined, NOW)).toBeNull();
    expect(expired.current()).toBeNull();
  });

  it('clears a floor when the node reports TransactionNotFoundError', async () => {
    const store = memoryFloorStore(floor());
    const read = () =>
      readTransactionBounded(async () => {
        throw Object.assign(new Error('not found'), { name: 'TransactionNotFoundError' });
      }, 50);
    expect(await resolveSessionFloor(store, 'k', read, NOW)).toBeNull();
    expect(store.current()).toBeNull();
  });

  it('tolerates a small clock skew and clears a gross future timestamp', async () => {
    const skew = memoryFloorStore(floor({ at: NOW + 1 }));
    expect(await resolveSessionFloor(skew, 'k', async () => ({ nonce: 4 }), NOW)).toEqual(
      floor({ at: NOW + 1 }),
    );
    expect(skew.current()).not.toBeNull();

    const future = memoryFloorStore(floor({ at: NOW + SESSION_FLOOR_CLOCK_SKEW_MS + 1 }));
    const read = vi.fn(async () => ({ nonce: 4 }));
    expect(await resolveSessionFloor(future, 'k', read, NOW)).toBeNull();
    expect(future.current()).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('clears an old floor with no hash', async () => {
    const store = memoryFloorStore(floor({ hash: null }));
    expect(await resolveSessionFloor(store, 'k', async () => null, NOW)).toBeNull();
    expect(store.current()).toBeNull();
  });
});

describe('readTransactionBounded', () => {
  it('returns a known transaction', async () => {
    expect(await readTransactionBounded(async () => ({ nonce: 3 }), 50)).toEqual({ nonce: 3 });
  });

  it('maps TransactionNotFoundError to a definitive absence', async () => {
    const notFound = Object.assign(new Error('not found'), { name: 'TransactionNotFoundError' });
    expect(
      await readTransactionBounded(async () => {
        throw notFound;
      }, 50),
    ).toBeNull();
  });

  it('walks the cause chain for TransactionNotFoundError', async () => {
    const notFound = Object.assign(new Error('not found'), { name: 'TransactionNotFoundError' });
    const wrapped = Object.assign(new Error('wrapped'), { cause: notFound });
    expect(
      await readTransactionBounded(async () => {
        throw wrapped;
      }, 50),
    ).toBeNull();
  });

  it('turns other rejections into unknown', async () => {
    expect(
      await readTransactionBounded(async () => {
        throw new Error('network');
      }, 50),
    ).toBeUndefined();
  });

  it('turns a never-settling read into unknown instead of holding the lock', async () => {
    expect(await readTransactionBounded(() => new Promise(() => {}), 10)).toBeUndefined();
  });
});

describe('FifoLockPort', () => {
  it('serializes waiters in order', async () => {
    const port = createFifoLockPort();
    const order: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const startedPromise = new Promise<void>((done) => {
      started = done;
    });
    const first = port.request('k', new AbortController().signal, async () => {
      order.push('first');
      started();
      await new Promise<void>((done) => {
        release = done;
      });
      order.push('first-end');
    });
    await startedPromise;
    const second = port.request('k', new AbortController().signal, async () => {
      order.push('second');
    });
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['first', 'first-end', 'second']);
  });

  it('removes an aborted waiter without releasing a successor', async () => {
    const port = createFifoLockPort();
    const order: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const startedPromise = new Promise<void>((done) => {
      started = done;
    });
    const first = port.request('k', new AbortController().signal, async () => {
      order.push('first');
      started();
      await new Promise<void>((done) => {
        release = done;
      });
      order.push('first-end');
    });
    await startedPromise;
    const abort = new AbortController();
    const second = port.request('k', abort.signal, async () => {
      order.push('second');
    });
    const third = port.request('k', new AbortController().signal, async () => {
      order.push('third');
    });
    abort.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    release();
    await Promise.all([first, third]);
    expect(order).toEqual(['first', 'first-end', 'third']);
  });
});

describe('withSessionLock', () => {
  it('returns acquired:false only for an abort before the grant', async () => {
    const port: SessionLockPort = {
      request: <T>(_name: string, signal: AbortSignal, _work: () => Promise<T>) =>
        new Promise<T>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
        }),
    };
    await expect(withSessionLock(port, 'k', 10, async () => 'value')).resolves.toEqual({
      acquired: false,
    });
  });

  it('rethrows an AbortError thrown by the work after the lock was granted', async () => {
    const port = createFifoLockPort();
    await expect(
      withSessionLock(port, 'k', 1_000, async () => {
        throw new DOMException('cancelled by the provider', 'AbortError');
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('defaultSessionFloorStore fallback', () => {
  it('reads the memory floor when storage is readable but its write failed', () => {
    const key = 'outrun:session-floor:test:memory-fallback';
    const value = { nonce: 9, hash: HASH, at: NOW };
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    defaultSessionFloorStore.write(key, value);
    expect(defaultSessionFloorStore.read(key)).toEqual(value);
    defaultSessionFloorStore.clear(key);
    expect(defaultSessionFloorStore.read(key)).toBeNull();
  });

  it('never lowers an existing floor', () => {
    const key = 'outrun:session-floor:test:monotonic';
    defaultSessionFloorStore.write(key, { nonce: 10, hash: HASH, at: NOW });
    defaultSessionFloorStore.write(key, { nonce: 9, hash: HASH, at: NOW + 1 });
    expect(defaultSessionFloorStore.read(key)?.nonce).toBe(10);
    defaultSessionFloorStore.clear(key);
  });

  it('ignores a floor with a malformed hash', () => {
    const key = 'outrun:session-floor:test:bad-hash';
    localStorage.setItem(key, JSON.stringify({ nonce: 5, hash: '0x123', at: NOW }));
    expect(defaultSessionFloorStore.read(key)).toBeNull();
    defaultSessionFloorStore.clear(key);
  });

  it('ignores a floor with a non-finite timestamp', () => {
    const key = 'outrun:session-floor:test:bad-time';
    localStorage.setItem(key, `{"nonce":5,"hash":"${HASH}","at":1e999}`);
    expect(defaultSessionFloorStore.read(key)).toBeNull();
    defaultSessionFloorStore.clear(key);
  });
});
