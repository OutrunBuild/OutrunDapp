// Tiered referral registry history (MemeverseReferralRegistryUpgradeable).
import { Address } from '@graphprotocol/graph-ts';
import {
  RefereeActive,
  RefereeDiscountApplied,
  RefereeFirstTrade,
  ReferralBound,
  ReferralRebateAccrued,
  ReferralRebateClaimed,
  ReferrerSplitUpdated,
  ReferrerTierChanged,
} from '../generated/ReferralRegistry/ReferralRegistry';
import {
  ReferralActivity,
  ReferralBinding,
  ReferralDiscount,
  ReferralRebate,
  ReferralSplitUpdate,
  ReferralTierChange,
} from '../generated/schema';
import { chainId, chainIdInt, scopedId } from './utils';

export function handleReferralBound(event: ReferralBound): void {
  const id = chainId() + '-' + event.params.referee.toHexString();
  let b = ReferralBinding.load(id);
  if (b === null) {
    b = new ReferralBinding(id);
    b.chainId = chainIdInt();
    b.referee = event.params.referee;
    b.firstTradeAt = null;
  }
  b.referrer = event.params.referrer;
  b.boundAt = event.params.boundAt;
  b.tx = event.transaction.hash;
  b.save();
}

export function handleRefereeFirstTrade(event: RefereeFirstTrade): void {
  const id = chainId() + '-' + event.params.referee.toHexString();
  let b = ReferralBinding.load(id);
  if (b === null) {
    if (event.params.referrer.equals(Address.zero())) return;
    b = new ReferralBinding(id);
    b.chainId = chainIdInt();
    b.referee = event.params.referee;
    b.referrer = event.params.referrer;
    b.boundAt = event.params.firstTradeAt;
    b.tx = event.transaction.hash;
  }
  b.firstTradeAt = event.params.firstTradeAt;
  b.save();
}

export function handleReferralRebateAccrued(event: ReferralRebateAccrued): void {
  const e = new ReferralRebate(scopedId('rebate-accrued', event));
  e.chainId = chainIdInt();
  e.kind = 'accrued';
  e.referrer = event.params.referrer;
  e.referee = event.params.referee;
  e.recipient = null;
  e.currency = event.params.currency;
  e.amount = event.params.amount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleReferralRebateClaimed(event: ReferralRebateClaimed): void {
  const e = new ReferralRebate(scopedId('rebate-claimed', event));
  e.chainId = chainIdInt();
  e.kind = 'claimed';
  e.referrer = event.params.referrer;
  e.referee = null;
  e.recipient = event.params.recipient;
  e.currency = event.params.currency;
  e.amount = event.params.amount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleRefereeDiscountApplied(event: RefereeDiscountApplied): void {
  const e = new ReferralDiscount(scopedId('discount', event));
  e.chainId = chainIdInt();
  e.referee = event.params.referee;
  e.referrer = event.params.referrer;
  e.currency = event.params.currency;
  e.amount = event.params.amount;
  e.tier = event.params.tier;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleRefereeActive(event: RefereeActive): void {
  const id =
    chainId() +
    '-active-' +
    event.params.epoch.toString() +
    '-' +
    event.params.referee.toHexString();
  const e = new ReferralActivity(id);
  e.chainId = chainIdInt();
  e.referee = event.params.referee;
  e.referrer = event.params.referrer;
  e.epoch = event.params.epoch;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleReferrerTierChanged(event: ReferrerTierChanged): void {
  const e = new ReferralTierChange(scopedId('tier', event));
  e.chainId = chainIdInt();
  e.referrer = event.params.referrer;
  e.oldTier = event.params.oldTier;
  e.newTier = event.params.newTier;
  e.epoch = event.params.epoch;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleReferrerSplitUpdated(event: ReferrerSplitUpdated): void {
  const e = new ReferralSplitUpdate(scopedId('split', event));
  e.chainId = chainIdInt();
  e.referrer = event.params.referrer;
  e.oldDiscountBps = event.params.oldDiscountBps;
  e.newDiscountBps = event.params.newDiscountBps;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}
