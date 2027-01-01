// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';

import {
  __resetTxActivityStoreForTest,
  attachTxActivityHash,
  clearTxActivity,
  discardTxActivity,
  reconcilePendingTxActivity,
  settleTxActivity,
  startTxActivity,
  usePendingTxCount,
  useTxActivity,
} from '../../components/global/tx-activity';
import {
  TX_ACTIVITY_JOURNAL_KEY,
  TX_ACTIVITY_JOURNAL_VERSION,
  type TxActivityRecord,
} from '../../lib/web3/tx-activity-journal';

const H = vi.hoisted(() => ({
  getTransactionReceipt: vi.fn(),
}));

vi.mock('../../lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => ({
    getTransactionReceipt: H.getTransactionReceipt,
  }),
}));

const ACCT_A = '0x1111111111111111111111111111111111111111';
const ACCT_B = '0x2222222222222222222222222222222222222222';
const HASH_A = `0x${'a'.repeat(64)}`;
const HASH_B = `0x${'b'.repeat(64)}`;

beforeEach(() => {
  window.localStorage.removeItem(TX_ACTIVITY_JOURNAL_KEY);
  __resetTxActivityStoreForTest();
  H.getTransactionReceipt.mockReset();
});

afterEach(() => {
  cleanup();
});

function readHook(account: string | null) {
  let latest: readonly TxActivityRecord[] = [];
  let pending = 0;
  function Probe() {
    latest = useTxActivity(account);
    pending = usePendingTxCount(account);
    return null;
  }
  render(createElement(Probe));
  return {
    records: () => latest,
    pending: () => pending,
  };
}

describe('tx-activity store', () => {
  it('tracks pending -> hash -> confirmed and isolates records per account', () => {
    const a = readHook(ACCT_A);
    const b = readHook(ACCT_B);

    let id = '';
    act(() => {
      id = startTxActivity({
        account: ACCT_A.toUpperCase(),
        chainId: 11155111,
        action: 'swap',
        summary: '100 UUSD',
      });
    });

    expect(a.pending()).toBe(1);
    expect(b.pending()).toBe(0);
    expect(a.records()[0]?.status).toBe('pending');
    expect(a.records()[0]?.txHash).toBeNull();

    act(() => {
      attachTxActivityHash(id, HASH_A);
    });
    expect(a.records()[0]?.txHash).toBe(HASH_A);
    expect(a.pending()).toBe(1);

    act(() => {
      settleTxActivity(id, { status: 'confirmed' });
    });
    expect(a.pending()).toBe(0);
    expect(a.records()[0]?.status).toBe('confirmed');
    expect(a.records()[0]?.txHash).toBe(HASH_A);
  });

  it('discards optimistic pending records cleanly on pre-broadcast rejection', () => {
    const a = readHook(ACCT_A);
    let id = '';
    act(() => {
      id = startTxActivity({
        account: ACCT_A,
        chainId: 11155111,
        action: 'mint',
        summary: '50 USDC',
      });
    });
    expect(a.records()).toHaveLength(1);

    act(() => {
      discardTxActivity(id);
    });
    expect(a.records()).toHaveLength(0);
    expect(a.pending()).toBe(0);
  });

  it('clears settled history for one account while preserving pending items and other accounts', () => {
    const a = readHook(ACCT_A);
    const b = readHook(ACCT_B);

    act(() => {
      const doneId = startTxActivity({
        account: ACCT_A,
        chainId: 11155111,
        action: 'swap',
        summary: '10 UUSD',
      });
      settleTxActivity(doneId, { status: 'confirmed', txHash: HASH_A });

      startTxActivity({
        account: ACCT_A,
        chainId: 11155111,
        action: 'bridge',
        summary: '25 UUSD',
      });

      const bDone = startTxActivity({
        account: ACCT_B,
        chainId: 84532,
        action: 'claim',
        summary: null,
      });
      settleTxActivity(bDone, { status: 'failed', errorKind: 'reverted' });
    });

    expect(a.records()).toHaveLength(2);
    expect(b.records()).toHaveLength(1);

    act(() => {
      clearTxActivity(ACCT_A);
    });

    expect(a.records()).toHaveLength(1);
    expect(a.records()[0]?.status).toBe('pending');
    expect(b.records()).toHaveLength(1);
  });

  it('reconciles reload-orphaned hashed pending records against browser RPC receipts', async () => {
    const now = Date.now();
    const orphaned: TxActivityRecord[] = [
      {
        version: TX_ACTIVITY_JOURNAL_VERSION,
        id: 'reload-success',
        account: ACCT_A,
        chainId: 11155111,
        action: 'swap',
        summary: '100 UUSD',
        status: 'pending',
        txHash: HASH_A,
        errorKind: null,
        createdAt: now - 5_000,
        updatedAt: now - 5_000,
      },
      {
        version: TX_ACTIVITY_JOURNAL_VERSION,
        id: 'reload-reverted',
        account: ACCT_A,
        chainId: 84532,
        action: 'mint',
        summary: '50 USDC',
        status: 'pending',
        txHash: HASH_B,
        errorKind: null,
        createdAt: now - 4_000,
        updatedAt: now - 4_000,
      },
    ];
    window.localStorage.setItem(
      TX_ACTIVITY_JOURNAL_KEY,
      JSON.stringify({ version: TX_ACTIVITY_JOURNAL_VERSION, records: orphaned }),
    );
    H.getTransactionReceipt.mockImplementation(async ({ hash }: { hash: string }) => {
      if (hash === HASH_A) return { status: 'success' };
      if (hash === HASH_B) return { status: 'reverted' };
      return null;
    });

    await reconcilePendingTxActivity(ACCT_A);

    const a = readHook(ACCT_A);
    const byId = new Map(a.records().map((entry) => [entry.id, entry]));
    expect(byId.get('reload-success')?.status).toBe('confirmed');
    expect(byId.get('reload-reverted')?.status).toBe('failed');
    expect(byId.get('reload-reverted')?.errorKind).toBe('reverted');
    expect(a.pending()).toBe(0);
  });

  it('keeps unsigned pending writes in-memory only and persists once a broadcast hash or terminal state lands', async () => {
    const a = readHook(ACCT_A);
    let id = '';
    act(() => {
      id = startTxActivity({
        account: ACCT_A,
        chainId: 11155111,
        action: 'swap',
        summary: '100 UUSD',
      });
    });

    // Visible immediately in this tab, but not yet persisted to localStorage (even after async
    // lock microtasks settle — prevents phantom pending rows on pre-signature tab close).
    await act(async () => {
      await Promise.resolve();
    });
    expect(a.pending()).toBe(1);
    expect(window.localStorage.getItem(TX_ACTIVITY_JOURNAL_KEY)).toBeNull();

    // Once broadcast with a real tx hash, it persists for reload recovery and sibling tabs.
    await act(async () => {
      attachTxActivityHash(id, HASH_A);
      await Promise.resolve();
    });
    expect(window.localStorage.getItem(TX_ACTIVITY_JOURNAL_KEY)).toContain(HASH_A);
  });

  it('polls reload-orphaned hashed pending records until the receipt mines', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      window.localStorage.setItem(
        TX_ACTIVITY_JOURNAL_KEY,
        JSON.stringify({
          version: TX_ACTIVITY_JOURNAL_VERSION,
          records: [
            {
              version: TX_ACTIVITY_JOURNAL_VERSION,
              id: 'mining-tx',
              account: ACCT_A,
              chainId: 11155111,
              action: 'swap',
              summary: '50 UUSD',
              status: 'pending',
              txHash: HASH_A,
              errorKind: null,
              createdAt: now - 3_000,
              updatedAt: now - 3_000,
            },
          ],
        }),
      );
      // First read: still mining (null). Second read (on poll tick): mined success.
      H.getTransactionReceipt
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ status: 'success' });

      const a = readHook(ACCT_A);
      await act(async () => {
        await Promise.resolve();
      });
      expect(a.pending()).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_500);
      });
      expect(a.pending()).toBe(0);
      expect(a.records()[0]?.status).toBe('confirmed');
    } finally {
      vi.useRealTimers();
    }
  });
});
