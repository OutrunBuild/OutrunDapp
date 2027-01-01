import { describe, expect, it } from 'vitest';

import {
  classifyTxAction,
  commitTxActivityJournal,
  isTxHash,
  mergeTxActivityJournals,
  parseTxActivityJournal,
  pruneTxActivityJournal,
  sanitizeTxSummary,
  STALE_HASHED_PENDING_MS,
  STALE_UNSIGNED_PENDING_MS,
  TX_ACTIVITY_CAP_PER_ACCOUNT,
  TX_ACTIVITY_JOURNAL_VERSION,
  type TxActivityRecord,
} from '../../../lib/web3/tx-activity-journal';

const HASH_A = `0x${'a'.repeat(64)}`;
const HASH_B = `0x${'b'.repeat(64)}`;
const ACCT_A = '0x1111111111111111111111111111111111111111';
const ACCT_B = '0x2222222222222222222222222222222222222222';
const NOW = 1_750_000_000_000;

function makeRecord(overrides: Partial<TxActivityRecord> = {}): TxActivityRecord {
  return {
    version: TX_ACTIVITY_JOURNAL_VERSION,
    id: 'tx-1',
    account: ACCT_A,
    chainId: 11155111,
    action: 'swap',
    summary: '100 UUSD',
    status: 'confirmed',
    txHash: HASH_A,
    errorKind: null,
    createdAt: NOW - 10_000,
    updatedAt: NOW - 5_000,
    ...overrides,
  };
}

describe('tx-activity-journal', () => {
  it('validates 32-byte transaction hashes and rejects EIP-5792 bundle ids', () => {
    expect(isTxHash(HASH_A)).toBe(true);
    expect(isTxHash('0x1234')).toBe(false);
    expect(isTxHash('bundle-abc-123')).toBe(false);
    expect(isTxHash(null)).toBe(false);
  });

  it('classifies WriteSpec actions across review function names and quoteId patterns', () => {
    const withFn = (functionName: string) => ({
      review: {
        chainId: 11155111,
        account: ACCT_A,
        targetContract: ACCT_B,
        functionName,
        inputs: '',
        minOutput: '—',
        fee: '',
        gasPayer: '',
        authorizationChange: '',
        estimatedGas: '',
        nativeBalance: '',
      },
      quoteId: 'q',
    });

    expect(classifyTxAction(withFn('swap'))).toBe('swap');
    expect(classifyTxAction(withFn('swapExactInToReserve'))).toBe('swap');
    expect(classifyTxAction(withFn('send'))).toBe('bridge');
    expect(classifyTxAction(withFn('mint'))).toBe('mint');
    expect(classifyTxAction(withFn('redeem'))).toBe('redeem');
    expect(classifyTxAction(withFn('addLiquidity'))).toBe('add-liquidity');
    expect(classifyTxAction(withFn('removeLiquidity'))).toBe('remove-liquidity');
    expect(classifyTxAction(withFn('mintPOLToken'))).toBe('mint-pol');
    expect(classifyTxAction(withFn('split'))).toBe('split-pol');
    expect(classifyTxAction(withFn('merge'))).toBe('merge-pol');
    expect(classifyTxAction(withFn('redeemMemecoinLiquidity(unwrap)'))).toBe('redeem-pol');
    expect(classifyTxAction(withFn('swapPOLForExactYT'))).toBe('flash-swap');
    expect(classifyTxAction(withFn('genesisByPSM'))).toBe('genesis');
    expect(classifyTxAction(withFn('leveragedGenesisAndPreorder'))).toBe('genesis');
    expect(classifyTxAction(withFn('preorderByPSM'))).toBe('preorder');
    expect(classifyTxAction(withFn('registerAtCenter'))).toBe('launch');
    expect(classifyTxAction(withFn('redeemAndDistributeFees'))).toBe('settle-fees');
    expect(classifyTxAction(withFn('finalizeCurrentCycle'))).toBe('finalize-cycle');
    expect(classifyTxAction(withFn('claimRebate'))).toBe('referral-claim');
    expect(classifyTxAction(withFn('batchClaim'))).toBe('faucet-claim');
    expect(classifyTxAction(withFn('claimUnlockedPreorderMemecoin'))).toBe('claim');

    expect(classifyTxAction({ quoteId: 'refund-claim:11155111:42:1' })).toBe('refund');
    expect(classifyTxAction({ quoteId: 'lz-retry:0xabc' })).toBe('retry-transfer');
    expect(classifyTxAction({ quoteId: 'vault-cross:42:100' })).toBe('stake');
    expect(classifyTxAction({ quoteId: 'vault:42:withdraw:50' })).toBe('withdraw');
    expect(classifyTxAction({ quoteId: 'claim:yt:11155111:42:1' })).toBe('claim');
    expect(classifyTxAction({ quoteId: 'unknown', crossChain: true })).toBe('bridge');
    expect(classifyTxAction({ quoteId: 'unknown' })).toBe('transaction');
  });

  it('sanitizes review inputs by hiding internal verse refs, placeholders, and raw addresses', () => {
    expect(sanitizeTxSummary('100 UUSD')).toBe('100 UUSD');
    expect(sanitizeTxSummary('Pepe (PEPE)')).toBe('Pepe (PEPE)');
    expect(sanitizeTxSummary('verse 21')).toBeNull();
    expect(sanitizeTxSummary('Verse 409')).toBeNull();
    expect(sanitizeTxSummary('—')).toBeNull();
    expect(sanitizeTxSummary(ACCT_A)).toBeNull();
    expect(sanitizeTxSummary('   ')).toBeNull();
    expect(sanitizeTxSummary('a'.repeat(80))).toBe(`${'a'.repeat(61)}…`);
  });

  it('parses valid journals and drops malformed or foreign-version entries', () => {
    expect(parseTxActivityJournal(null)).toEqual([]);
    expect(parseTxActivityJournal('not-json')).toEqual([]);
    expect(parseTxActivityJournal(JSON.stringify({ version: 99, records: [] }))).toEqual([]);

    const good = makeRecord();
    const badHash = { ...good, id: 'bad-hash', txHash: 'not-a-hash' };
    const badAction = { ...good, id: 'bad-action', action: 'evilAction' };
    const parsed = parseTxActivityJournal(
      JSON.stringify({
        version: TX_ACTIVITY_JOURNAL_VERSION,
        records: [good, badHash, badAction],
      }),
    );
    expect(parsed).toEqual([good]);
  });

  it('preserves terminal monotonicity when merging stale snapshots', () => {
    const confirmed = makeRecord({
      id: 'tx-1',
      status: 'confirmed',
      txHash: HASH_A,
      updatedAt: NOW,
    });
    const stalePending = makeRecord({
      id: 'tx-1',
      status: 'pending',
      txHash: null,
      updatedAt: NOW + 1_000,
    });
    const merged = mergeTxActivityJournals([confirmed], [stalePending], NOW + 2_000);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.status).toBe('confirmed');
    expect(merged[0]!.txHash).toBe(HASH_A);

    const pendingWithHash = makeRecord({ id: 'tx-2', status: 'pending', txHash: HASH_B });
    const confirmedWithoutHash = makeRecord({
      id: 'tx-2',
      status: 'confirmed',
      txHash: null,
      updatedAt: NOW,
    });
    const mergedForward = mergeTxActivityJournals(
      [pendingWithHash],
      [confirmedWithoutHash],
      NOW + 1_000,
    );
    expect(mergedForward[0]!.status).toBe('confirmed');
    expect(mergedForward[0]!.txHash).toBe(HASH_B);
  });

  it('caps settled records per account without evicting live pending items or other accounts', () => {
    const settled = Array.from({ length: TX_ACTIVITY_CAP_PER_ACCOUNT + 5 }, (_, index) =>
      makeRecord({
        id: `settled-${index}`,
        account: ACCT_A,
        createdAt: NOW - (TX_ACTIVITY_CAP_PER_ACCOUNT + 10 - index) * 1000,
        updatedAt: NOW - (TX_ACTIVITY_CAP_PER_ACCOUNT + 10 - index) * 1000,
      }),
    );
    const livePending = makeRecord({
      id: 'pending-old-still-live',
      account: ACCT_A,
      status: 'pending',
      txHash: HASH_A,
      createdAt: NOW - 60_000,
      updatedAt: NOW - 60_000,
    });
    const otherAcct = makeRecord({ id: 'other-acct', account: ACCT_B });

    const pruned = pruneTxActivityJournal([...settled, livePending, otherAcct], NOW);
    const acctASettled = pruned.filter((r) => r.account === ACCT_A && r.status !== 'pending');
    expect(acctASettled).toHaveLength(TX_ACTIVITY_CAP_PER_ACCOUNT);
    expect(pruned.some((r) => r.id === 'pending-old-still-live')).toBe(true);
    expect(pruned.some((r) => r.id === 'other-acct')).toBe(true);
  });

  it('prunes abandoned unsigned pending writes and expired hashed pending writes', () => {
    const staleUnsigned = makeRecord({
      id: 'unsigned-stale',
      status: 'pending',
      txHash: null,
      updatedAt: NOW - STALE_UNSIGNED_PENDING_MS - 1,
    });
    const freshUnsigned = makeRecord({
      id: 'unsigned-fresh',
      status: 'pending',
      txHash: null,
      updatedAt: NOW - 60_000,
    });
    const staleHashed = makeRecord({
      id: 'hashed-stale',
      status: 'pending',
      txHash: HASH_A,
      updatedAt: NOW - STALE_HASHED_PENDING_MS - 1,
    });
    const pruned = pruneTxActivityJournal([staleUnsigned, freshUnsigned, staleHashed], NOW);
    expect(pruned.map((r) => r.id)).toEqual(['unsigned-fresh']);
  });

  it('persists merged updates via commitTxActivityJournal', async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    const r1 = makeRecord({ id: 'tx-a', createdAt: NOW - 2000, updatedAt: NOW - 2000 });
    const r2 = makeRecord({ id: 'tx-b', createdAt: NOW - 1000, updatedAt: NOW - 1000 });

    await commitTxActivityJournal((cur) => mergeTxActivityJournals(cur, [r1], NOW), {
      now: NOW,
      storage,
    });
    const final = await commitTxActivityJournal((cur) => mergeTxActivityJournals(cur, [r2], NOW), {
      now: NOW,
      storage,
    });
    expect(final.map((r) => r.id)).toEqual(['tx-b', 'tx-a']);
  });

  it('property invariants: prune + merge are idempotent, bounded globally/per-account, and monotonically terminal across randomized inputs', () => {
    // Deterministic PRNG (Mulberry32) so every CI run exercises the same 100 randomized worlds.
    let seed = 0x5eed1234;
    const rand = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const accounts = Array.from({ length: 12 }, (_, i) => `0x${String(i + 1).padStart(40, '0')}`);
    const statuses = ['pending', 'confirmed', 'failed'] as const;

    for (let trial = 0; trial < 40; trial += 1) {
      const count = 40 + Math.floor(rand() * 120);
      const batchA: TxActivityRecord[] = [];
      const batchB: TxActivityRecord[] = [];
      for (let i = 0; i < count; i += 1) {
        const acct = accounts[Math.floor(rand() * accounts.length)]!;
        const status = statuses[Math.floor(rand() * statuses.length)]!;
        const ageMs = Math.floor(rand() * 4 * 60_000);
        const rec = makeRecord({
          id: `id-${Math.floor(rand() * 160)}`,
          account: acct,
          status,
          txHash: rand() > 0.25 ? HASH_A : null,
          createdAt: NOW - ageMs,
          updatedAt: NOW - Math.floor(ageMs / 2),
        });
        if (rand() > 0.5) batchA.push(rec);
        else batchB.push(rec);
      }

      const merged = mergeTxActivityJournals(batchA, batchB, NOW);
      // 1. Global storage ceiling holds (prevents localStorage DoS / unbounded RPC fan-out).
      expect(merged.length).toBeLessThanOrEqual(100);
      // 2. Per-account settled cap (<= 20) and pending cap (<= 10) hold for every account.
      const settledByAcct = new Map<string, number>();
      const pendingByAcct = new Map<string, number>();
      for (const r of merged) {
        if (r.status === 'pending') {
          pendingByAcct.set(r.account, (pendingByAcct.get(r.account) ?? 0) + 1);
        } else {
          settledByAcct.set(r.account, (settledByAcct.get(r.account) ?? 0) + 1);
        }
      }
      for (const n of settledByAcct.values())
        expect(n).toBeLessThanOrEqual(TX_ACTIVITY_CAP_PER_ACCOUNT);
      for (const n of pendingByAcct.values()) expect(n).toBeLessThanOrEqual(10);
      // 3. Idempotence: pruning/merging an already-merged journal with itself changes nothing.
      expect(pruneTxActivityJournal(merged, NOW)).toEqual(merged);
      expect(mergeTxActivityJournals(merged, merged, NOW)).toEqual(merged);
      // 4. Terminal monotonicity: re-merging any terminal record with a stale pending copy never downgrades it.
      const staleCopies = merged
        .filter((r) => r.status !== 'pending')
        .map((r) => ({ ...r, status: 'pending' as const, updatedAt: NOW + 5_000 }));
      const afterStale = mergeTxActivityJournals(merged, staleCopies, NOW + 5_000);
      const afterById = new Map(afterStale.map((r) => [r.id, r]));
      for (const r of merged) {
        if (r.status !== 'pending') {
          expect(afterById.get(r.id)?.status).toBe(r.status);
        }
      }
      // 5. Monotonic descending createdAt order.
      for (let i = 1; i < merged.length; i += 1) {
        expect(merged[i - 1]!.createdAt).toBeGreaterThanOrEqual(merged[i]!.createdAt);
      }
    }
  });
});
