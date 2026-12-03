// viem adapters for the Type-4 ports (architecture.md §6.3/§11.1).
// - Reads and the wallet-backed client run on the active wallet's EIP-1193 provider
//   (no RPC URLs or keys on the client path).
// - Simulation is a raw eth_call carrying the identical authorizationList (viem 2.55.10
//   types CallParameters without it, so the params object is built by hand — never let a
//   formatter silently drop the list).
// - Broadcast is the raw type-4 shape: assemble and sign locally (secp256k1_sign over the
//   unsigned tx hash) and send via eth_sendRawTransaction. The wallet's own
//   sendTransaction drops the authorizationList and broadcasts an empty type-2 self-send
//   instead (verified on-chain 2026-11-02).
import {
  createPublicClient,
  custom,
  keccak256,
  numberToHex,
  serializeTransaction,
  type Chain,
  type Hex,
} from 'viem';

import { type SignedAuthorization, type Type4Ports, type UnsignedType4 } from './type4-pipeline';
import { classifyWriteError } from './write-errors';

export type Eip1193RequestFn = (args: { method: string; params?: unknown }) => Promise<unknown>;

export type AuthorizationSigner = (
  req: { contractAddress: Hex; chainId: number; nonce: number; executor: 'self' },
  walletAddress: Hex,
) => Promise<SignedAuthorization>;

type RpcAuthorization = {
  chainId: Hex;
  address: Hex;
  nonce: Hex;
  yParity: Hex;
  r: Hex;
  s: Hex;
};

function toYParity(auth: SignedAuthorization): number {
  if (typeof auth.yParity === 'number') return auth.yParity;
  return auth.v === 28n ? 1 : 0;
}

export function toRpcAuthorization(auth: SignedAuthorization): RpcAuthorization {
  return {
    chainId: numberToHex(auth.chainId),
    address: auth.address,
    nonce: numberToHex(auth.nonce),
    yParity: numberToHex(toYParity(auth)),
    // Signers return r/s as fixed-width zero-padded 32-byte hex (Privy's 7702 hook does);
    // JSON-RPC hex quantities must be canonical (no leading zeros) or geth-family nodes
    // reject the whole request with -32602. viem's send path trims internally, the raw
    // eth_call params built here do not — canonicalize through BigInt.
    r: numberToHex(BigInt(auth.r)),
    s: numberToHex(BigInt(auth.s)),
  };
}

/** Pull the deepest hex revert payload out of a call failure (viem nests it in cause). */
export function extractRevertData(error: unknown): Hex | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    const data = (current as { data?: unknown }).data;
    if (typeof data === 'string' && /^0x[0-9a-fA-F]*$/.test(data) && data.length >= 10) {
      return data as Hex;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Search bound for the execution measurement. A session batch above this is not a write
 *  this client can pay for; the flow fails closed rather than guess. */
const MEASURE_GAS_CEILING = 5_000_000n;

/** Buffer on top of the measured/estimated size. The authorization verification and the
 *  cold delegated-code load drift between quote and mine, so never send the raw number. */
const GAS_BUFFER_PERCENT = 120n;

/**
 * Whether a failed call failed for lack of gas. Anything else (transport, rate limit, a
 * revert of the batch) says nothing about the size: reading it as "too small" turns a
 * transient RPC hiccup into a wrong measurement or a spurious failure.
 */
function isGasShortfall(error: unknown): boolean {
  const message = String((error as { message?: unknown })?.message ?? error);
  const details = String((error as { details?: unknown })?.details ?? '');
  return /out of gas|out-of-gas|gas required|exceeds allowance|intrinsic gas|gas limit/i.test(
    `${message} ${details}`,
  );
}

/**
 * Dateless execution failure. An inner frame that runs out of gas surfaces as a bare
 * "execution reverted" (EIP-150 63/64: the outer frame keeps its gas and reverts with
 * empty returndata), never as "out of gas". A revert that names its cause carries data
 * and is not bare. Verified against Privy's Sepolia RPC: the same batch reverts bare at
 * 113k/200k and executes at 300k.
 */
function isBareRevert(error: unknown): boolean {
  const message = String((error as { message?: unknown })?.message ?? error);
  const details = String((error as { details?: unknown })?.details ?? '');
  return /revert/i.test(`${message} ${details}`);
}

/** One-line cause for a fail-closed error message (the original error object keeps the rest). */
function describeError(error: unknown): string {
  const message = String((error as { message?: unknown })?.message ?? error ?? 'unknown');
  return message.length > 160 ? `${message.slice(0, 157)}...` : message;
}

/**
 * Measure a delegated batch by EXECUTING it, the way `eth_estimateGas` does internally.
 *
 * Needed because the embedded-wallet provider strips `authorizationList` from
 * `eth_estimateGas` (returns intrinsic only) while passing it on `eth_call` — so on this
 * transport the estimate is unusable and the call is the only honest measurement.
 * Bisecting up is local simulation, not a retry of the user's transaction.
 *
 * `null` = the call executes nothing even at intrinsic gas (the list is ignored there
 * too), i.e. the size is unknowable and the caller must fail closed.
 */
async function measureDelegatedGas(
  input: {
    provider: { request: Eip1193RequestFn };
    eoa: Hex;
    to: Hex;
    data: Hex;
    value?: bigint;
    authorizationList: readonly SignedAuthorization[];
  },
  intrinsic: bigint,
): Promise<bigint | null> {
  const authorizationList = input.authorizationList.map(toRpcAuthorization);
  const executes = async (gas: bigint): Promise<boolean> => {
    try {
      await input.provider.request({
        method: 'eth_call',
        params: [
          {
            from: input.eoa,
            to: input.to,
            data: input.data,
            value: numberToHex(input.value ?? 0n),
            gas: numberToHex(gas),
            authorizationList,
          },
          'latest',
        ],
      });
      return true;
    } catch (error) {
      if (isGasShortfall(error)) return false;
      // A revert that carries data means the batch itself is broken: throw, never
      // silently outgrow it. A dateless revert is the EIP-150 shape of an inner frame
      // running dry — the batch needs more gas, so keep bisecting up.
      if (extractRevertData(error) != null) throw error;
      if (isBareRevert(error)) return false;
      throw error;
    }
  };
  // A batch that performs calls cannot fit intrinsic gas; succeeding there means nothing
  // was executed, so there is no size to measure.
  if (await executes(intrinsic)) return null;
  let low = intrinsic;
  let high = intrinsic * 2n;
  while (high <= MEASURE_GAS_CEILING && !(await executes(high))) {
    low = high;
    high *= 2n;
  }
  if (high > MEASURE_GAS_CEILING) return null;
  // Narrow to 5%: the bound returned already executed once, so it is a measured size.
  while (high - low > high / 20n) {
    const mid = (low + high) / 2n;
    if (await executes(mid)) high = mid;
    else low = mid;
  }
  return high;
}

/**
 * Gas limit for a self-executed type-4 batch, shared by the send path and the in-app gas
 * preview so both quote the same number.
 *
 * Prefers the node estimate carrying the signed `authorizationList`. An intrinsic-only
 * answer with a list attached means the transport dropped the list (the embedded-wallet
 * provider does this on `eth_estimateGas`) or the authorization was skipped (EIP-7702
 * ignores invalid tuples silently): both leave the estimate describing a different
 * transaction, so the batch is measured by executing it instead. The intrinsic floor
 * keeps a probe taken before signing from going out below what the pool accepts.
 */
export async function resolveType4GasLimit(input: {
  provider: { request: Eip1193RequestFn };
  chain: Chain;
  eoa: Hex;
  to: Hex;
  data: Hex;
  value?: bigint;
  nonce?: number;
  /** Signed authorizations of the exact send; with them the node executes the batch. */
  authorizationList?: readonly SignedAuthorization[];
  authorizationCount?: number;
}): Promise<bigint> {
  const publicClient = createPublicClient({
    chain: input.chain,
    transport: custom({ request: input.provider.request }),
  });
  const base = {
    account: input.eoa,
    to: input.to,
    data: input.data,
    value: input.value ?? 0n,
    ...(input.nonce != null ? { nonce: input.nonce } : {}),
  };
  const count = BigInt(input.authorizationCount ?? 0);
  const intrinsic = 21_000n + 25_000n * count + 16n * BigInt((input.data.length - 2) / 2);
  const floor = intrinsic + 20_000n;
  let estimate: bigint | null = null;
  let estimateFailure: unknown = null;
  try {
    estimate = await publicClient.estimateGas({
      ...base,
      ...(input.authorizationList?.length
        ? {
            // viem emits `v` when `yParity` is absent and geth rejects V > 1.
            authorizationList: input.authorizationList.map((auth) => ({
              ...auth,
              yParity: toYParity(auth),
            })),
          }
        : {}),
    });
  } catch (error) {
    estimateFailure = error;
  }
  const signedAuthorizations = input.authorizationList;
  if (signedAuthorizations?.length && (estimate == null || estimate <= intrinsic)) {
    // Expected on the embedded-wallet transport: eth_estimateGas does not carry the
    // authorizationList there, so its answer describes a codeless EOA. Measure the
    // batch itself instead of reporting the useless number.
    const measured = await measureDelegatedGas(
      {
        provider: input.provider,
        eoa: input.eoa,
        to: input.to,
        data: input.data,
        ...(input.value != null ? { value: input.value } : {}),
        authorizationList: signedAuthorizations,
      },
      intrinsic,
    );
    if (measured == null) {
      throw new Error(
        'outrun: the batch could not be measured (no gas value executes it) — check the authorization and the batch',
      );
    }
    return (measured * GAS_BUFFER_PERCENT) / 100n;
  }
  // Without an estimate there is no size: never substitute a constant for a measurement.
  if (estimate == null) {
    throw new Error(`outrun: gas estimate unavailable (${describeError(estimateFailure)})`, {
      cause: estimateFailure,
    });
  }
  const buffered = (estimate * GAS_BUFFER_PERCENT) / 100n;
  return buffered > floor ? buffered : floor;
}

export function buildType4Ports(input: {
  provider: { request: Eip1193RequestFn };
  chain: Chain;
  signAuthorization: AuthorizationSigner;
}): Type4Ports {
  const transport = custom({ request: input.provider.request });
  const publicClient = createPublicClient({ chain: input.chain, transport });

  return {
    getPendingNonce: (eoa: Hex) =>
      publicClient.getTransactionCount({ address: eoa, blockTag: 'pending' }),
    getChainId: () => publicClient.getChainId(),
    getCode: async (eoa: Hex) => (await publicClient.getCode({ address: eoa })) ?? '0x',
    signAuthorization: (req, walletAddress) => input.signAuthorization(req, walletAddress),
    estimateType4: (tx: UnsignedType4) =>
      resolveType4GasLimit({
        provider: input.provider,
        chain: input.chain,
        eoa: tx.eoa,
        to: tx.to,
        data: tx.data,
        value: tx.value,
        nonce: tx.nonce,
        ...(tx.authorizationList?.length
          ? {
              authorizationList: tx.authorizationList,
              authorizationCount: tx.authorizationList.length,
            }
          : {}),
      }),
    simulateType4: async (tx: UnsignedType4) => {
      // The authorizationList goes out if and only if it is non-empty: already-delegated
      // accounts simulate (and send) with no list at all — an empty list is invalid per
      // EIP-7702 and rejected by pools and eth_call alike.
      const list = tx.authorizationList;
      const params =
        list && list.length > 0
          ? {
              from: tx.eoa,
              to: tx.to,
              data: tx.data,
              value: numberToHex(tx.value),
              authorizationList: list.map(toRpcAuthorization),
            }
          : { from: tx.eoa, to: tx.to, data: tx.data, value: numberToHex(tx.value) };
      try {
        await input.provider.request({ method: 'eth_call', params: [params, 'latest'] });
        return { ok: true as const };
      } catch (error) {
        const revertData = extractRevertData(error);
        // A revert — with data or the bare EIP-150 shape — is the simulation's verdict and
        // decodes upstream. Anything else never got a verdict (the node was not reached or
        // did not answer): carry the classified cause, or a node blip reads as a generic
        // unknown while the same failure one read earlier reads as a network failure.
        if (revertData == null && !isBareRevert(error)) {
          return { ok: false as const, kind: classifyWriteError(error) };
        }
        return { ok: false as const, revertData };
      }
    },
    sendType4: async (tx) => {
      const list = tx.authorizationList?.length ? tx.authorizationList : undefined;
      const gasLimit =
        tx.gasLimit ??
        (await resolveType4GasLimit({
          provider: input.provider,
          chain: input.chain,
          eoa: tx.eoa,
          to: tx.to,
          data: tx.data,
          value: tx.value,
          nonce: tx.nonce,
          ...(list ? { authorizationList: list, authorizationCount: list.length } : {}),
        }));
      // The in-app gas control supplies both fees; only a caller without them pays for
      // the extra market-price read.
      const needsMarketPrice = tx.maxFeePerGas == null || tx.maxPriorityFeePerGas == null;
      const marketPrice = needsMarketPrice ? await publicClient.getGasPrice() : 0n;
      const maxFeePerGas = tx.maxFeePerGas ?? marketPrice * 2n;
      const maxPriorityFeePerGas = tx.maxPriorityFeePerGas ?? marketPrice;
      const base = {
        chainId: tx.chainId,
        to: tx.to,
        data: tx.data,
        value: tx.value,
        nonce: tx.nonce,
        gas: gasLimit,
        maxFeePerGas,
        maxPriorityFeePerGas,
      };
      const request = list
        ? {
            ...base,
            type: 'eip7702' as const,
            // viem's serializer requires an explicit yParity on every authorization.
            authorizationList: list.map((a) => ({ ...a, yParity: toYParity(a) })),
          }
        : { ...base, type: 'eip1559' as const };
      // The embedded provider's own sendTransaction DROPS the authorizationList: it
      // broadcasts a plain type-2 self-send carrying the batch calldata, which a codeless
      // EOA ignores — a successful, empty transaction (verified on-chain 2026-11-02:
      // type 2, no logs, gas 55,264 for 0xfad4273d…7a02). So the type-4 is assembled and
      // signed here: secp256k1_sign is Privy's own raw-hash primitive (no EIP-191), and
      // the signed transaction is broadcast directly.
      const signature = (await input.provider.request({
        method: 'secp256k1_sign',
        params: [keccak256(serializeTransaction(request))],
      })) as Hex;
      if (typeof signature !== 'string' || signature.length !== 132) {
        throw new Error('outrun: secp256k1_sign returned a malformed signature');
      }
      const v = BigInt('0x' + signature.slice(130));
      const yParity = v === 28n || v === 1n ? 1 : 0;
      const signed = serializeTransaction(request, {
        r: signature.slice(2, 66) as Hex,
        s: signature.slice(66, 130) as Hex,
        v: 27n + BigInt(yParity),
        yParity,
      });
      return (await input.provider.request({
        method: 'eth_sendRawTransaction',
        params: [signed],
      })) as Hex;
    },
  };
}
