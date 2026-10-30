// Registration fan-out message pre-encoding, shared by the client quote (hub quoteSend, via the
// wallet provider) and the server quote (hub quoteSend for the spoke-origin value leg, via the
// server RPC). The hub re-wraps the request into a MemeverseParam with hub-derived uniqueId/
// endTime/unlockTime (MemeverseRegistrationCenterUpgradeable.sol:194-207); those are fixed-width
// ABI slots, so zero placeholders here keep the payload byte-length identical to the real
// message — and the LayerZero native fee, which prices payload length, quotes true.
import { encodeAbiParameters, type AbiParameter, type Hex } from 'viem';

// Native-drop headroom over the quoted hub fan-out fee: the hub re-quotes FRESH when the packet
// arrives (registration() requires msg.value >= that total), so an exact value underquotes
// whenever LayerZero prices moved during delivery and sticks the packet with the fee burned;
// overage only settles as center dust (owner-swept). Live-tested 2026-10-30 on testnet: delivery
// with the headroomed drop lands (EXP1), delivery without value reverts InsufficientLzFee (EXP2) —
// the drop MUST ride as the lzReceive msg.value. Magnitude: the same-shape quoteSend sampled 8×
// across a 2.5-minute window drifted 1.0001× (0.01%), so 1.1× leaves a ~1000× margin over the
// observed minute-scale drift while paying less dust than the earlier 1.2×. Re-calibrate from
// real drift statistics before mainnet (the launch status dialog's retry entry covers the
// failure path when the margin is exceeded anyway). Single source for the form's drop and the
// retry action's re-quote — keep one magnitude, not two.
export const REGISTRATION_VALUE_HEADROOM_NUM = 11n;
export const REGISTRATION_VALUE_HEADROOM_DEN = 10n;

const memeverseParamComponents: readonly AbiParameter[] = [
  { type: 'string' },
  { type: 'string' },
  { type: 'string' },
  { type: 'string' },
  { type: 'string[]' },
  { type: 'uint256' }, // uniqueId (hub-derived)
  { type: 'uint64' }, // endTime (hub-derived)
  { type: 'uint64' }, // unlockTime (hub-derived)
  { type: 'uint32[]' },
  { type: 'address' },
  { type: 'bool' },
];

/** The registration identity every quote path prices: name/symbol/uri/desc/communities are the
 *  payload's variable bytes, omnichainIds decide the fan-out leg count, uAsset/flashGenesis are
 *  fixed-width riders. durationDays is NOT part of it — the hub derives endTime itself. */
export type RegistrationQuoteShape = {
  name: string;
  symbol: string;
  uri: string;
  desc: string;
  communities: readonly string[];
  omnichainIds: readonly number[];
  uAsset: Hex;
  flashGenesis: boolean;
};

/** ABI bytes of the hub's outbound MemeverseParam message for this shape (zero placeholders in
 *  the hub-derived slots). */
export function encodeRegistrationFanOutMessage(shape: RegistrationQuoteShape): Hex {
  return encodeAbiParameters(
    [{ type: 'tuple', components: [...memeverseParamComponents] }],
    [
      [
        shape.name,
        shape.symbol,
        shape.uri,
        shape.desc,
        [...shape.communities],
        0n,
        0n,
        0n,
        [...shape.omnichainIds],
        shape.uAsset,
        shape.flashGenesis,
      ],
    ],
  );
}
