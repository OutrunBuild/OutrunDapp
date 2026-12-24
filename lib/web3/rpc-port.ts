// Narrow read-side RPC surface the data repository depends on. This is the interface-level mock
// point (architecture.md §11.1): unit tests stub this port, never the domain mapping rules on top
// of it. viem's PublicClient is adapted to it in viem-rpc-port.ts.
import type { Abi } from 'viem';

export type ContractCallSpec = {
  address: string;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
  /** from-address for eth_call (needed by functions that read msg.sender, e.g. claimablePreorderMemecoin) */
  account?: string;
};

export type ReceiptView = {
  status: 'success' | 'reverted';
  blockNumber: number;
  gasUsed: bigint;
  from: string;
  to: null | string;
};

/** Topic-filtered event-log read through the ABI decoder (eth_getLogs). Only decoded logs come
 * back — block timestamps need the separate getBlockTimestamp read. */
export type ContractLogSpec = {
  address: string;
  abi: Abi;
  eventName: string;
  /** Indexed-arg topic filter; omitted args match anything */
  args?: Record<string, unknown>;
  /** Default 0n (chain start) — a provider's range cap surfaces as a thrown error */
  fromBlock?: bigint;
};

export type ContractLogView = { blockNumber: number; args: Record<string, unknown> };

export type ProbeResult = { ok: true; data: unknown } | { ok: false; reason: string };

export type MulticallSettledResult =
  { status: 'fulfilled'; value: unknown } | { status: 'rejected'; reason: unknown };

export interface RpcPort {
  /** Single eth_call contract read */
  call(spec: ContractCallSpec): Promise<unknown>;
  /** Bounded multicall: one batched eth_call per chunk (order-preserving) */
  multicall(specs: readonly ContractCallSpec[]): Promise<unknown[]>;
  /** Bounded multicall with per-call isolation (one reverting call does not fail the batch) */
  multicallSettled?(specs: readonly ContractCallSpec[]): Promise<MulticallSettledResult[]>;
  /** eth_call probe of a state-mutating entry: ok=true means the call would succeed at head state */
  probe(spec: ContractCallSpec): Promise<ProbeResult>;
  getBalance(address: string): Promise<bigint>;
  /** eth_getCode: '0x' for a plain EOA, 0xef0100… for an EIP-7702 delegation */
  getCode(address: string): Promise<string>;
  getTransactionCount(address: string): Promise<number>;
  getBlockNumber(): Promise<number>;
  getTransactionReceipt(hash: string): Promise<ReceiptView | null>;
  /** ABI-decoded topic-filtered event logs (see ContractLogSpec) */
  getLogs(spec: ContractLogSpec): Promise<ContractLogView[]>;
  /** Header timestamp of one block — event logs carry no timestamps of their own */
  getBlockTimestamp(blockNumber: number): Promise<bigint>;
}
