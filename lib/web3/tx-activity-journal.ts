// Browser-local recent transaction activity journal.
//
// Each write initiated through `useTxCenter` creates one record keyed by a local run id and
// isolated by lowercase wallet address. Storage is shared across tabs via `localStorage` and
// read-merge-written under a cross-tab Web Lock (with an in-tab promise queue fallback),
// matching the cross-chain transfer journal's monotonicity discipline: a terminal status
// (`confirmed` | `failed`) is never rolled back to `pending` by a stale tab snapshot.
import type { Hex } from 'viem';

import { safeLocalStorage } from './browser-storage';
import type { RevertKind } from './kernel';
import type { TxErrorKind } from './tx-center';
import type { WriteSpec } from './tx-executor';

export type TxActivityStatus = 'pending' | 'confirmed' | 'failed';

export type TxActivityAction =
  | 'swap'
  | 'bridge'
  | 'mint'
  | 'redeem'
  | 'deposit'
  | 'add-liquidity'
  | 'remove-liquidity'
  | 'mint-pol'
  | 'split-pol'
  | 'merge-pol'
  | 'redeem-pol'
  | 'redeem-pt'
  | 'redeem-yt'
  | 'flash-swap'
  | 'genesis'
  | 'preorder'
  | 'launch'
  | 'end-genesis'
  | 'stake'
  | 'withdraw'
  | 'delegate'
  | 'claim'
  | 'settle-fees'
  | 'finalize-cycle'
  | 'refund'
  | 'referral-claim'
  | 'referral-settings'
  | 'faucet-claim'
  | 'retry-transfer'
  | 'transaction';

export type TxActivityRecord = {
  version: 1;
  /** Unique local record id (per initiated write). */
  id: string;
  /** Lowercase wallet address that initiated the write. */
  account: string;
  chainId: number;
  action: TxActivityAction;
  /** Compact user-meaningful detail (e.g. "100 UUSD" or "Pepe (PEPE)"), or null when omitted. */
  summary: string | null;
  status: TxActivityStatus;
  /** On-chain 32-byte transaction hash; null until broadcast (EIP-5792 bundle ids are ignored). */
  txHash: string | null;
  /** Structured failure class for failed writes (localized at render time via txErrorText). */
  errorKind: TxErrorKind | RevertKind | null;
  createdAt: number;
  updatedAt: number;
};

export const TX_ACTIVITY_JOURNAL_KEY = 'outrun:tx-activity';
export const TX_ACTIVITY_JOURNAL_VERSION = 1;
/** Maximum settled (confirmed/failed) records retained per account; pending records are never evicted by it. */
export const TX_ACTIVITY_CAP_PER_ACCOUNT = 20;
/** Maximum concurrent pending records retained per account (bounds RPC reconciliation fan-out). */
export const TX_ACTIVITY_PENDING_CAP_PER_ACCOUNT = 10;
/** Hard global ceiling across all accounts stored in this browser (defends against storage bloat). */
export const TX_ACTIVITY_GLOBAL_CAP = 100;
/** Pending writes without a broadcast hash older than this are abandoned wallet prompts and pruned. */
export const STALE_UNSIGNED_PENDING_MS = 10 * 60_000;
/** Pending writes with a hash that never resolved within 24 hours are dropped on prune. */
export const STALE_HASHED_PENDING_MS = 86_400_000;

const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const INTERNAL_VERSE_REF_RE = /^verse\s+\d+$/i;
const RAW_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

const VALID_ACTIONS: ReadonlySet<string> = new Set<TxActivityAction>([
  'swap',
  'bridge',
  'mint',
  'redeem',
  'deposit',
  'add-liquidity',
  'remove-liquidity',
  'mint-pol',
  'split-pol',
  'merge-pol',
  'redeem-pol',
  'redeem-pt',
  'redeem-yt',
  'flash-swap',
  'genesis',
  'preorder',
  'launch',
  'end-genesis',
  'stake',
  'withdraw',
  'delegate',
  'claim',
  'settle-fees',
  'finalize-cycle',
  'refund',
  'referral-claim',
  'referral-settings',
  'faucet-claim',
  'retry-transfer',
  'transaction',
]);

const VALID_ERROR_KINDS: ReadonlySet<string> = new Set<TxErrorKind | RevertKind>([
  'simulation',
  'reverted',
  'replaced',
  'gas',
  'out-of-gas',
  'wrong-network',
  'wallet-unsupported',
  'wallet-pending',
  'session-busy',
  'network',
  'batch-reverted',
  'kernel-error',
  'error-string',
  'panic',
  'claim-too-soon',
  'psm-cap-exceeded',
  'token-transfer-failed',
  'psm-dust',
  'reserve-leg-unavailable',
  'unknown',
]);

const STATUS_RANK: Record<TxActivityStatus, number> = {
  pending: 0,
  confirmed: 1,
  failed: 1,
};

/** True only for a real 32-byte EVM transaction hash (excludes opaque EIP-5792 bundle ids). */
export function isTxHash(value: string | null | undefined): value is Hex {
  return typeof value === 'string' && TX_HASH_RE.test(value);
}

/**
 * Derive a language-neutral action key from a WriteSpec so stored history re-renders cleanly
 * across EN ↔ ZH locale switches without persisting localized strings.
 */
export function classifyTxAction(
  spec: Pick<WriteSpec, 'review' | 'quoteId' | 'crossChain'>,
): TxActivityAction {
  const fn = spec.review?.functionName ?? '';
  const quoteId = spec.quoteId ?? '';

  if (fn === 'swap' || fn === 'swapExactInToReserve') return 'swap';
  if (fn === 'send') return 'bridge';
  if (fn === 'lzReceive' || quoteId.startsWith('lz-retry:')) return 'retry-transfer';
  if (fn === 'mint') return 'mint';
  if (fn === 'deposit') return 'deposit';
  if (fn === 'redeem') return 'redeem';
  if (fn === 'addLiquidity') return 'add-liquidity';
  if (fn === 'removeLiquidity') return 'remove-liquidity';
  if (fn === 'mintPOLToken') return 'mint-pol';
  if (fn === 'split') return 'split-pol';
  if (fn === 'merge') return 'merge-pol';
  if (fn === 'redeemMemecoinLiquidity' || fn === 'redeemMemecoinLiquidity(unwrap)') {
    return 'redeem-pol';
  }
  if (fn === 'redeemPT') return 'redeem-pt';
  if (fn === 'redeemYT') return 'redeem-yt';
  if (fn === 'swapPOLForExactYT' || fn === 'swapExactYTForPOL') return 'flash-swap';
  if (fn === 'registration' || fn === 'registerAtCenter') return 'launch';
  if (fn === 'changeStage') return 'end-genesis';
  if (fn === 'preorder' || fn === 'preorderByPSM') return 'preorder';
  if (fn.startsWith('genesis') || fn.startsWith('leveragedGenesis')) return 'genesis';
  if (fn === 'redeemAndDistributeFees') return 'settle-fees';
  if (fn === 'finalizeCurrentCycle') return 'finalize-cycle';
  if (fn === 'claimRebate') return 'referral-claim';
  if (fn === 'setReferrerDiscountBps') return 'referral-settings';
  if (fn === 'claim' || fn === 'batchClaim') return 'faucet-claim';
  if (
    fn === 'claimUnlockedPreorderMemecoin' ||
    fn === 'claimNormalYT' ||
    fn === 'claimLeveragedYT' ||
    fn === 'claimNormalFees' ||
    fn === 'claimLpFees' ||
    fn === 'claimReward'
  ) {
    return 'claim';
  }

  if (quoteId.startsWith('refund-claim:')) return 'refund';
  if (quoteId.startsWith('claim:')) return 'claim';
  if (quoteId.startsWith('vault-cross:')) return 'stake';
  const vaultMatch = /^vault:[^:]+:(stake|redeem|withdraw|delegate):/.exec(quoteId);
  if (vaultMatch) return vaultMatch[1] as 'stake' | 'redeem' | 'withdraw' | 'delegate';
  if (spec.crossChain) return 'bridge';
  return 'transaction';
}

/**
 * Clean `review.inputs` into a compact user-facing detail line.
 * Drops internal ids (`verse 21`), dash placeholders, and bare contract/account addresses.
 */
export function sanitizeTxSummary(inputs: string | null | undefined): string | null {
  if (!inputs) return null;
  const trimmed = inputs.trim();
  if (!trimmed || trimmed === '—' || trimmed === '-' || trimmed === '--') return null;
  if (INTERNAL_VERSE_REF_RE.test(trimmed) || RAW_ADDRESS_RE.test(trimmed)) return null;
  return trimmed.length > 64 ? `${trimmed.slice(0, 61)}…` : trimmed;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isStatus = (value: unknown): value is TxActivityStatus =>
  value === 'pending' || value === 'confirmed' || value === 'failed';

function parseRecord(value: unknown): TxActivityRecord | null {
  if (!isRecord(value)) return null;
  const {
    version,
    id,
    account,
    chainId,
    action,
    summary,
    status,
    txHash,
    errorKind,
    createdAt,
    updatedAt,
  } = value;
  if (version !== TX_ACTIVITY_JOURNAL_VERSION) return null;
  if (!isString(id) || id.length === 0 || id.length > 128) return null;
  if (!isString(account) || account.length === 0 || account.length > 128) return null;
  if (!isNumber(chainId) || !Number.isInteger(chainId) || chainId <= 0) return null;
  if (!isString(action) || !VALID_ACTIONS.has(action)) return null;
  if (summary !== null && (!isString(summary) || summary.length > 128)) return null;
  if (!isStatus(status)) return null;
  if (txHash !== null && (!isString(txHash) || !isTxHash(txHash))) return null;
  if (errorKind !== null && (!isString(errorKind) || !VALID_ERROR_KINDS.has(errorKind))) {
    return null;
  }
  if (!isNumber(createdAt) || !isNumber(updatedAt)) return null;

  return {
    version: TX_ACTIVITY_JOURNAL_VERSION,
    id,
    account: account.toLowerCase(),
    chainId,
    action: action as TxActivityAction,
    summary,
    status,
    txHash: txHash !== null ? txHash.toLowerCase() : null,
    errorKind: errorKind as TxErrorKind | RevertKind | null,
    createdAt,
    updatedAt,
  };
}

export function parseTxActivityJournal(raw: string | null): TxActivityRecord[] {
  if (raw == null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  if (parsed.version !== TX_ACTIVITY_JOURNAL_VERSION || !Array.isArray(parsed.records)) return [];
  return parsed.records
    .map(parseRecord)
    .filter((entry): entry is TxActivityRecord => entry !== null);
}

export function loadTxActivityJournal(storage?: Pick<Storage, 'getItem'>): TxActivityRecord[] {
  const seam = storage ?? safeLocalStorage();
  if (seam == null) return [];
  try {
    return parseTxActivityJournal(seam.getItem(TX_ACTIVITY_JOURNAL_KEY));
  } catch {
    return [];
  }
}

/**
 * Drop abandoned pending writes and enforce the per-account terminal cap while keeping every
 * live pending record intact. Result is sorted newest-first (`createdAt` desc).
 */
export function pruneTxActivityJournal(
  records: readonly TxActivityRecord[],
  now = Date.now(),
): TxActivityRecord[] {
  const live = records.filter((record) => {
    if (record.status !== 'pending') return true;
    const age = Math.max(0, now - record.updatedAt);
    if (record.txHash == null) return age < STALE_UNSIGNED_PENDING_MS;
    return age < STALE_HASHED_PENDING_MS;
  });

  const sorted = [...live].sort((a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt);
  const pendingCounts = new Map<string, number>();
  const terminalCounts = new Map<string, number>();
  const keptPending: TxActivityRecord[] = [];
  const keptTerminal: TxActivityRecord[] = [];
  for (const record of sorted) {
    if (record.status === 'pending') {
      const count = pendingCounts.get(record.account) ?? 0;
      if (count < TX_ACTIVITY_PENDING_CAP_PER_ACCOUNT) {
        pendingCounts.set(record.account, count + 1);
        keptPending.push(record);
      }
      continue;
    }
    const count = terminalCounts.get(record.account) ?? 0;
    if (count < TX_ACTIVITY_CAP_PER_ACCOUNT) {
      terminalCounts.set(record.account, count + 1);
      keptTerminal.push(record);
    }
  }
  const cappedPending = keptPending.slice(0, TX_ACTIVITY_GLOBAL_CAP);
  const remainingSlots = Math.max(0, TX_ACTIVITY_GLOBAL_CAP - cappedPending.length);
  const kept = [...cappedPending, ...keptTerminal.slice(0, remainingSlots)];
  return kept.sort((a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt);
}

function mergeRecord(
  current: TxActivityRecord | undefined,
  incoming: TxActivityRecord,
): TxActivityRecord {
  if (current == null) return incoming;
  if (STATUS_RANK[current.status] > STATUS_RANK[incoming.status]) return current;
  if (STATUS_RANK[incoming.status] > STATUS_RANK[current.status]) {
    return {
      ...incoming,
      txHash: incoming.txHash ?? current.txHash,
    };
  }
  // Same rank: keep the newer update while never dropping an already-known txHash.
  const latest = incoming.updatedAt >= current.updatedAt ? incoming : current;
  const fallback = latest === incoming ? current : incoming;
  return {
    ...latest,
    txHash: latest.txHash ?? fallback.txHash,
    errorKind: latest.errorKind ?? fallback.errorKind,
  };
}

/** Merge two snapshots by id with terminal-precedence, then prune. */
export function mergeTxActivityJournals(
  base: readonly TxActivityRecord[],
  incoming: readonly TxActivityRecord[],
  now = Date.now(),
): TxActivityRecord[] {
  const byId = new Map<string, TxActivityRecord>();
  for (const record of base) byId.set(record.id, record);
  for (const record of incoming) byId.set(record.id, mergeRecord(byId.get(record.id), record));
  return pruneTxActivityJournal(Array.from(byId.values()), now);
}

export type ActivityLockPort = {
  request<T>(name: string, work: () => T | Promise<T>): Promise<T>;
};

const ACTIVITY_LOCK_NAME = 'outrun:tx-activity';
let fallbackLockTail: Promise<unknown> = Promise.resolve();

type LockManagerLike = {
  request<T>(name: string, callback: () => T | Promise<T>): Promise<T>;
};

function defaultActivityLock(): ActivityLockPort {
  if (typeof navigator !== 'undefined') {
    const locks = (navigator as Navigator & { locks?: LockManagerLike }).locks;
    if (locks != null) {
      return { request: (name, work) => locks.request(name, () => work()) };
    }
  }
  return {
    request: (_name, work) => {
      const run = fallbackLockTail.then(work, work);
      fallbackLockTail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

function saveRaw(records: readonly TxActivityRecord[], storage: Pick<Storage, 'setItem'>): void {
  try {
    storage.setItem(
      TX_ACTIVITY_JOURNAL_KEY,
      JSON.stringify({ version: TX_ACTIVITY_JOURNAL_VERSION, records }),
    );
  } catch {
    // Quota or private-browsing write rejection: keep in-memory state working without crashing.
  }
}

/**
 * Atomic cross-tab read-modify-write for the transaction activity journal.
 * `mutate` receives the latest persisted records merged with any in-memory additions.
 */
export async function commitTxActivityJournal(
  mutate: (current: readonly TxActivityRecord[]) => readonly TxActivityRecord[],
  options: {
    now?: number;
    storage?: Pick<Storage, 'getItem' | 'setItem'>;
    lock?: ActivityLockPort;
  } = {},
): Promise<TxActivityRecord[]> {
  const lock = options.lock ?? defaultActivityLock();
  return lock.request(ACTIVITY_LOCK_NAME, () => {
    const storage = options.storage ?? safeLocalStorage();
    const now = options.now ?? Date.now();
    const stored = storage ? loadTxActivityJournal(storage) : [];
    const next = pruneTxActivityJournal(mutate(stored), now);
    if (storage) saveRaw(next, storage);
    return next;
  });
}
