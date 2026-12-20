// viem adapter for the RpcPort seam: public client (fallback transport + multicall batch) behind
// the narrow read-side interface the repository consumes. All reverts surface as thrown errors on
// call/multicall (the repository maps them to rpc-error); probe() converts them to structured
// probe results instead.
//
// Every read goes through `client.readContract` so viem's `batch.multicall` scheduler can fold
// independent same-chain reads issued in the same round (across call/multicall/probe and direct
// readContract callers on the same PublicClient) into one aggregate3 request. The outer multicall
// payload still keeps each inner call's own success flag, so one reverting leg does not fail the
// others; `multicall` itself keeps its all-or-nothing (`allowFailure: false`) contract, and
// account-bearing reads stay standalone because viem refuses to fold messages that carry `from`
// into aggregate3 (msg.sender must remain the scoped account, not the multicall contract).
import type { PublicClient } from 'viem';
import { ContractFunctionExecutionError } from 'viem';
import type { ContractCallSpec, ContractLogSpec, ReceiptView, RpcPort } from './rpc-port';

const asAddress = (a: string) => a as `0x${string}`;

/** Multicall chunk bound: keeps each batched eth_call bounded (§9.1 bounded multicall) */
const MULTICALL_CHUNK = 50;

export function createViemRpcPort(client: PublicClient): RpcPort {
  const toArgs = (spec: ContractCallSpec) =>
    'args' in spec && spec.args ? { args: spec.args as unknown[] } : {};
  const readOne = async (spec: ContractCallSpec) =>
    client.readContract({
      address: asAddress(spec.address),
      abi: spec.abi,
      functionName: spec.functionName,
      ...toArgs(spec),
      ...(spec.account ? { account: asAddress(spec.account) } : {}),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

  return {
    call: readOne,
    async multicall(specs) {
      const out: unknown[] = [];
      for (let i = 0; i < specs.length; i += MULTICALL_CHUNK) {
        const chunk = specs.slice(i, i + MULTICALL_CHUNK);
        // Promise.all preserves batch order; viem batches every readContract in this chunk into
        // the same aggregate3 round as any concurrent readContract call on this client. A failed
        // inner call rejects the chunk (matching allowFailure: false), leaving other callers'
        // independent readContract promises untouched.
        const res = await Promise.all(chunk.map((spec) => readOne(spec)));
        out.push(...res);
      }
      return out;
    },
    async probe(spec) {
      try {
        const data = await readOne(spec);
        return { ok: true, data };
      } catch (e) {
        if (e instanceof ContractFunctionExecutionError) {
          const revert = (e as { revert?: { errorName?: string; args?: unknown[] } }).revert;
          const name = revert?.errorName ?? revert?.args?.[0];
          return { ok: false, reason: String(name ?? e.shortMessage ?? e.message) };
        }
        return { ok: false, reason: e instanceof Error ? e.message : String(e) };
      }
    },
    getBalance: (address) => client.getBalance({ address: asAddress(address) }),
    getCode: async (address) => (await client.getCode({ address: asAddress(address) })) ?? '0x',
    getTransactionCount: async (address) =>
      Number(await client.getTransactionCount({ address: asAddress(address) })),
    getBlockNumber: async () => Number(await client.getBlockNumber()),
    async getTransactionReceipt(hash) {
      const r = await client.getTransactionReceipt({ hash: asAddress(hash) });
      const view: ReceiptView = {
        status: r.status === 'success' ? 'success' : 'reverted',
        blockNumber: Number(r.blockNumber),
        gasUsed: r.gasUsed,
        from: r.from,
        to: r.to ?? null,
      };
      return view;
    },
    async getLogs(spec: ContractLogSpec) {
      const logs = await client.getLogs({
        address: asAddress(spec.address),
        abi: spec.abi,
        eventName: spec.eventName,
        ...(spec.args ? { args: spec.args } : {}),
        fromBlock: spec.fromBlock ?? 0n,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
      return logs.map(
        (log: { blockNumber: bigint; args?: Record<string, unknown> | undefined }) => ({
          blockNumber: Number(log.blockNumber),
          args: (log.args ?? {}) as Record<string, unknown>,
        }),
      );
    },
    getBlockTimestamp: async (blockNumber: number) =>
      (await client.getBlock({ blockNumber: BigInt(blockNumber) })).timestamp,
  };
}
