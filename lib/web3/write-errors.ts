// One classifier for wallet/provider write failures (pure, unit-testable).
//
// The executor's catches and the shared failure dialog both key off the same small
// taxonomy (`TxErrorKind | RevertKind`): raw provider text never reaches the user, and
// every class maps to one localized reason + recovery line in copy.ts. viem wraps the
// actionable error several `cause` levels deep, so classification walks the chain and
// reads both the EIP-1193 code and the decoded revert data before falling back to text.
import type { Hex } from 'viem';

import { decodeNestedRevert, type RevertKind } from './kernel';
import type { TxErrorKind } from './tx-center';

export type WriteErrorKind = TxErrorKind | RevertKind;

const MAX_CAUSE_DEPTH = 8;

// viem transport classes that mean "the endpoint could not be reached" once no revert
// data is present. Names, not instanceof: the cause chain may cross package copies.
// RpcRequestError/InternalRpcError are deliberately absent: they are JSON-RPC *responses*
// (which may carry any failure), not transport failures — guessing "network" for them
// would invent a cause the error never stated.
const NETWORK_ERROR_NAMES = new Set([
  'HttpRequestError',
  'WebSocketRequestError',
  'SocketClosedError',
  'TimeoutError',
]);

// viem's wallet actions throw a typed ChainMismatchError whose message is
// "The current chain of the wallet (id: X) does not match the target chain ...".
// The generic text keys below do not match it; the name is stable across viem's
// package copies, so match it before the text heuristics.
const CHAIN_MISMATCH_ERROR_NAMES = new Set(['ChainMismatchError']);

type ErrorLike = Record<string, unknown>;

function chainOf(error: unknown): ErrorLike[] {
  const chain: ErrorLike[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) break;
    const entry = current as ErrorLike;
    chain.push(entry);
    current = entry.cause;
  }
  return chain;
}

function textOf(chain: ErrorLike[]): string {
  return chain
    .flatMap((entry) => [entry.message, entry.details, entry.shortMessage])
    .filter((value): value is string => typeof value === 'string')
    .join(' ');
}

function codesOf(chain: ErrorLike[]): unknown[] {
  return chain.map((entry) => entry.code).filter((code) => code !== undefined);
}

/** Raw revert bytes anywhere in the chain: ContractFunctionRevertedError.raw,
 *  RawContractError.data, or a JSON-RPC error's `data` field. */
function revertDataOf(chain: ErrorLike[]): Hex | null {
  for (const entry of chain) {
    const nested = (entry.data as { data?: unknown } | undefined)?.data;
    for (const candidate of [entry.raw, entry.data, nested]) {
      if (
        typeof candidate === 'string' &&
        /^0x[0-9a-fA-F]*$/.test(candidate) &&
        candidate.length >= 10
      ) {
        return candidate as Hex;
      }
    }
  }
  return null;
}

/** EIP-1193 refusal: the user declined in the wallet. Callers report Cancelled, not an
 *  error — this predicate runs before `classifyWriteError`. */
export function isUserRejection(error: unknown): boolean {
  const chain = chainOf(error);
  if (codesOf(chain).some((code) => code === 4001 || code === 5750 || code === 'ACTION_REJECTED')) {
    return true;
  }
  return /user rejected|rejected the request|denied/i.test(textOf(chain));
}

/** Signer missing on the provider side for the connected address: the write has no
 *  signature path, so callers exit through the unsupported wording, not a failure line.
 *  Text-keyed like the predicates above — Privy's registry lookup is the current
 *  producer; add keys if the wording drifts, never a brand branch. */
export function isSignerUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return /signing wallet not found|signer not available/i.test(
    String((error as { message?: unknown }).message ?? ''),
  );
}

/**
 * Map one thrown wallet/provider error to the shared write-failure taxonomy.
 * Known revert data wins over transport noise: a revert wrapped in an RPC error still
 * names its contract-level cause.
 */
export function classifyWriteError(error: unknown): WriteErrorKind {
  const chain = chainOf(error);
  const revertData = revertDataOf(chain);
  if (revertData) return decodeNestedRevert(revertData).kind;

  const text = textOf(chain);
  const codes = codesOf(chain);

  // Gas-specific node wording only: a bare "insufficient funds" can be a value-transfer
  // failure and must not be relabelled as a gas shortfall.
  if (
    /insufficient funds for gas|insufficient balance for gas|gas \* price \+ value|not enough (?:funds|balance) for gas/i.test(
      text,
    )
  ) {
    return 'gas';
  }
  if (
    chain.some((entry) => CHAIN_MISMATCH_ERROR_NAMES.has(String(entry.name))) ||
    /does not match the target chain|current chain of the wallet/i.test(text) ||
    codes.some((code) => code === 4900 || code === 4901 || code === 4902) ||
    /unrecognized chain|chain .*not added|wrong network|chain mismatch|chainid mismatch/i.test(text)
  ) {
    return 'wrong-network';
  }
  if (
    codes.includes(-32002) ||
    /already pending|already processing|request .*pending/i.test(text)
  ) {
    return 'wallet-pending';
  }
  if (/execution reverted|transaction reverted/i.test(text)) return 'reverted';
  if (
    chain.some((entry) => NETWORK_ERROR_NAMES.has(String(entry.name))) ||
    /fetch failed|failed to fetch|network (?:error|unavailable)|timed out|econnrefused|enotfound|socket (?:closed|hang up)/i.test(
      text,
    )
  ) {
    return 'network';
  }
  return 'unknown';
}
