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
import { ContractFunctionExecutionError, ContractFunctionRevertedError } from 'viem';
import type {
  ContractCallSpec,
  ContractLogSpec,
  MulticallSettledResult,
  ReceiptView,
  RpcPort,
} from './rpc-port';

const asAddress = (a: string) => a as `0x${string}`;

/** Multicall chunk bound: keeps each batched eth_call bounded (§9.1 bounded multicall) */
const MULTICALL_CHUNK = 50;
const MULTICALL_CONCURRENCY = 4;

async function runChunked<T>(
  specs: readonly ContractCallSpec[],
  runChunk: (chunk: readonly ContractCallSpec[]) => Promise<T[]>,
): Promise<T[]> {
  if (specs.length === 0) return [];
  const chunks: Array<readonly ContractCallSpec[]> = [];
  for (let i = 0; i < specs.length; i += MULTICALL_CHUNK) {
    chunks.push(specs.slice(i, i + MULTICALL_CHUNK));
  }
  const results = new Array<T[]>(chunks.length);
  let nextIndex = 0;
  let stopped = false;
  const workerCount = Math.min(MULTICALL_CONCURRENCY, chunks.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!stopped && nextIndex < chunks.length) {
        const current = nextIndex;
        nextIndex += 1;
        try {
          results[current] = await runChunk(chunks[current]!);
        } catch (error) {
          stopped = true;
          throw error;
        }
      }
    }),
  );
  return results.flat();
}

/** Most specific revert reason from a viem contract-call error: viem decodes `revert(string)`
 *  and Panic into cause.reason and custom errors into cause.data.errorName/args. Transports may
 *  nest causes, so walk the chain with a cycle guard and a depth bound. */
function revertReasonFromError(error: ContractFunctionExecutionError): string {
  let current: unknown = error;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 10; depth += 1) {
    if (current instanceof ContractFunctionRevertedError) {
      const decoded = current.reason ?? current.data?.errorName ?? current.data?.args?.[0];
      if (decoded != null) return String(decoded);
    }
    if (!(current instanceof Error) || seen.has(current)) break;
    seen.add(current);
    current = (current as { cause?: unknown }).cause;
  }
  return error.shortMessage ?? error.message;
}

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
      return runChunked(specs, (chunk) => Promise.all(chunk.map((spec) => readOne(spec))));
    },
    async multicallSettled(specs): Promise<MulticallSettledResult[]> {
      return runChunked(specs, async (chunk) => {
        const settled = await Promise.allSettled(chunk.map((spec) => readOne(spec)));
        return settled.map((entry) =>
          entry.status === 'fulfilled'
            ? { status: 'fulfilled' as const, value: entry.value }
            : { status: 'rejected' as const, reason: entry.reason },
        );
      });
    },
    async probe(spec) {
      try {
        const data = await readOne(spec);
        return { ok: true, data };
      } catch (e) {
        if (e instanceof ContractFunctionExecutionError) {
          return { ok: false, reason: revertReasonFromError(e) };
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
