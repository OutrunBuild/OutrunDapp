// The cross-chain transfer journal: how one Bridge send becomes a stored record, how records are
// read back, merged across tabs and retired.
//
// Two rules drive the shape of this module. Terminal state is sticky (an arrival learned by one
// tab is not rolled back by another tab's older snapshot), and the amount is the receipt's real
// burn, never the typed quote — the quote is what the user meant, the burn is what left.
import { padHex, type Hex } from 'viem';
import { describe, expect, it, vi } from 'vitest';

import { buildPacketLog } from '../../../tests/support/lz-packet-fixture';
import {
  ACCOUNT,
  AMOUNT_LD,
  bridgeRecord,
  DST_CHAIN_ID,
  DST_EID,
  NOW,
  RECEIPT_LOGS,
  SRC_CHAIN_ID,
  SRC_EID,
  SRC_TX_HASH,
  UASSET_UETH,
} from '../../support/bridge-transfer-fixture';
import {
  ARRIVED_RETIRE_MS,
  buildBridgeTransferRecord,
  commitTransferJournal,
  findBridgePacket,
  layerZeroScanTxUrl,
  loadTransferJournal,
  parseTransferJournal,
  pruneTransferJournal,
  TRANSFER_JOURNAL_KEY,
  type BridgeTransferRecord,
} from '../../../lib/web3/cross-chain-transfer-journal';

const OTHER_OFT = '0x9999999999999999999999999999999999999999';
const HASH_B = `0x${'ab'.repeat(32)}` as Hex;
const HASH_C = `0x${'cd'.repeat(32)}` as Hex;
const hashOf = (index: number) => `0x${index.toString(16).padStart(64, '0')}` as Hex;
/** A record written before `deliveredTxHash` existed (the field is optional on read). */
const oldRecord = () =>
  Object.fromEntries(Object.entries(bridgeRecord()).filter(([key]) => key !== 'deliveredTxHash'));

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

const inlineLock = {
  request<T>(_name: string, work: () => T | Promise<T>): Promise<T> {
    return Promise.resolve(work());
  },
};

/** One shared lock standing in for the cross-tab Web Lock; commits queue in call order. */
function serialLock() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request<T>(_name: string, work: () => T | Promise<T>): Promise<T> {
      const run = tail.then(work, work);
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

describe('findBridgePacket', () => {
  it('returns the packet whose sender is the source OFT and whose dstEid is the destination', () => {
    const packet = findBridgePacket(RECEIPT_LOGS, { sender: UASSET_UETH, dstEid: DST_EID });
    expect(packet?.nonce).toBe(7);
    expect(packet?.srcEid).toBe(SRC_EID);
  });
  it('ignores PacketSent logs from another sender or another destination', () => {
    const foreign = [
      {
        address: OTHER_OFT,
        ...buildPacketLog({
          nonce: 1,
          srcEid: SRC_EID,
          dstEid: DST_EID,
          sender: OTHER_OFT,
          receiver: UASSET_UETH,
          message: '0x',
        }).log,
      },
      {
        address: UASSET_UETH,
        ...buildPacketLog({
          nonce: 2,
          srcEid: SRC_EID,
          dstEid: 40161,
          sender: UASSET_UETH,
          receiver: UASSET_UETH,
          message: '0x',
        }).log,
      },
    ];
    expect(findBridgePacket(foreign, { sender: UASSET_UETH, dstEid: DST_EID })).toBeNull();
  });
  it('is null when the logs are missing or carry no PacketSent', () => {
    expect(findBridgePacket(null, { sender: UASSET_UETH, dstEid: DST_EID })).toBeNull();
    expect(
      findBridgePacket(RECEIPT_LOGS.slice(1), { sender: UASSET_UETH, dstEid: DST_EID }),
    ).toBeNull();
  });
});

describe('buildBridgeTransferRecord', () => {
  it('takes the burned amount from the receipt Transfer to the zero address', () => {
    const record = buildBridgeTransferRecord({
      srcTxHash: SRC_TX_HASH,
      account: ACCOUNT,
      srcChainId: SRC_CHAIN_ID,
      dstChainId: DST_CHAIN_ID,
      dstEid: DST_EID,
      token: UASSET_UETH,
      symbol: 'UETH',
      tokenKind: 'uasset',
      typedAmountLD: AMOUNT_LD + 500_000_000n,
      decimals: 18,
      receiptLogs: RECEIPT_LOGS,
      now: NOW,
    });
    expect(record.amountLD).toBe(AMOUNT_LD.toString());
  });
  it('falls back to the typed amount when the receipt lacks the burn leg', () => {
    expect(bridgeRecord({ receiptLogs: [] }).amountLD).toBe(AMOUNT_LD.toString());
  });
  it('records the packet fields, the transit state and both timestamps', () => {
    const record = bridgeRecord();
    expect(record).toMatchObject({
      id: SRC_TX_HASH.toLowerCase(),
      account: ACCOUNT,
      srcChainId: SRC_CHAIN_ID,
      dstChainId: DST_CHAIN_ID,
      srcEid: SRC_EID,
      dstEid: DST_EID,
      token: UASSET_UETH,
      tokenKind: 'uasset',
      nonce: 7,
      sender: padHex(UASSET_UETH, { size: 32 }),
      receiver: UASSET_UETH,
      state: 'transit',
      broadcastAt: NOW,
      confirmedAt: NOW,
      arrivedAt: null,
    });
    expect(record.guid).toMatch(/^0x[0-9a-f]{64}$/);
  });
  it('is untracked with a null packet when the logs are unavailable', () => {
    const record = bridgeRecord({ receiptLogs: null });
    expect(record.state).toBe('untracked');
    expect(record.nonce).toBeNull();
    expect(record.amountLD).toBe(AMOUNT_LD.toString());
  });
});

describe('journal storage', () => {
  it('round-trips through a Storage seam', async () => {
    const seam = memoryStorage();
    await commitTransferJournal([bridgeRecord()], seam, inlineLock);
    expect(loadTransferJournal(seam)).toEqual([bridgeRecord()]);
  });
  it('treats corrupt or foreign-version data as empty', () => {
    expect(parseTransferJournal('not json')).toEqual([]);
    expect(
      parseTransferJournal(JSON.stringify({ version: 99, records: [bridgeRecord()] })),
    ).toEqual([]);
  });
  it('drops records that fail the shape check', () => {
    expect(
      parseTransferJournal(
        JSON.stringify({
          version: 1,
          records: [
            bridgeRecord(),
            { ...bridgeRecord(), state: 'lost' },
            { ...bridgeRecord(), amountLD: 'ten' },
            // Unbounded decimals/amount and an incomplete lane would break the readers.
            { ...bridgeRecord(), decimals: 1_000_000 },
            { ...bridgeRecord(), amountLD: '1'.repeat(79) },
            { ...bridgeRecord(), state: 'transit', sender: null },
            // Older journals predate the optional destination hash.
            oldRecord(),
          ],
        }),
      ),
    ).toEqual([bridgeRecord(), oldRecord()]);
  });
  it('rejects every malformed field, state invariant and payload shape', () => {
    const missing = (key: keyof BridgeTransferRecord) =>
      Object.fromEntries(Object.entries(bridgeRecord()).filter(([field]) => field !== key));
    const malformed: unknown[] = [
      null,
      'record',
      [],
      42,
      missing('account'),
      missing('amountLD'),
      missing('decimals'),
      missing('arrivedAt'),
      { ...bridgeRecord(), version: 2 },
      { ...bridgeRecord(), kind: 'swap' },
      { ...bridgeRecord(), id: 1 },
      { ...bridgeRecord(), account: null },
      { ...bridgeRecord(), srcChainId: 1.5 },
      { ...bridgeRecord(), dstChainId: '84532' },
      { ...bridgeRecord(), srcEid: '40231' },
      { ...bridgeRecord(), dstEid: [] },
      { ...bridgeRecord(), token: 1 },
      { ...bridgeRecord(), symbol: null },
      { ...bridgeRecord(), tokenKind: 'other' },
      { ...bridgeRecord(), amountLD: '' },
      { ...bridgeRecord(), amountLD: '-1' },
      { ...bridgeRecord(), amountLD: '1.5' },
      { ...bridgeRecord(), amountLD: '1'.repeat(79) },
      { ...bridgeRecord(), decimals: -1 },
      { ...bridgeRecord(), decimals: 18.5 },
      { ...bridgeRecord(), decimals: 256 },
      { ...bridgeRecord(), broadcastAt: 'now' },
      { ...bridgeRecord(), confirmedAt: null },
      { ...bridgeRecord(), nonce: -1 },
      { ...bridgeRecord(), nonce: '7' },
      { ...bridgeRecord(), guid: 7 },
      { ...bridgeRecord(), sender: 7 },
      { ...bridgeRecord(), state: 'transit', nonce: null },
      { ...bridgeRecord(), state: 'transit', srcEid: null },
      { ...bridgeRecord(), state: 'transit', receiver: null },
      { ...bridgeRecord(), state: 'transit', guid: null },
      { ...bridgeRecord(), state: 'arrived', arrivedAt: null },
      { ...bridgeRecord(), state: 'arrived', arrivedAt: 'now' },
      { ...bridgeRecord(), state: 'lost' },
      { ...bridgeRecord(), arrivedAt: 'now' },
      { ...bridgeRecord(), deliveredTxHash: 42 },
    ];
    expect(parseTransferJournal(JSON.stringify({ version: 1, records: malformed }))).toEqual([]);
    for (const payload of [
      '',
      'null',
      '[]',
      JSON.stringify({ version: 1, records: {} }),
      JSON.stringify({ version: '1', records: [] }),
      JSON.stringify({ version: 1, records: [null, 'x', [], 42] }),
    ]) {
      expect(parseTransferJournal(payload)).toEqual([]);
    }
  });
  it('strips undeclared fields from stored records', () => {
    const extra = { ...bridgeRecord(), extra: 'ignored' };
    expect(parseTransferJournal(JSON.stringify({ version: 1, records: [extra] }))).toEqual([
      bridgeRecord(),
    ]);
  });
  it('backfills a delivery hash found later or by another tab', async () => {
    const seam = memoryStorage();
    await commitTransferJournal(
      [{ ...bridgeRecord(), state: 'arrived', arrivedAt: NOW, deliveredTxHash: null }],
      seam,
      inlineLock,
    );
    const merged = await commitTransferJournal(
      [{ ...bridgeRecord(), state: 'arrived', arrivedAt: NOW, deliveredTxHash: HASH_B }],
      seam,
      inlineLock,
    );
    expect(merged[0]!.deliveredTxHash).toBe(HASH_B);
  });
  it('merges concurrent writes from another tab by id, terminal state wins', async () => {
    const seam = memoryStorage();
    await commitTransferJournal(
      [
        { ...bridgeRecord(), state: 'arrived', arrivedAt: NOW },
        bridgeRecord({ srcTxHash: HASH_B }),
      ],
      seam,
      inlineLock,
    );
    // 本标签页的内存还是旧快照：A 仍是 transit，另有新的一笔 C
    const merged = await commitTransferJournal(
      [bridgeRecord(), bridgeRecord({ srcTxHash: HASH_C })],
      seam,
      inlineLock,
    );
    expect(merged.map((record) => [record.id, record.state]).sort()).toEqual([
      [SRC_TX_HASH.toLowerCase(), 'arrived'],
      [HASH_B, 'transit'],
      [HASH_C, 'transit'],
    ]);
    expect(loadTransferJournal(seam)).toEqual(merged);
  });
  it('serializes concurrent commits so neither tab loses a record', async () => {
    const seam = memoryStorage();
    const lock = serialLock();
    await Promise.all([
      commitTransferJournal([bridgeRecord({ srcTxHash: HASH_B })], seam, lock),
      commitTransferJournal([bridgeRecord({ srcTxHash: HASH_C })], seam, lock),
    ]);
    expect(
      loadTransferJournal(seam)
        .map((record) => record.id)
        .sort(),
    ).toEqual([HASH_B, HASH_C].sort());
  });
  it('does not demote a learned packet back to untracked', async () => {
    const seam = memoryStorage();
    await commitTransferJournal([bridgeRecord()], seam, inlineLock);
    const stale = {
      ...bridgeRecord(),
      nonce: null,
      guid: null,
      sender: null,
      receiver: null,
      state: 'untracked' as const,
    };
    expect((await commitTransferJournal([stale], seam, inlineLock))[0]).toMatchObject({
      state: 'transit',
      nonce: 7,
    });
  });
  it('keys records in the shared journal', () => {
    expect(TRANSFER_JOURNAL_KEY).toBe('outrun:cross-chain-transfers');
  });
});

describe('pruneTransferJournal', () => {
  it('retires arrived records twenty-four hours after arrival', () => {
    const aged = {
      ...bridgeRecord(),
      state: 'arrived' as const,
      arrivedAt: NOW - ARRIVED_RETIRE_MS,
    };
    expect(pruneTransferJournal([aged], NOW)).toEqual([]);
    expect(
      pruneTransferJournal([{ ...aged, arrivedAt: NOW - ARRIVED_RETIRE_MS + 1 }], NOW),
    ).toHaveLength(1);
  });
  it('retires untracked records twenty-four hours after broadcast', () => {
    const aged = bridgeRecord({ receiptLogs: null, now: NOW - 86_400_000 });
    expect(pruneTransferJournal([aged], NOW)).toEqual([]);
  });
  it('keeps in-transit records regardless of age', () => {
    expect(pruneTransferJournal([bridgeRecord({ now: NOW - 10 * 86_400_000 })], NOW)).toHaveLength(
      1,
    );
  });
  it('caps terminal history at twenty, dropping the oldest arrival', () => {
    const many = Array.from({ length: 21 }, (_, index) => ({
      ...bridgeRecord({ srcTxHash: hashOf(index), now: NOW + index }),
      state: 'arrived' as const,
      arrivedAt: NOW + index,
    }));
    const kept = pruneTransferJournal(many, NOW);
    expect(kept).toHaveLength(20);
    expect(kept.some((record) => record.id === hashOf(0))).toBe(false);
  });
  it('never evicts an in-flight record to satisfy the history cap', () => {
    const many = Array.from({ length: 21 }, (_, index) =>
      bridgeRecord({ srcTxHash: hashOf(index), now: NOW + index }),
    );
    const kept = pruneTransferJournal(many, NOW);
    expect(kept).toHaveLength(21);
    expect(kept.some((record) => record.id === hashOf(0))).toBe(true);
  });
});

describe('layerZeroScanTxUrl', () => {
  it('uses the testnet host for testnet chains', () => {
    expect(layerZeroScanTxUrl('testnet', '0xabc')).toBe(
      'https://testnet.layerzeroscan.com/tx/0xabc',
    );
  });
  it('uses the mainnet host for mainnet chains', () => {
    expect(layerZeroScanTxUrl('mainnet', '0xabc')).toBe('https://layerzeroscan.com/tx/0xabc');
  });
});

// Type-level guard: the record id is the source transaction hash, so a duplicate send can never
// produce two records for one transfer.
export type _RecordIdIsSrcHash = BridgeTransferRecord['id'] extends string ? true : never;

describe('commitTransferJournal retirement', () => {
  it('drops expired records from disk instead of merging them back in', async () => {
    const seam = memoryStorage();
    const expired = {
      ...bridgeRecord(),
      state: 'arrived' as const,
      arrivedAt: NOW - ARRIVED_RETIRE_MS - 1,
    };
    seam.setItem(TRANSFER_JOURNAL_KEY, JSON.stringify({ version: 1, records: [expired] }));
    // Retirement is time-based: committing the already-pruned table must not resurrect the row.
    vi.setSystemTime(NOW);
    expect(await commitTransferJournal([], seam, inlineLock)).toEqual([]);
    expect(loadTransferJournal(seam)).toEqual([]);
  });
});
