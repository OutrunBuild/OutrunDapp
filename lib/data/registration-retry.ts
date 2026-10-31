'use server';

// OutrunTODO testnet-only (remove before mainnet): owner-as-DVN relay for stuck registration
// packets. Testnet LayerZero DVNs are dormant (AGENTS.md §9.2), so a Launch's packets sit in
// the destination endpoint's queue until this action walks each one through verify →
// commitVerification → lzReceive with the deployer's key; a back-to-hub packet must also carry
// the hub-side fan-out cost as msg.value (re-quoted fresh, +1.1× headroom). On mainnet real
// DVN infrastructure delivers automatically — this module plus the retry entry in the launch
// status dialog must be deleted. Requires RELAY_PRIVATE_KEY (deployer of the testnet OApps) at
// runtime; when absent the action returns null and the UI hides the retry entry.
//
// Exposure guard (the action is reachable by any visitor — the action id ships in the client
// bundle): packets whose sender/receiver are not the Outrun registration OApps are rejected
// before any broadcast, and each source transaction is rate-limited so a visitor cannot loop
// the deployer's gas away.

import { createWalletClient, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { getPublicClient } from '@/lib/web3/public-client';
import { getChainConfig, REGISTRATION_HUB_CHAIN_ID, TESTNET_CHAIN_IDS } from '@/lib/web3/chains';
import {
  buildLzReceiveCalldata,
  decodeRegistrationParam,
  parsePacketsFromReceiptLogs,
} from '@/lib/web3/lz-packet';
import {
  REGISTRATION_VALUE_HEADROOM_DEN,
  REGISTRATION_VALUE_HEADROOM_NUM,
} from '@/lib/web3/registration-message';
import { quoteHubRegistrationFanOutFee } from '@/lib/data/hub-registration-reads';

// LayerZero V2 EndpointV2 is deployed at the same address on every chain.
const ENDPOINT: Hex = '0x6EDCE65403992e310A62460808c4b910D972f10f';

// eid ↔ chainId is derived from the deployment tables (each chain carries its layerZeroEid) —
// one source of truth, so adding a chain never desyncs this map. Built lazily: the deployment
// files are read on first call, not at server-module load.
let eidMap: Record<number, number> | null = null;
function eidToChainId(): Record<number, number> {
  if (eidMap == null) {
    const map: Record<number, number> = {};
    for (const chainId of TESTNET_CHAIN_IDS) {
      const resolved = getChainConfig(chainId);
      if (resolved.status === 'ok') map[resolved.config.layerZeroEid] = chainId;
    }
    eidMap = map;
  }
  return eidMap;
}

// Per-source-transaction cooldown, armed only after a SUCCESSFUL relay: a delivered packet
// replayed through lzReceive is a no-op at the endpoint (nonce already consumed) that still
// burns three broadcasts, so the wasted walk is what needs gating. Failed walks stay retryable
// immediately — the caller may be racing a fixable environment (RPC hiccup, late quote).
const RETRY_COOLDOWN_MS = 60_000;
const lastRelayedAt = new Map<string, number>();

/** The only OApps whose packets this relay will touch: the venues registered in the deployment
 *  tables (center on the hub, registrar on each spoke). Anything else = rejected. */
function registrationOAppAllowlist(): Set<string> {
  const oapps = new Set<string>();
  for (const chainId of Object.values(eidToChainId())) {
    const resolved = getChainConfig(chainId);
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') continue;
    const addresses = resolved.config.contracts.addresses;
    if (addresses.MemeverseRegistrationCenter != null) {
      oapps.add(addresses.MemeverseRegistrationCenter.toLowerCase());
    }
    if (addresses.MemeverseRegistrarOmnichain != null) {
      oapps.add(addresses.MemeverseRegistrarOmnichain.toLowerCase());
    }
  }
  return oapps;
}

const ULN_ABI = [
  {
    name: 'verify',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'packetHeader', type: 'bytes' },
      { name: 'payloadHash', type: 'bytes32' },
      { name: 'confirmations', type: 'uint64' },
    ],
    outputs: [],
  },
  {
    name: 'commitVerification',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'packetHeader', type: 'bytes' },
      { name: 'payloadHash', type: 'bytes32' },
    ],
    outputs: [],
  },
] as const;

const ENDPOINT_ABI = [
  {
    name: 'getReceiveLibrary',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: 'receiver', type: 'address' },
      { name: 'eid', type: 'uint32' },
    ],
    outputs: [
      { name: 'receiveLibrary', type: 'address' },
      { name: 'timeout', type: 'uint64' },
    ],
  },
] as const;

export type RetryDeliveryResult = {
  ok: boolean;
  relayed: number;
  errors: string[];
};

export async function retryStuckRegistrationDelivery(
  sourceChainId: number,
  sourceTxHash: string,
): Promise<RetryDeliveryResult | null> {
  const rawKey = process.env.RELAY_PRIVATE_KEY;
  if (rawKey == null || rawKey === '') return null;
  // A malformed key is treated as "not configured" (the 0x prefix is optional; length is not):
  // throwing here would 500 the action instead of degrading the retry entry gracefully.
  let account: ReturnType<typeof privateKeyToAccount>;
  try {
    account = privateKeyToAccount((rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as Hex);
  } catch {
    return null;
  }

  const cooldownKey = `${sourceChainId}:${sourceTxHash.toLowerCase()}`;
  const lastRelayed = lastRelayedAt.get(cooldownKey);
  if (lastRelayed != null && Date.now() - lastRelayed < RETRY_COOLDOWN_MS) {
    return {
      ok: false,
      relayed: 0,
      errors: ['retry cooldown active — try again in a minute'],
    };
  }

  const sourceClient = getPublicClient(sourceChainId);
  if (sourceClient == null) {
    return { ok: false, relayed: 0, errors: ['source chain RPC unavailable'] };
  }

  let receipt;
  try {
    receipt = await sourceClient.getTransactionReceipt({ hash: sourceTxHash as Hex });
  } catch {
    return { ok: false, relayed: 0, errors: ['source transaction not found'] };
  }
  if (receipt.status !== 'success') {
    return { ok: false, relayed: 0, errors: ['source transaction reverted'] };
  }

  const packets = parsePacketsFromReceiptLogs(receipt.logs);
  if (packets.length === 0) {
    return { ok: false, relayed: 0, errors: ['no LayerZero packet in the source transaction'] };
  }

  const oapps = registrationOAppAllowlist();
  const errors: string[] = [];
  let relayed = 0;

  for (const packet of packets) {
    // Only the Outrun registration OApps' packets are relayed — a visitor-supplied hash must
    // not turn this endpoint into a free DVN/executor for arbitrary LayerZero traffic.
    const senderAddress = `0x${packet.sender.replace(/^0x/, '').slice(-40)}`.toLowerCase();
    const receiver = packet.receiver.toLowerCase();
    if (!oapps.has(senderAddress) || !oapps.has(receiver)) {
      errors.push(
        `packet ${packet.nonce} → ${packet.dstEid}: sender/receiver is not an Outrun registration OApp`,
      );
      continue;
    }

    const dstChainId = eidToChainId()[packet.dstEid];
    if (dstChainId == null) {
      errors.push(`unsupported destination eid ${packet.dstEid}`);
      continue;
    }
    const dstClient = getPublicClient(dstChainId);
    const resolved = getChainConfig(dstChainId);
    if (dstClient == null || resolved.status !== 'ok' || !resolved.config.rpc) {
      errors.push(`destination chain ${dstChainId} RPC unavailable`);
      continue;
    }

    const wallet = createWalletClient({
      account,
      chain: resolved.config.viemChain,
      transport: http(resolved.config.rpc.primary),
    });

    try {
      // The receive library is OApp- and route-specific — resolved per packet, never hardcoded.
      const [library] = await dstClient.readContract({
        address: ENDPOINT,
        abi: ENDPOINT_ABI,
        functionName: 'getReceiveLibrary',
        args: [packet.receiver, packet.srcEid],
      });
      if (library === '0x0000000000000000000000000000000000000000') {
        // No receive library (or the default-library fallback window) means this route was
        // never configured — the relay walk cannot succeed and would only burn gas.
        throw new Error(
          `no receive library configured for ${packet.receiver} @ srcEid ${packet.srcEid}`,
        );
      }

      // 1/3 verify — the testnet owner doubles as the required DVN; 5 confirmations is the
      // value the shell relay was validated with.
      await wallet.writeContract({
        address: library,
        abi: ULN_ABI,
        functionName: 'verify',
        args: [packet.header, packet.payloadHash, 5n],
      });

      // 2/3 commitVerification
      await wallet.writeContract({
        address: library,
        abi: ULN_ABI,
        functionName: 'commitVerification',
        args: [packet.header, packet.payloadHash],
      });

      // 3/3 lzReceive. A packet landing back on the hub must carry the hub-side fan-out cost
      // as msg.value (re-quoted fresh off the packet's own payload, same 1.1× headroom); the
      // hub→spoke legs need no value.
      let value: bigint = 0n;
      if (dstChainId === REGISTRATION_HUB_CHAIN_ID) {
        const param = decodeRegistrationParam(packet.message);
        const hubFee = await quoteHubRegistrationFanOutFee({
          name: param.name,
          symbol: param.symbol,
          uri: param.uri,
          desc: param.desc,
          communities: param.communities,
          omnichainIds: param.omnichainIds,
          uAsset: param.uAsset,
          flashGenesis: param.flashGenesis,
        });
        if (hubFee == null) throw new Error('hub fan-out quote unavailable');
        value =
          (BigInt(hubFee) * REGISTRATION_VALUE_HEADROOM_NUM) / REGISTRATION_VALUE_HEADROOM_DEN;
      }

      const hash = await wallet.sendTransaction({
        to: ENDPOINT,
        data: buildLzReceiveCalldata(packet),
        value,
      });
      await dstClient.waitForTransactionReceipt({ hash });

      relayed += 1;
    } catch (error) {
      errors.push(`packet ${packet.nonce} → ${packet.dstEid}: ${String(error).slice(0, 160)}`);
    }
  }

  // Arm the cooldown only when the walk actually delivered something — a failed walk must stay
  // immediately retryable, and a delivered one must not be replayed into wasted broadcasts.
  if (relayed > 0) lastRelayedAt.set(cooldownKey, Date.now());

  return { ok: errors.length === 0, relayed, errors };
}
