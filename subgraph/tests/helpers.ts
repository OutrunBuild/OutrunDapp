// Shared test data for the matchstick suites. The chainId side of every entity id is the CHAIN_ID
// literal under the NETWORK every suite pins, so ids read "11155111-…" exactly like a hub index
// run.
import {
  AccumulateYields,
  DelegateChanged,
  Deposit,
  RedeemRequest,
  Transfer,
  Withdraw,
} from '../generated/templates/MemecoinYieldVault/MemecoinYieldVault';
import {
  DeployGovernorAndIncentivizer,
  DeployYieldVault,
} from '../generated/ProxyDeployer/ProxyDeployer';
import { Verse } from '../generated/schema';
import {
  handleDeployGovernorAndIncentivizer,
  handleDeployYieldVault,
} from '../src/governance-deploy';
import {
  handleVaultAccumulateYields,
  handleVaultDelegateChanged,
  handleVaultDeposit,
  handleVaultRedeemRequest,
  handleVaultTransfer,
  handleVaultWithdraw,
} from '../src/tokens';
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import {
  clearStore,
  dataSourceMock,
  newTypedMockEventWithParams,
} from 'matchstick-as/assembly/index';
import { chainIdInt } from '../src/utils';

export const VEE_ID = BigInt.fromI32(9201);
export const VEE2_ID = BigInt.fromI32(9202);
export const VAULT = Address.fromBytes(
  Bytes.fromHexString('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266'),
);
export const VAULT2 = Address.fromBytes(
  Bytes.fromHexString('0x59b670e9fa9d0a427751af201d676719a970851b'),
);
export const YIELD_SOURCE = Address.fromBytes(
  Bytes.fromHexString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc'),
);
/** DAY0 — aligned to both the hour and the day boundary */
export const DAY0 = BigInt.fromString('1704067200');
export const HOUR = BigInt.fromI32(3600);
export const DAY = BigInt.fromI32(86400);
/** Share price at par (1e18): an empty vault converts everything at (0+V)/(0+V). */
export const PAR = '1000000000000000000';
export const R1 = '1100000000000000000'; // pps 1.10
export const R2 = '1200000000000000000'; // pps 1.20
export const R3 = '1300000000000000000'; // pps 1.30
export const YIELD_AMOUNT = '1000000000000000000';

/** The network every suite runs under, and the chain prefix its rows are keyed by. matchstick
 *  defaults dataSource.network() to "mainnet", which no mapping covers, so the pin is explicit;
 *  the hub's network name is used so ids read like a hub index run. network-mapping.test.ts
 *  pins that this name resolves to CHAIN_ID. */
export const NETWORK = 'sepolia';
export const CHAIN_ID = '11155111';

export function vaultIdOf(vault: Address): string {
  return CHAIN_ID + '-' + vault.toHexString();
}

/** Test-side scoped-id oracle: {chainId}-{scope}-{txHash}-{logIndex}. Keeps the id format pinned
 *  independently of production scopedId. */
export function scopedTestId(scope: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-' +
    scope +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

/** Store reset + network pin — every suite starts each test with it. */
export function begin(): void {
  clearStore();
  dataSourceMock.setNetwork(NETWORK);
}

/** Builds a typed mock event, stamps address/timestamp/logIndex, fires `handler` and returns
 *  the event for the suite's assertions. */
export function fireTypedEvent<T>(
  params: ethereum.EventParam[],
  address: Address,
  at: BigInt,
  logIndex: i32,
  handler: (event: T) => void,
): T {
  const event = newTypedMockEventWithParams<T>(params);
  const e = changetype<ethereum.Event>(event);
  e.address = address;
  e.block.timestamp = at;
  e.logIndex = BigInt.fromI32(logIndex);
  handler(event);
  return event;
}

const DEPLOYER = Address.fromString('0x00000000000000000000000000000000000000d3');
const GOVERNOR = Address.fromString('0x00000000000000000000000000000000000000a1');
const INCENTIVIZER = Address.fromString('0x00000000000000000000000000000000000000a2');

/** Fires DeployGovernorAndIncentivizer for VEE_ID (the shared governance deployment fixture). */
export function deployGovernance(): void {
  const event = newTypedMockEventWithParams<DeployGovernorAndIncentivizer>([
    new ethereum.EventParam('uniqueId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('governor', ethereum.Value.fromAddress(GOVERNOR)),
    new ethereum.EventParam('incentivizer', ethereum.Value.fromAddress(INCENTIVIZER)),
  ]);
  event.address = DEPLOYER;
  event.block.timestamp = DAY0;
  handleDeployGovernorAndIncentivizer(event);
}

export function seedVerse(verseId: BigInt): void {
  const verse = new Verse(CHAIN_ID + '-' + verseId.toString());
  verse.chainId = chainIdInt();
  verse.verseId = verseId;
  verse.name = 'Test';
  verse.symbol = 'TST';
  verse.uAsset = Address.fromBytes(
    Bytes.fromHexString('0x0000000000000000000000000000000000000001'),
  );
  verse.stage = 'locked';
  verse.flashGenesis = false;
  verse.endTime = BigInt.fromI32(0);
  verse.unlockTime = BigInt.fromI32(0);
  // graph entities reject empty arrays — seed one element each
  verse.omnichainIds = [BigInt.fromI32(1)];
  verse.communities = ['test'];
  verse.registeredAtBlock = BigInt.fromI32(0);
  verse.registeredAtTimestamp = BigInt.fromI32(0);
  verse.lastActivityAt = BigInt.fromI32(0);
  verse.registeredTx = Bytes.fromHexString('0x00');
  verse.totalGenesisFunds = BigInt.fromI32(0);
  verse.totalLeveragedInterest = BigInt.fromI32(0);
  verse.totalCreditInterest = BigInt.fromI32(0);
  verse.totalLeveragedDebt = BigInt.fromI32(0);
  verse.totalPreorderFunds = BigInt.fromI32(0);
  verse.participantCount = 0;
  verse.save();
}

/** Builds a typed mock vault event with the suite's block-number rule (at / 2), stamps it, and
 *  fires `handler`. */
function stampAndFire<T>(
  params: ethereum.EventParam[],
  address: Address,
  at: BigInt,
  handler: (event: T) => void,
): void {
  const event = newTypedMockEventWithParams<T>(params);
  const e = changetype<ethereum.Event>(event);
  e.address = address;
  e.block.timestamp = at;
  e.block.number = at.div(BigInt.fromI32(2));
  handler(event);
}

/** Fires DeployYieldVault for `verseId`; the handler creates the Vault hot row and instantiates
 *  the MemecoinYieldVault template (the accrual handler's datasource). */
export function deployVault(verseId: BigInt, vault: Address, at: BigInt): void {
  stampAndFire<DeployYieldVault>(
    [
      new ethereum.EventParam('uniqueId', ethereum.Value.fromUnsignedBigInt(verseId)),
      new ethereum.EventParam('yieldVault', ethereum.Value.fromAddress(vault)),
    ],
    Address.fromBytes(Bytes.fromHexString('0x00000000000000000000000000000000000000d3')),
    at,
    handleDeployYieldVault,
  );
}

/** Fires AccumulateYields on `vault` (post-accrual `rate`, credited `amount`) at timestamp `at`. */
export function accrue(vault: Address, rate: BigInt, amount: BigInt, at: BigInt): void {
  stampAndFire<AccumulateYields>(
    [
      new ethereum.EventParam('yieldSource', ethereum.Value.fromAddress(YIELD_SOURCE)),
      new ethereum.EventParam('yield', ethereum.Value.fromUnsignedBigInt(amount)),
      new ethereum.EventParam('exchangeRate', ethereum.Value.fromUnsignedBigInt(rate)),
    ],
    vault,
    at,
    handleVaultAccumulateYields,
  );
}

/** Bucket id for an accrual at timestamp `at` on `vault` (hour scope). */
export function hourBucketId(vault: Address, at: BigInt): string {
  return vaultIdOf(vault) + '-' + at.div(HOUR).toString();
}

/** Bucket id for an accrual at timestamp `at` on `vault` (day scope). */
export function dayBucketId(vault: Address, at: BigInt): string {
  return vaultIdOf(vault) + '-' + at.div(DAY).toString();
}

// --- Non-accrual vault events: the APR state must be invariant under all of them (share price
// is piecewise constant — deposits and redeem requests mint/burn at the current rate) ---

export function depositEvent(vault: Address, assets: BigInt, shares: BigInt, at: BigInt): void {
  stampAndFire<Deposit>(
    [
      new ethereum.EventParam('sender', ethereum.Value.fromAddress(YIELD_SOURCE)),
      new ethereum.EventParam('owner', ethereum.Value.fromAddress(YIELD_SOURCE)),
      new ethereum.EventParam('assets', ethereum.Value.fromUnsignedBigInt(assets)),
      new ethereum.EventParam('shares', ethereum.Value.fromUnsignedBigInt(shares)),
    ],
    vault,
    at,
    handleVaultDeposit,
  );
}

export function withdrawEvent(vault: Address, assets: BigInt, shares: BigInt, at: BigInt): void {
  stampAndFire<Withdraw>(
    [
      new ethereum.EventParam('sender', ethereum.Value.fromAddress(YIELD_SOURCE)),
      new ethereum.EventParam('receiver', ethereum.Value.fromAddress(YIELD_SOURCE)),
      new ethereum.EventParam('owner', ethereum.Value.fromAddress(YIELD_SOURCE)),
      new ethereum.EventParam('assets', ethereum.Value.fromUnsignedBigInt(assets)),
      new ethereum.EventParam('shares', ethereum.Value.fromUnsignedBigInt(shares)),
    ],
    vault,
    at,
    handleVaultWithdraw,
  );
}

export function redeemRequestEvent(vault: Address, lockedAssets: BigInt, at: BigInt): void {
  stampAndFire<RedeemRequest>(
    [
      new ethereum.EventParam('controller', ethereum.Value.fromAddress(YIELD_SOURCE)),
      new ethereum.EventParam('owner', ethereum.Value.fromAddress(YIELD_SOURCE)),
      new ethereum.EventParam('sender', ethereum.Value.fromAddress(YIELD_SOURCE)),
      new ethereum.EventParam('shares', ethereum.Value.fromUnsignedBigInt(lockedAssets)),
      new ethereum.EventParam('lockedAssets', ethereum.Value.fromUnsignedBigInt(lockedAssets)),
    ],
    vault,
    at,
    handleVaultRedeemRequest,
  );
}

export function delegateEvent(vault: Address, at: BigInt): void {
  delegateChangedEvent(vault, YIELD_SOURCE, VAULT2, VAULT, at);
}

export function delegateChangedEvent(
  vault: Address,
  delegator: Address,
  fromDelegate: Address,
  toDelegate: Address,
  at: BigInt,
): void {
  stampAndFire<DelegateChanged>(
    [
      new ethereum.EventParam('delegator', ethereum.Value.fromAddress(delegator)),
      new ethereum.EventParam('fromDelegate', ethereum.Value.fromAddress(fromDelegate)),
      new ethereum.EventParam('toDelegate', ethereum.Value.fromAddress(toDelegate)),
    ],
    vault,
    at,
    handleVaultDelegateChanged,
  );
}

/** ERC-20 Transfer on the vault: deposit mints (from = zero), withdraw/redeem burns
 *  (to = zero), share transfers move between holders. */
export function transferEvent(
  vault: Address,
  from: Address,
  to: Address,
  value: BigInt,
  at: BigInt,
): void {
  stampAndFire<Transfer>(
    [
      new ethereum.EventParam('from', ethereum.Value.fromAddress(from)),
      new ethereum.EventParam('to', ethereum.Value.fromAddress(to)),
      new ethereum.EventParam('value', ethereum.Value.fromUnsignedBigInt(value)),
    ],
    vault,
    at,
    handleVaultTransfer,
  );
}
