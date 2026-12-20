// The cross-chain transfer journal: one Bridge send becomes one record, kept in this browser.
//
// A record is built from the source-chain receipt at confirmation time — the packet (nonce, lane,
// guid) parsed out of `PacketSent`, and the real burned amount from the receipt's Transfer to the
// zero address. The account, chain ids and typed amount come from the send shape, because a
// receipt alone cannot tell which asset row the user picked.
//
// Storage is shared by every tab of this site in this browser. `commitTransferJournal`
// merges by id (a stale snapshot must not erase a record another tab just wrote, and an
// arrival once learned is never rolled back to transit) AND runs the whole read-merge-write
// under a cross-tab Web Lock: merge-by-id alone cannot make two tabs' interleaved
// load/setItem sequences atomic.
import type { Hex } from 'viem';
import { padHex } from 'viem';

import { parsePacketsFromReceiptLogs, type LzPacket } from './lz-packet';
import { parseErc20TransferTotals, type ReceiptLogView } from './transfer-receipt';

export type TransferTokenKind = 'uasset' | 'credit';

export type StoredTransferState = 'transit' | 'arrived' | 'untracked';

export type BridgeTransferRecord = {
  version: 1;
  /** Source-chain transaction hash (lowercase hex). One record per send, by construction. */
  id: string;
  kind: 'bridge';
  /** Wallet address, lowercase. */
  account: string;
  srcChainId: number;
  dstChainId: number;
  /** LayerZero source endpoint id, read from the packet; null when no packet was parsed. */
  srcEid: number | null;
  /** LayerZero destination endpoint id, known from the send shape even when untracked. */
  dstEid: number | null;
  /** OFT contract on the source chain, lowercase. */
  token: string;
  symbol: string;
  tokenKind: TransferTokenKind;
  /** Burned amount in base units, decimal string. */
  amountLD: string;
  decimals: number;
  /** When the source transaction was broadcast (P1 records at confirmation, so equal to confirmedAt). */
  broadcastAt: number;
  confirmedAt: number;
  nonce: number | null;
  guid: string | null;
  sender: string | null;
  receiver: string | null;
  state: StoredTransferState;
  arrivedAt: number | null;
  /** Destination-chain transaction that delivered the message; null/absent until read back. */
  deliveredTxHash?: string | null;
};

export const TRANSFER_JOURNAL_KEY = 'outrun:cross-chain-transfers';
export const TRANSFER_JOURNAL_VERSION = 1;
/** An arrived record stays in the journal this long, so the status window can list recent history. */
export const ARRIVED_RETIRE_MS = 86_400_000;
/** An untracked record is retried for receipt logs this long after broadcast, then dropped. */
export const UNTRACKED_RETIRE_MS = 86_400_000;
/** Terminal-history cap; in-flight/untracked records are never evicted to make room. */
export const TRANSFER_JOURNAL_CAP = 20;

const STATE_RANK: Record<StoredTransferState, number> = { untracked: 0, transit: 1, arrived: 2 };

/** The packet the source OFT sent on the lane toward `dstEid`, if the receipt carries it. */
export function findBridgePacket(
  logs: readonly ReceiptLogView[] | null,
  match: { sender: Hex; dstEid: number },
): LzPacket | null {
  const sender = padHex(match.sender, { size: 32 }).toLowerCase();
  const packet = parsePacketsFromReceiptLogs(logs ?? []).find(
    (candidate) => candidate.sender.toLowerCase() === sender && candidate.dstEid === match.dstEid,
  );
  return packet ?? null;
}

/** The send shape a dialog hands over at source-chain confirmation. */
export type BridgeTransferDraft = {
  srcTxHash: Hex;
  account: Hex;
  srcChainId: number;
  dstChainId: number;
  dstEid: number;
  token: Hex;
  symbol: string;
  tokenKind: TransferTokenKind;
  /** What the user typed; only a fallback when the receipt carries no burn leg. */
  typedAmountLD: bigint;
  decimals: number;
  receiptLogs: readonly ReceiptLogView[] | null;
  now: number;
};

/**
 * One stored record from one confirmed send. Logs missing or carrying no packet is `untracked`,
 * not "not sent": P1 only records after the source chain succeeded, so a missing packet is a
 * receipt-reading gap, and the record retries its own receipt later.
 */
export function buildBridgeTransferRecord(draft: BridgeTransferDraft): BridgeTransferRecord {
  const packet = findBridgePacket(draft.receiptLogs, { sender: draft.token, dstEid: draft.dstEid });
  const burned =
    parseErc20TransferTotals(draft.receiptLogs ?? [], {
      eoa: draft.account,
      legs: [{ token: draft.token, side: 'out' }],
    })[0] ?? draft.typedAmountLD;
  return {
    version: 1,
    id: draft.srcTxHash.toLowerCase(),
    kind: 'bridge',
    account: draft.account.toLowerCase(),
    srcChainId: draft.srcChainId,
    dstChainId: draft.dstChainId,
    srcEid: packet?.srcEid ?? null,
    dstEid: packet?.dstEid ?? draft.dstEid,
    token: draft.token.toLowerCase(),
    symbol: draft.symbol,
    tokenKind: draft.tokenKind,
    amountLD: burned.toString(),
    decimals: draft.decimals,
    broadcastAt: draft.now,
    confirmedAt: draft.now,
    nonce: packet?.nonce ?? null,
    guid: packet?.guid ?? null,
    sender: packet?.sender ?? null,
    receiver: packet?.receiver ?? null,
    state: packet ? 'transit' : 'untracked',
    arrivedAt: null,
    deliveredTxHash: null,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';
const isOptionalNullableString = (value: unknown): value is string | null | undefined =>
  value === undefined || value === null || typeof value === 'string';
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isNullableNumber = (value: unknown): value is number | null =>
  value === null || isNumber(value);
const isInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value);
const isNullableNonNegativeNumber = (value: unknown): value is number | null =>
  value === null || (isNumber(value) && value >= 0);
const isTokenKind = (value: unknown): value is TransferTokenKind =>
  value === 'uasset' || value === 'credit';
const isStoredState = (value: unknown): value is StoredTransferState =>
  value === 'transit' || value === 'arrived' || value === 'untracked';

function parseTransferRecord(value: unknown): BridgeTransferRecord | null {
  if (!isRecord(value)) return null;
  const {
    version,
    kind,
    id,
    account,
    srcChainId,
    dstChainId,
    srcEid,
    dstEid,
    token,
    symbol,
    tokenKind,
    amountLD,
    decimals,
    broadcastAt,
    confirmedAt,
    nonce,
    guid,
    sender,
    receiver,
    state,
    arrivedAt,
    deliveredTxHash,
  } = value;

  if (version !== TRANSFER_JOURNAL_VERSION || kind !== 'bridge') return null;
  if (!isString(id) || !isString(account)) return null;
  if (!isInteger(srcChainId) || !isInteger(dstChainId)) return null;
  if (!isNullableNumber(srcEid) || !isNullableNumber(dstEid)) return null;
  if (!isString(token) || !isString(symbol)) return null;
  if (!isTokenKind(tokenKind)) return null;
  // Untrusted sizes: formatUnits on a million-digit decimal string can stall the tab.
  if (!isString(amountLD) || !/^\d+$/.test(amountLD) || amountLD.length > 78) return null;
  if (!isInteger(decimals) || decimals < 0 || decimals > 255) return null;
  if (!isNumber(broadcastAt) || !isNumber(confirmedAt)) return null;
  if (!isNullableNonNegativeNumber(nonce)) return null;
  if (!isNullableString(guid) || !isNullableString(sender) || !isNullableString(receiver)) {
    return null;
  }
  if (!isStoredState(state)) return null;
  if (!isNullableNumber(arrivedAt)) return null;
  if (!isOptionalNullableString(deliveredTxHash)) return null;

  if (state === 'arrived' && arrivedAt == null) return null;
  // A transit record is only readable on a complete lane; a null field would poison the group.
  if (
    state === 'transit' &&
    (nonce == null || srcEid == null || sender == null || receiver == null || guid == null)
  ) {
    return null;
  }

  const record: BridgeTransferRecord = {
    version: TRANSFER_JOURNAL_VERSION,
    kind: 'bridge',
    id,
    account,
    srcChainId,
    dstChainId,
    srcEid,
    dstEid,
    token,
    symbol,
    tokenKind,
    amountLD,
    decimals,
    broadcastAt,
    confirmedAt,
    nonce,
    guid,
    sender,
    receiver,
    state,
    arrivedAt,
  };
  if (deliveredTxHash !== undefined) record.deliveredTxHash = deliveredTxHash;
  return record;
}

/** Parse a raw journal payload; anything unreadable or foreign-version reads as empty. */
export function parseTransferJournal(raw: string | null): BridgeTransferRecord[] {
  if (raw == null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  if (parsed.version !== TRANSFER_JOURNAL_VERSION || !Array.isArray(parsed.records)) return [];
  return parsed.records
    .map(parseTransferRecord)
    .filter((record): record is BridgeTransferRecord => record !== null);
}

/** The browser's localStorage, or null when it is absent (SSR, privacy mode). */
function safeLocalStorage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    // Privacy modes can throw on access itself.
    return null;
  }
}

export function loadTransferJournal(storage?: Pick<Storage, 'getItem'>): BridgeTransferRecord[] {
  const seam = storage ?? safeLocalStorage();
  if (seam == null) return [];
  try {
    return parseTransferJournal(seam.getItem(TRANSFER_JOURNAL_KEY));
  } catch {
    return [];
  }
}

/** Terminal states are never rolled back by a later write: an arrival learned by one tab stands. */
function mergeRecord(
  current: BridgeTransferRecord | undefined,
  incoming: BridgeTransferRecord,
): BridgeTransferRecord {
  if (current == null) return incoming;
  // untracked → transit is progress; transit → untracked is a stale snapshot, not news.
  if (STATE_RANK[current.state] > STATE_RANK[incoming.state]) return current;
  if (current.state === 'arrived' && incoming.state === 'arrived') {
    // A later read (or another tab) can fill a delivery hash the first arrival missed.
    if (current.deliveredTxHash == null && incoming.deliveredTxHash != null) {
      return { ...current, deliveredTxHash: incoming.deliveredTxHash };
    }
    return current;
  }
  return incoming;
}

/**
 * Merge two journal snapshots by id with the terminal-rank rule. Exported for the
 * `storage` event handler: a tab adopting another tab's write must merge, not replace,
 * so its own in-flight record is not dropped. Pruning still runs on the union.
 */
export function mergeTransferJournals(
  base: readonly BridgeTransferRecord[],
  incoming: readonly BridgeTransferRecord[],
  now = Date.now(),
): BridgeTransferRecord[] {
  const byId = new Map<string, BridgeTransferRecord>();
  for (const record of base) byId.set(record.id, record);
  for (const record of incoming) byId.set(record.id, mergeRecord(byId.get(record.id), record));
  return pruneTransferJournal(Array.from(byId.values()), now);
}

export type JournalLockPort = {
  request<T>(name: string, work: () => T | Promise<T>): Promise<T>;
};

const JOURNAL_LOCK_NAME = 'outrun:journal';
let fallbackJournalTail: Promise<unknown> = Promise.resolve();

type LockManagerLike = {
  request<T>(name: string, callback: () => T | Promise<T>): Promise<T>;
};

function defaultJournalLock(): JournalLockPort {
  if (typeof navigator !== 'undefined') {
    const locks = (navigator as Navigator & { locks?: LockManagerLike }).locks;
    if (locks != null) {
      return { request: (name, work) => locks.request(name, () => work()) };
    }
  }
  // Same-tab fallback. Web Locks is what makes the read-merge-write cross-tab atomic;
  // without it this still serializes this tab's own commits (the old behavior).
  return {
    request: (_name, work) => {
      const run = fallbackJournalTail.then(work, work);
      fallbackJournalTail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

/**
 * The only write entry point: read the disk copy, merge by id, write back, return the merged
 * table. The whole read-merge-write runs under a cross-tab Web Lock, because localStorage's
 * per-call atomicity does not make the sequence atomic: two tabs can both load the old table
 * and the later write would silently drop the earlier tab's record. `mergeTransferJournals`
 * remains the rank/retirement rule inside the lock.
 */
export async function commitTransferJournal(
  records: readonly BridgeTransferRecord[],
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
  lock?: JournalLockPort,
): Promise<BridgeTransferRecord[]> {
  const commit = (): BridgeTransferRecord[] => {
    const seam = storage ?? safeLocalStorage();
    const now = Date.now();
    const onDisk = seam == null ? [] : pruneTransferJournal(loadTransferJournal(seam), now);
    const merged = mergeTransferJournals(onDisk, records, now);
    if (seam != null) {
      try {
        seam.setItem(
          TRANSFER_JOURNAL_KEY,
          JSON.stringify({ version: TRANSFER_JOURNAL_VERSION, records: merged }),
        );
      } catch {
        // Quota / privacy mode: the caller keeps working from the returned in-memory table.
      }
    }
    return merged;
  };
  return (lock ?? defaultJournalLock()).request(JOURNAL_LOCK_NAME, commit);
}

/** Retire finished records, then cap the table. In-transit records are never dropped by age. */
export function pruneTransferJournal(
  records: readonly BridgeTransferRecord[],
  now: number,
): BridgeTransferRecord[] {
  const kept = records.filter((record) => {
    if (record.state === 'arrived') {
      return record.arrivedAt != null && now - record.arrivedAt < ARRIVED_RETIRE_MS;
    }
    if (record.state === 'untracked') {
      return now - record.broadcastAt < UNTRACKED_RETIRE_MS;
    }
    return true;
  });
  const ordered = kept.sort((a, b) => b.broadcastAt - a.broadcastAt);
  // The cap protects localStorage from history growth. It must never remove a transfer still on
  // its way: that would silently drop the in-transit amount and the status entry.
  const pending = ordered.filter((record) => record.state !== 'arrived');
  const arrived = ordered
    .filter((record) => record.state === 'arrived')
    .slice(0, TRANSFER_JOURNAL_CAP);
  return [...pending, ...arrived];
}

/** LayerZeroScan transaction page for a source-chain hash. */
export function layerZeroScanTxUrl(environment: 'mainnet' | 'testnet', txHash: string): string {
  const host =
    environment === 'mainnet' ? 'https://layerzeroscan.com' : 'https://testnet.layerzeroscan.com';
  return `${host}/tx/${txHash}`;
}
