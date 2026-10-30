// Current-state mirror of the CDP position table (OutrunStakingPosition family): the discovery
// index the portfolio's position view queries by owner. The contract has no per-owner position
// index, so "which ids belong to this wallet" is only answerable from events — this entity
// mirrors the OPEN side (stake / stake-for-genesis). Redeem events deliberately do NOT touch
// the row: Redeem emits for partial redeems too (redeem() branches on syRedeemed == syStaked)
// while only a full redeem deletes the on-chain position, and the StakeForGenesis event carries
// no amountInSY to track partial exhaustion — closing on any redeem would permanently hide
// still-open, debt-accruing positions from the owner query (ids are never reused). Instead the
// index lists lifetime positions and the client's RPC verify leg (positions(id) owner-filtered)
// drops the deleted ones — a dead id costs one verify call slot, bounded by the query page.
import { BigInt, Bytes } from '@graphprotocol/graph-ts';
import { CdpPosition } from '../generated/schema';
import { chainIdInt } from './utils';

export function openCdpPosition(sp: Bytes, positionId: BigInt, owner: Bytes, timestamp: BigInt): void {
  const id = chainIdInt().toString() + '-cdp-' + sp.toHexString() + '-' + positionId.toString();
  let row = CdpPosition.load(id);
  if (row == null) row = new CdpPosition(id);
  row.chainId = chainIdInt();
  row.sp = sp;
  row.positionId = positionId;
  row.owner = owner;
  row.openedAt = timestamp;
  row.save();
}
