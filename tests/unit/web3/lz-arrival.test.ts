// Arrival predicate and endpoint reads for the cross-chain transfer status.
//
// The predicate is deliberately two reads, not one: `lazyInboundNonce >= nonce` alone reports
// "delivered" for a message that was only *verified* and executed out of order (the endpoint
// bumps the nonce past a gap while the message waits in its payload-hash slot), and the slot
// alone is empty for every nonce that was never sent. Both reads agreeing is what arrival means.
// Checked against the live testnets (2026-11-24): a delivered nonce's slot and the next never-sent
// nonce's slot are both empty — reading either one alone misjudges one of the two.
import { toFunctionSelector, type PublicClient } from 'viem';
import { describe, expect, it } from 'vitest';

import {
  bridgeTransitPhase,
  BRIDGE_DELAY_AFTER_MS,
  DELIVERY_LOOKBACK_BLOCKS,
  ENDPOINT_READ_ABI,
  isBridgeArrived,
  nextArrivalPollDelayMs,
  readDeliveredTxHashes,
  readInboundLane,
  readInboundPayloadHash,
  readOftEndpoint,
  STUCK_AFTER_MS,
  type DeliveryClient,
  type InboundLane,
  type LaneClient,
} from '../../../lib/web3/lz-arrival';

const EMPTY = `0x${'00'.repeat(32)}` as const;
const HASH = `0x${'ab'.repeat(32)}` as const;
const NIL = `0x${'ff'.repeat(32)}` as const;

describe('ENDPOINT_READ_ABI', () => {
  it('pins the EndpointV2 getter selectors', () => {
    expect(toFunctionSelector(ENDPOINT_READ_ABI[0])).toBe(
      toFunctionSelector('lazyInboundNonce(address,uint32,bytes32)'),
    );
    expect(toFunctionSelector(ENDPOINT_READ_ABI[1])).toBe(
      toFunctionSelector('inboundPayloadHash(address,uint32,bytes32,uint64)'),
    );
  });
});

describe('isBridgeArrived', () => {
  it('arrived: the lane passed the nonce and the payload-hash slot is empty', () => {
    expect(isBridgeArrived(9n, EMPTY, 7)).toBe(true);
    expect(isBridgeArrived(7n, EMPTY, 7)).toBe(true);
  });
  it('not arrived: the lane has not reached the nonce', () => {
    expect(isBridgeArrived(6n, EMPTY, 7)).toBe(false);
  });
  it('not arrived: passed by an out-of-order execution but verified, not executed', () => {
    expect(isBridgeArrived(9n, HASH, 7)).toBe(false);
  });
  it('not arrived: nilified', () => {
    expect(isBridgeArrived(9n, NIL, 7)).toBe(false);
  });
});

describe('bridgeTransitPhase', () => {
  it('is transit under three minutes since source confirmation', () => {
    expect(BRIDGE_DELAY_AFTER_MS).toBe(180_000);
    expect(bridgeTransitPhase(1_000_000, 1_000_000 - 179_999)).toBe('transit');
  });
  it('is delayed from three minutes since source confirmation', () => {
    expect(bridgeTransitPhase(1_000_000, 1_000_000 - 180_000)).toBe('delayed');
  });
  it('is stuck after a full day', () => {
    expect(STUCK_AFTER_MS).toBe(86_400_000);
    expect(bridgeTransitPhase(2_000_000_000, 2_000_000_000 - 86_399_999)).toBe('delayed');
    expect(bridgeTransitPhase(2_000_000_000, 2_000_000_000 - 86_400_000)).toBe('stuck');
  });
});

describe('nextArrivalPollDelayMs', () => {
  const T = 2_000_000_000;
  it('polls every 10s for the first minute', () => {
    expect(nextArrivalPollDelayMs(T, T)).toBe(10_000);
    expect(nextArrivalPollDelayMs(T, T - 59_999)).toBe(10_000);
  });
  it('then every 30s until ten minutes', () => {
    expect(nextArrivalPollDelayMs(T, T - 60_000)).toBe(30_000);
    expect(nextArrivalPollDelayMs(T, T - 599_999)).toBe(30_000);
  });
  it('then every 60s', () => {
    expect(nextArrivalPollDelayMs(T, T - 600_000)).toBe(60_000);
    expect(nextArrivalPollDelayMs(T, T - 86_399_999)).toBe(60_000);
  });
  it('and every five minutes once the transfer is stuck', () => {
    expect(nextArrivalPollDelayMs(T, T - 86_400_000)).toBe(300_000);
  });
});

describe('endpoint reads', () => {
  it('read the pinned functions with the lane as arguments', async () => {
    const calls: unknown[] = [];
    const client = {
      readContract: async (args: unknown) => {
        calls.push(args);
        return 0n;
      },
    };
    const lane = {
      endpoint: '0x1111111111111111111111111111111111111111',
      dstOft: '0x2222222222222222222222222222222222222222',
      srcEid: 40245,
      sender: `0x${'00'.repeat(12)}3333333333333333333333333333333333333333`,
    } as InboundLane;
    await readOftEndpoint(client as LaneClient, lane.dstOft);
    await readInboundLane(client as LaneClient, lane);
    await readInboundPayloadHash(client as LaneClient, lane, 7);
    expect(calls.map((call) => (call as { functionName: string }).functionName)).toEqual([
      'endpoint',
      'lazyInboundNonce',
      'inboundPayloadHash',
    ]);
    expect((calls[1] as { args: unknown[] }).args).toEqual([lane.dstOft, lane.srcEid, lane.sender]);
    // viem's typed readContract takes uint64 as bigint; the getter sees the same 7 either way.
    expect((calls[2] as { args: unknown[] }).args).toEqual([
      lane.dstOft,
      lane.srcEid,
      lane.sender,
      7n,
    ]);
  });
});

// Type-level check: LaneClient must stay assignable to what a viem PublicClient offers.
export type _LaneClientIsPublicClientSubset =
  LaneClient extends Pick<PublicClient, 'readContract'> ? true : never;

describe('readDeliveredTxHashes', () => {
  const SENDER =
    `0x${'00'.repeat(12)}3333333333333333333333333333333333333333` as InboundLane['sender'];
  const DST_OFT = '0x2222222222222222222222222222222222222222';
  const ENDPOINT = '0x1111111111111111111111111111111111111111';
  const lane = { dstOft: DST_OFT, srcEid: 40245, sender: SENDER } as const;

  function client(logs: unknown[], latest = 10_000n) {
    const calls: Array<{ address: string; fromBlock: bigint; toBlock: bigint }> = [];
    return {
      calls,
      client: {
        getBlockNumber: async () => latest,
        getLogs: async (args: { address: string; fromBlock: bigint; toBlock: bigint }) => {
          calls.push(args);
          return logs;
        },
      } as unknown as DeliveryClient,
    };
  }

  const log = (
    over: { srcEid?: number; sender?: string; nonce?: bigint; receiver?: string } = {},
  ) => ({
    args: {
      origin: {
        srcEid: over.srcEid ?? lane.srcEid,
        sender: over.sender ?? lane.sender,
        nonce: over.nonce ?? 7n,
      },
      receiver: over.receiver ?? lane.dstOft,
    },
    transactionHash: HASH,
  });

  it('finds the delivery transaction for the lane and scans only the bounded window', async () => {
    const { client: reader, calls } = client([log()]);
    const found = await readDeliveredTxHashes(reader, ENDPOINT, lane, [7]);
    expect(found.get(7)).toBe(HASH);
    expect(calls[0]).toMatchObject({
      address: ENDPOINT,
      fromBlock: 10_000n - DELIVERY_LOOKBACK_BLOCKS,
      toBlock: 10_000n,
    });
  });
  it('ignores another lane, another nonce or another receiver', async () => {
    const { client: reader } = client([
      log({ srcEid: 40231 }),
      log({ sender: `0x${'11'.repeat(32)}` }),
      log({ nonce: 8n }),
      log({ receiver: '0x4444444444444444444444444444444444444444' }),
    ]);
    expect((await readDeliveredTxHashes(reader, ENDPOINT, lane, [7])).size).toBe(0);
  });
  it('uses the supplied lookback for a widened retry', async () => {
    const { client: reader, calls } = client([log()], 100_000n);
    await readDeliveredTxHashes(reader, ENDPOINT, lane, [7], 50_000n);
    expect(calls[0]).toMatchObject({ fromBlock: 50_000n, toBlock: 100_000n });
  });
  it('does not touch the chain when no nonce is wanted', async () => {
    const { client: reader, calls } = client([log()]);
    expect((await readDeliveredTxHashes(reader, ENDPOINT, lane, [])).size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});
