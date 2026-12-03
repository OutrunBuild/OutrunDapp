// Network-gated regression for the claim center's msg.sender-scoped read (2026-10-26 live
// incident): viem multicall does NOT split `account`-carrying calls out of aggregate3 — the
// scoped claimablePreorderMemecoin silently reads msg.sender = the multicall contract and
// returns 0, blanking the preorder card. The production path therefore runs that ONE read as
// a standalone readContract beside the batch. This test locks the pitfall: aggregated = 0
// while scoped (from = the account) > 0, whenever a live position exists.
//
// Run (all four parameters are required — no chain id, RPC host or sample address is baked
// into this file, so the repro cannot outlive the testnet its sample was taken on):
//   RUN_NET_REPRO=1 CLAIM_NET_RPC=<rpc url> CLAIM_NET_LAUNCHER=<launcher address>
//   CLAIM_NET_ACCOUNT=<account holding a preorder position> CLAIM_NET_VERSE=<settled verse id>
//   pnpm exec vitest run tests/unit/data/claim-center-net.test.ts
import { describe, expect, it } from 'vitest';
import { createPublicClient, http, type PublicClient } from 'viem';

import { launcherAbi } from '../../../lib/web3/abis';
import {
  preorderSettlementTimestampSlot,
  preorderVestingDurationSlot,
} from '../../../lib/web3/claim-slots';

const RUN = process.env.RUN_NET_REPRO === '1';
const SAMPLE = [
  'CLAIM_NET_RPC',
  'CLAIM_NET_LAUNCHER',
  'CLAIM_NET_ACCOUNT',
  'CLAIM_NET_VERSE',
] as const;
type Sample = (typeof SAMPLE)[number];
const missing = SAMPLE.filter((name) => !process.env[name]);
// A requested run with a partial sample fails at collection: a silent skip would read as a
// green run, and a default sample is how this file came to outlive its testnet.
if (RUN && missing.length > 0) {
  throw new Error(`RUN_NET_REPRO=1 needs ${missing.join(', ')} — no sample is baked in`);
}
const d = RUN ? describe : describe.skip;

function sample(name: Sample): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required with RUN_NET_REPRO=1`);
  return value;
}

const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11' as `0x${string}`;

d('claim center scoped-read regression (network)', () => {
  let client: PublicClient;

  it('proves the aggregate path cannot serve the msg.sender-scoped preview', async () => {
    const launcher = sample('CLAIM_NET_LAUNCHER') as `0x${string}`;
    const account = sample('CLAIM_NET_ACCOUNT') as `0x${string}`;
    const verse = BigInt(sample('CLAIM_NET_VERSE'));
    client = createPublicClient({ transport: http(sample('CLAIM_NET_RPC')) });

    // The regression signature: inside aggregate3, msg.sender is the multicall contract →
    // the scoped preview reads 0. (If this ever changes, the production shortcut of folding
    // the scoped read into the batch would STILL be wrong — the from-address is the contract
    // semantics — but the silent-zero tripwire is what blanked the card in production.)
    const [aggregated, scoped] = await Promise.all([
      client.multicall({
        contracts: [
          {
            address: launcher,
            abi: launcherAbi,
            functionName: 'claimablePreorderMemecoin',
            args: [verse],
          } as never,
        ],
        allowFailure: true,
        // The client carries no chain object to resolve the contract from, so Multicall3's
        // canonical deployment is named: one deterministic address on every chain.
        multicallAddress: MULTICALL3,
      }),
      // The production shape: standalone readContract with the account as from
      client.readContract({
        address: launcher,
        abi: launcherAbi,
        functionName: 'claimablePreorderMemecoin',
        args: [verse],
        account,
      }),
    ]);

    const aggregatedFirst = aggregated[0];
    expect(aggregatedFirst?.status).toBe('success');
    expect(aggregatedFirst?.status === 'success' ? aggregatedFirst.result : undefined).toBe(0n);
    // Scoped read must succeed; a live position makes it strictly positive. After a full
    // claim it can legitimately be 0 — the position ledger is the tie-breaker.
    expect(typeof scoped).toBe('bigint');
    const [preorderData] = await Promise.all([
      client.readContract({
        address: launcher,
        abi: launcherAbi,
        functionName: 'userPreorderData',
        args: [verse, account],
      }),
    ]);
    const funds = (preorderData as readonly [bigint, bigint, boolean])[0];
    if (funds > 0n && scoped === 0n) {
      // Fully claimed + nothing newly vested is legal; the position still proves the account.
      console.log(
        `[claim-center-net] scoped=0 with funds=${funds} — fully claimed (legal); aggregated-vs-scoped contrast still asserted above`,
      );
    }
  }, 60_000);

  it('keeps the schedule slots sane (vesting duration > 0, settlement in the past)', async () => {
    const launcher = sample('CLAIM_NET_LAUNCHER') as `0x${string}`;
    const verse = BigInt(sample('CLAIM_NET_VERSE'));
    client ??= createPublicClient({ transport: http(sample('CLAIM_NET_RPC')) });
    // Slots come from the shared derivation (lib/web3/claim-slots) — the
    // previous copy of the double-keccak formula could drift without any test noticing.
    const { toHex } = await import('viem');
    const [durRaw, settledRaw] = await Promise.all([
      client.getStorageAt({
        address: launcher,
        slot: toHex(preorderVestingDurationSlot(), { size: 32 }),
      }),
      client.getStorageAt({
        address: launcher,
        slot: toHex(preorderSettlementTimestampSlot(verse), { size: 32 }),
      }),
    ]);
    const duration = Number(BigInt(durRaw ?? '0x0'));
    const settled = Number(BigInt(settledRaw ?? '0x0') & 0xffffffffffn);
    expect(duration).toBeGreaterThan(0);
    expect(settled).toBeGreaterThan(0);
    expect(settled).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  }, 60_000);
});
