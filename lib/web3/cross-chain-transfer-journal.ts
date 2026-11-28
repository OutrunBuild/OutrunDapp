// The cross-chain transfer journal: one Bridge send becomes one record, kept in this browser.
//
// A record is built from the source-chain receipt at confirmation time — the packet (nonce, lane,
// guid) parsed out of `PacketSent`, and the real burned amount from the receipt's Transfer to the
// zero address. The account, chain ids and typed amount come from the send shape, because a
// receipt alone cannot tell which asset row the user picked.
//
// Storage is shared by every tab of this site in this browser, so `commitTransferJournal` merges
// by id instead of overwriting: a tab's stale snapshot must not erase a record another tab just
// wrote, and an arrival once learned is never rolled back to transit.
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

const STATES: readonly StoredTransferState[] = ['transit', 'arrived', 'untracked'];
const STATE_RANK: Record<StoredTransferState, number> = { untracked: 0, transit: 1, arrived: 2 };
const TOKEN_KINDS: readonly TransferTokenKind[] = ['uasset', 'credit'];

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

function isRecord(value: unknown): value is BridgeTransferRecord {
  if (value == null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const stringField = (key: string) => typeof record[key] === 'string';
  const integerField = (key: string) =>
    typeof record[key] === 'number' && Number.isInteger(record[key] as number);
  const numberField = (key: string) =>
    typeof record[key] === 'number' && Number.isFinite(record[key] as number);
  const nullableString = (key: string) => record[key] === null || typeof record[key] === 'string';
  const nullableNumber = (key: string) => record[key] === null || numberField(key);
  if (!(
    record.version === TRANSFER_JOURNAL_VERSION &&
    record.kind === 'bridge' &&
    stringField('id') &&
    stringField('account') &&
    integerField('srcChainId') &&
    integerField('dstChainId') &&
    nullableNumber('srcEid') &&
    nullableNumber('dstEid') &&
    stringField('token') &&
    stringField('symbol') &&
    TOKEN_KINDS.includes(record.tokenKind as TransferTokenKind) &&
    typeof record.amountLD === 'string' &&
    /^\d+$/.test(record.amountLD as string) &&
    integerField('decimals') &&
    numberField('broadcastAt') &&
    numberField('confirmedAt') &&
    nullableNumber('nonce') &&
    nullableString('guid') &&
    nullableString('sender') &&
    nullableString('receiver') &&
    STATES.includes(record.state as StoredTransferState) &&
    nullableNumber('arrivedAt') &&
    (record.deliveredTxHash === undefined || nullableString('deliveredTxHash'))
  )) {
    return false;
  }
  // Untrusted sizes: formatUnits on a million-digit decimal string can stall the tab.
  if ((record.amountLD as string).length > 78) return false;
  if ((record.decimals as number) < 0 || (record.decimals as number) > 255) return false;
  if ((record.nonce as number | null) != null && (record.nonce as number) < 0) return false;
  if (record.state === 'arrived') {
    return typeof record.arrivedAt === 'number' && record.arrivedAt != null;
  }
  if (record.state === 'transit') {
    // A transit record is only readable on a complete lane; a null field would poison the group.
    return (
      typeof record.nonce === 'number' &&
      typeof record.srcEid === 'number' &&
      typeof record.sender === 'string' &&
      typeof record.receiver === 'string' &&
      typeof record.guid === 'string'
    );
  }
  return true;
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
  if (parsed == null || typeof parsed !== 'object') return [];
  const payload = parsed as { version?: unknown; records?: unknown };
  if (payload.version !== TRANSFER_JOURNAL_VERSION || !Array.isArray(payload.records)) return [];
  return payload.records.filter(isRecord);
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
 * The only write entry point: read the disk copy, merge by id, write back, return the merged
 * table. Never a whole-table overwrite from the caller's snapshot — two tabs writing before the
 * `storage` event arrives would lose one of the records.
 *
 * Retirement rides the same entry: both sides are pruned by the clock before the merge, so a
 * table the caller has already pruned cannot resurrect an expired row from disk.
 */
export function commitTransferJournal(
  records: readonly BridgeTransferRecord[],
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): BridgeTransferRecord[] {
  const seam = storage ?? safeLocalStorage();
  const now = Date.now();
  const onDisk = seam == null ? [] : pruneTransferJournal(loadTransferJournal(seam), now);
  const byId = new Map<string, BridgeTransferRecord>();
  for (const record of onDisk) byId.set(record.id, record);
  for (const record of records) byId.set(record.id, mergeRecord(byId.get(record.id), record));
  const merged = pruneTransferJournal(Array.from(byId.values()), now);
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
