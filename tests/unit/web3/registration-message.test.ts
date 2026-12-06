// The hub's outbound MemeverseParam is encoded here rather than by the contract, and the LayerZero
// fee prices the payload's byte length — a slot or shape drift silently underquotes and sticks the
// packet. The fence decodes with the frozen registrar ABI's struct, an independent copy of the
// shape; decoding with the encoder's own component list would assert nothing.
import { describe, expect, it } from 'vitest';
import {
  decodeAbiParameters,
  encodeAbiParameters,
  getAbiItem,
  type AbiParameter,
  type Hex,
} from 'viem';

import { registrarOmnichainAbi } from '../../../lib/web3/abis';
import {
  encodeRegistrationFanOutMessage,
  type RegistrationQuoteShape,
} from '../../../lib/web3/registration-message';

/** `registerMemeverseFromLz(struct IMemeverseRegistrar.MemeverseParam)` — the hub's inbound
 *  parameter, i.e. exactly the payload this encoder writes. */
function hubParamInput(): AbiParameter {
  const entry = getAbiItem({ abi: registrarOmnichainAbi, name: 'registerMemeverseFromLz' });
  const input = entry?.type === 'function' ? entry.inputs[0] : undefined;
  if (input == null) {
    throw new Error('frozen registrar ABI no longer declares registerMemeverseFromLz(param)');
  }
  return input;
}

/** viem decodes a tuple whose components are named into a named object. */
type HubParam = {
  name: string;
  symbol: string;
  uri: string;
  desc: string;
  communities: readonly string[];
  uniqueId: bigint;
  endTime: bigint;
  unlockTime: bigint;
  omnichainIds: readonly number[];
  uAsset: string;
  flashGenesis: boolean;
};

function decodeHubParam(message: Hex): HubParam {
  const [param] = decodeAbiParameters([hubParamInput()], message);
  return param as HubParam;
}

const SHAPE: RegistrationQuoteShape = {
  name: 'Moon Verse',
  symbol: 'MOON',
  uri: 'urn:outrun:verse:MOON',
  desc: 'probe',
  communities: ['https://x.com/moon', 'https://t.me/moon'],
  omnichainIds: [421614, 84532],
  uAsset: '0x1D8A1DD4622b63F3A4b28556C4f0d100c6899134',
  flashGenesis: true,
};

describe('encodeRegistrationFanOutMessage', () => {
  it('writes the hub MemeverseParam field for field, with the hub-derived slots zeroed', () => {
    const param = decodeHubParam(encodeRegistrationFanOutMessage(SHAPE));

    expect(param.name).toBe(SHAPE.name);
    expect(param.symbol).toBe(SHAPE.symbol);
    expect(param.uri).toBe(SHAPE.uri);
    expect(param.desc).toBe(SHAPE.desc);
    expect(param.communities).toEqual([...SHAPE.communities]);
    // The hub derives these three, so the quote carries zero placeholders: fixed-width slots, so
    // the byte length (what the fee prices) is identical to the real message's.
    expect(param.uniqueId).toBe(0n);
    expect(param.endTime).toBe(0n);
    expect(param.unlockTime).toBe(0n);
    expect(param.omnichainIds).toEqual([...SHAPE.omnichainIds]);
    expect(param.uAsset.toLowerCase()).toBe(SHAPE.uAsset.toLowerCase());
    expect(param.flashGenesis).toBe(SHAPE.flashGenesis);
  });

  it('keeps the byte length independent of the hub-derived values', () => {
    const placeholders = encodeRegistrationFanOutMessage(SHAPE);
    const filled = encodeAbiParameters(
      [hubParamInput()],
      [
        [
          SHAPE.name,
          SHAPE.symbol,
          SHAPE.uri,
          SHAPE.desc,
          [...SHAPE.communities],
          42n,
          1_700_000_000n,
          1_700_000_001n,
          [...SHAPE.omnichainIds],
          SHAPE.uAsset,
          SHAPE.flashGenesis,
        ],
      ],
    );

    expect(placeholders.length).toBe(filled.length);
  });
});
