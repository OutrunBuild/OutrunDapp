// Standard Bridge transfer fixtures: a source-chain receipt (one PacketSent + one burn leg) and
// the send shape a BridgeDialog hands over. Arbitrum Sepolia -> Base Sepolia; UAsset.UETH has the
// same address on all three testnets (deployments/testnet/*.json), so the fixture doubles as the
// destination OApp identity.
import { encodeAbiParameters, encodeEventTopics, type Hex } from 'viem';

import { erc20ReadAbi } from '../../lib/web3/abis';
import type { BridgeTransferView } from '../../components/global/cross-chain-transfers';
import {
  buildBridgeTransferRecord,
  type BridgeTransferDraft,
  type BridgeTransferRecord,
} from '../../lib/web3/cross-chain-transfer-journal';
import type { ReceiptLogView } from '../../lib/web3/transfer-receipt';
import { buildPacketLog } from './lz-packet-fixture';

// Anvil account 0, lowercase (the well-known dev key's address).
export const ACCOUNT = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
export const SRC_TX_HASH = `0x1234${'00'.repeat(28)}abcd` as Hex;
export const SRC_CHAIN_ID = 421614;
export const DST_CHAIN_ID = 84532;
export const SRC_EID = 40231;
export const DST_EID = 40245;
export const UASSET_UETH = '0x63fe838ec38aae56006748356b6406f7fc2811a2';
export const NOW = 1_800_000_000_000;
export const AMOUNT_LD = 10n ** 18n;

const ZERO = '0x0000000000000000000000000000000000000000';
const BURN_LOG: ReceiptLogView = {
  address: UASSET_UETH,
  topics: encodeEventTopics({
    abi: erc20ReadAbi,
    eventName: 'Transfer',
    args: { from: ACCOUNT, to: ZERO, value: AMOUNT_LD },
  }) as unknown as [Hex, ...Hex[]],
  data: encodeAbiParameters([{ type: 'uint256' }], [AMOUNT_LD]),
};

/** Source-chain success receipt: one PacketSent (nonce 7) + one burn leg. */
export const RECEIPT_LOGS: readonly ReceiptLogView[] = [
  {
    address: UASSET_UETH,
    ...buildPacketLog({
      nonce: 7,
      srcEid: SRC_EID,
      dstEid: DST_EID,
      sender: UASSET_UETH,
      receiver: UASSET_UETH,
      message: '0x',
    }).log,
  },
  BURN_LOG,
];

/** The send shape a BridgeDialog hands over; `bridgeRecord()` builds the stored record from it. */
export function bridgeDraft(over: Partial<BridgeTransferDraft> = {}): BridgeTransferDraft {
  return {
    srcTxHash: SRC_TX_HASH,
    account: ACCOUNT,
    srcChainId: SRC_CHAIN_ID,
    dstChainId: DST_CHAIN_ID,
    dstEid: DST_EID,
    token: UASSET_UETH,
    symbol: 'UETH',
    tokenKind: 'uasset',
    typedAmountLD: AMOUNT_LD,
    decimals: 18,
    receiptLogs: RECEIPT_LOGS,
    now: NOW,
    ...over,
  };
}

export function bridgeRecord(over: Partial<BridgeTransferDraft> = {}): BridgeTransferRecord {
  return buildBridgeTransferRecord(bridgeDraft(over));
}

export function transferView(
  phase: BridgeTransferView['phase'] = 'transit',
  over: Partial<BridgeTransferDraft> = {},
): BridgeTransferView {
  return { ...bridgeRecord(over), phase, sentAgoMs: 65_000 } as BridgeTransferView;
}

export function arrivedView(): BridgeTransferView {
  return {
    ...bridgeRecord(),
    state: 'arrived',
    arrivedAt: NOW,
    phase: 'arrived',
    sentAgoMs: 1_000,
  };
}
