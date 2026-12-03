// Registration-hub mapping (MemeverseRegistrationCenter on the Ethereum Sepolia hub — the only
// source that exists on the hub manifest alone). The symbol record is keyed {chainId}-{uniqueId}
// and carries the numeric chainId, so this suite also pins that the hub's network name resolves
// to 11155111: an unmapped name would key the row "sepolia-…" with chainId 0.
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import { Registration } from '../generated/RegistrationCenter/RegistrationCenter';
import { SymbolRegistration } from '../generated/schema';
import { handleRegistration } from '../src/registration';
import { CHAIN_ID, begin } from './helpers';

const REGISTRATION_CENTER = Address.fromString('0x00000000000000000000000000000000000000c1');
const UASSET = Address.fromString('0x0000000000000000000000000000000000000001');
const UNIQUE_ID = BigInt.fromI32(9201);
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');

function register(): void {
  // struct field order per the RegistrationCenter ABI
  const param = changetype<ethereum.Tuple>([
    ethereum.Value.fromString('Test'),
    ethereum.Value.fromString('TST'),
    ethereum.Value.fromString('ipfs://test'),
    ethereum.Value.fromString('a test verse'),
    ethereum.Value.fromStringArray(['test', 'meme']),
    ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(30)), // durationDays
    ethereum.Value.fromUnsignedBigIntArray([BigInt.fromI32(421614), BigInt.fromI32(84532)]), // omnichainIds
    ethereum.Value.fromAddress(UASSET),
    ethereum.Value.fromBoolean(false),
  ]);
  const event = newTypedMockEventWithParams<Registration>([
    new ethereum.EventParam('uniqueId', ethereum.Value.fromUnsignedBigInt(UNIQUE_ID)),
    new ethereum.EventParam('param', ethereum.Value.fromTuple(param)),
  ]);
  event.address = REGISTRATION_CENTER;
  event.block.timestamp = DAY0;
  handleRegistration(event);
}

function rowId(): string {
  return CHAIN_ID + '-' + UNIQUE_ID.toString();
}

test('a hub registration stores the symbol record keyed by chainId and unique id', () => {
  begin();
  register();
  assert.fieldEquals('SymbolRegistration', rowId(), 'chainId', CHAIN_ID);
  assert.fieldEquals('SymbolRegistration', rowId(), 'uniqueId', UNIQUE_ID.toString());
  assert.fieldEquals('SymbolRegistration', rowId(), 'name', 'Test');
  assert.fieldEquals('SymbolRegistration', rowId(), 'symbol', 'TST');
  assert.fieldEquals('SymbolRegistration', rowId(), 'uri', 'ipfs://test');
  assert.fieldEquals('SymbolRegistration', rowId(), 'description', 'a test verse');
  assert.fieldEquals('SymbolRegistration', rowId(), 'durationDays', '30');
  assert.fieldEquals('SymbolRegistration', rowId(), 'uAsset', UASSET.toHexString());
  assert.fieldEquals('SymbolRegistration', rowId(), 'blockTimestamp', DAY0.toString());
  assert.entityCount('SymbolRegistration', 1);
});

test('the registration carries its community tags and target chain ids', () => {
  begin();
  register();
  const row = SymbolRegistration.load(rowId());
  assert.assertTrue(row != null);
  assert.assertTrue(row!.communities.length == 2);
  assert.stringEquals(row!.communities[0], 'test');
  assert.assertTrue(row!.omnichainIds.length == 2);
  assert.assertTrue(row!.omnichainIds[1].equals(BigInt.fromI32(84532)));
});
