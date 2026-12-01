// Settlement-deployed governance contracts. The launcher's RegisterMemeverse event fires at
// REGISTRATION, when vault/governor/incentivizer are still zeros (they deploy at settlement,
// governance chain only); ChangeStage carries no addresses — so the Verse row kept registration
// zeros forever. The proxy deployer emits the real addresses when it actually deploys, which is
// where this mapping rewrites the row and attaches the vault/governor/incentivizer templates to
// the real contracts (the registration-time zero addresses index nothing).
import { BigInt } from '@graphprotocol/graph-ts';
import { DeployGovernorAndIncentivizer, DeployYieldVault } from '../generated/ProxyDeployer/ProxyDeployer';
import { GovernorDeployment, Verse, Vault } from '../generated/schema';
import {
  GovernanceCycleIncentivizer as GovernanceCycleIncentivizerTemplate,
  MemecoinDaoGovernor as MemecoinDaoGovernorTemplate,
  MemecoinYieldVault as MemecoinYieldVaultTemplate,
} from '../generated/templates';
import { chainId, chainIdInt, eventSeq, ratePar } from './utils';

export function handleDeployYieldVault(event: DeployYieldVault): void {
  const verse = Verse.load(chainId() + '-' + event.params.uniqueId.toString());
  if (verse === null) return;
  verse.yieldVault = event.params.yieldVault;
  verse.save();
  // APR precompute hot row: the accrual handler folds every AccumulateYields into it, so the
  // realized-return windows read one entity by id instead of scanning the activity log.
  const vault = new Vault(chainId() + '-' + event.params.yieldVault.toHexString());
  vault.chainId = chainIdInt();
  vault.vault = event.params.yieldVault;
  vault.deployedAt = event.block.timestamp;
  // Pre-first-accrual semantics: the share price is exactly par and the front end's quiet-window
  // rule keys off lastRateAt (≤ now − W → 0.00%), so the anchor must be the deploy time.
  vault.lastRate = ratePar();
  vault.lastRateAt = event.block.timestamp;
  vault.totalAccrued = BigInt.fromI32(0);
  // Window samples start at par: before the first accrual the share price is exactly 1.
  vault.startRate7d = ratePar();
  vault.startRate14d = ratePar();
  vault.startRate30d = ratePar();
  vault.save();
  MemecoinYieldVaultTemplate.create(event.params.yieldVault);
}

export function handleDeployGovernorAndIncentivizer(event: DeployGovernorAndIncentivizer): void {
  const verse = Verse.load(chainId() + '-' + event.params.uniqueId.toString());
  if (verse === null) return;
  verse.governor = event.params.governor;
  verse.incentivizer = event.params.incentivizer;
  verse.save();
  // Reverse map for the Incentivizer's treasury events: they carry the
  // incentivizer address but no verse id, and this is the only event that
  // pairs the two.
  const deployment = new GovernorDeployment(
    chainId() + '-' + event.params.incentivizer.toHexString(),
  );
  deployment.chainId = chainIdInt();
  deployment.verseId = event.params.uniqueId;
  deployment.governor = event.params.governor;
  deployment.incentivizer = event.params.incentivizer;
  deployment.seq = eventSeq(event);
  deployment.blockTimestamp = event.block.timestamp;
  deployment.tx = event.transaction.hash;
  deployment.save();
  MemecoinDaoGovernorTemplate.create(event.params.governor);
  GovernanceCycleIncentivizerTemplate.create(event.params.incentivizer);
}
