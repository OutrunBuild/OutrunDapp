// Wallet-executed write pipelines (embedded type-4 / external EIP-5792 / direct EOA).
// Pure orchestration over injected ports: no React, no Privy hooks, no global provider
// reads — the use-tx-center hook owns state, the per-dialog re-entrancy lock and the run
// generation, and calls executeWrite. Concurrent session flows across dialogs additionally
// serialize prepare → broadcast on the cross-tab session lock (7702 auth-nonce race).
// Unit-testable with plain fakes.
import {
  createPublicClient,
  createWalletClient,
  custom,
  numberToHex,
  type Chain,
  type Hex,
  type ReplacementReason,
  type WaitForTransactionReceiptReturnType,
} from 'viem';

import { detectCodeCapability, type AccountEvent } from './account';
import { getBrowserReadClient } from './browser-rpc';
import {
  executionToCall,
  pollCallsStatus,
  sendCallsId,
  type CallsReceipt,
  type CallsStatusResult,
  sendCallsParams,
  supportsAtomicCalls,
} from './eip5792';
import {
  decodeNestedRevert,
  encodeKernelExecute,
  type BatchExecution,
  type RevertKind,
} from './kernel';
import type { Eip1193ProviderLike } from './active-provider';
import type { ReceiptLogView } from './transfer-receipt';
import type { TxErrorKind, TxEvent, TxReview } from './tx-center';
import {
  needsReprepare,
  prepareType4,
  type AuthorizationRequest,
  type PrepareInput,
  type PrepareScope,
  type SignedAuthorization,
  type Type4Ports,
  type UnsignedType4,
} from './type4-pipeline';
import { buildType4Ports, extractRevertData } from './viem-type4-adapter';
import { classifyWriteError, isSignerUnavailable, isUserRejection } from './write-errors';
import {
  defaultSessionFloorStore,
  readTransactionBounded,
  resolveSessionFloor,
  sessionFloorKey,
  sessionLockName,
  withSessionLock,
  type SessionFloorStore,
  type SessionLockPort,
} from './session-lock';

export type WriteSpec = {
  /** Review metadata for the in-app confirm surface and the write state machine; flows that
   *  never render it may still stage it. Consumers read chainId/account from the spec itself
   *  (expectedChainId / account). */
  review?: TxReview;
  /** Payer EOA for gas-quote metadata (useGasQuote consumers); supersedes review.account. */
  account?: Hex;
  /** Kernel implementation for session batches; omit for direct writes (no zero address). */
  kernel?: Hex;
  /** In-app gas control (embedded wallets): caller-resolved limit and fees. */
  gasLimit?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  expectedChainId: number;
  batchCallData: Hex;
  value?: bigint;
  quoteId: string;
  minOutput: string;
  slippageBps: number;
  deadline: number;
  manifestVersion: string;
  crossChain?: boolean;
  /**
   * Direct EOA write (§7: plain contract call, no Kernel session, no authorization).
   * Faucet claims use this: `to` is the Faucet contract, `data` is claim(token) calldata.
   * Session guards (begin/endAccountSession) are Router-only — never wrap direct calls.
   */
  direct?: { to: Hex; data: Hex; value?: bigint };
  /**
   * EIP-5792 legs for the same intent. External wallets execute these through
   * wallet_sendCalls; embedded wallets ignore them and run `batchCallData` as the
   * Kernel session type-4 batch.
   */
  calls?: BatchExecution[];
  /**
   * Server data scope this write changes. On a confirmed outcome the tx center runs the
   * post-write refresh for this scope (see use-tx-center) — verse: subgraph-freshness-gated
   * cache invalidation + prime, then router.refresh; portfolio: the client probe re-run only
   * (personal values are wallet-provider reads; the server face holds no personal state).
   * Omitting means no post-write refresh fires.
   */
  writeScope?:
    | {
        kind: 'verse';
        chainId: number;
        verseId: string;
        /**
         * Stage-advance write (changeStage): no subgraph-aggregated value moves — the only
         * stale reads are the launcher's head reads (stage + settlement timestamp). The
         * value names the stage the confirmed write is expected to have entered, and the
         * post-write refresh gates on the SERVED stage matching it instead of the subgraph
         * index, leaving the graph tier untouched (see write-refresh-core). Latency hint
         * only, never rendered: a wrong expectation (deadline-race participation flipped
         * the verdict) just burns the bounded gate and proceeds — the render always shows
         * the true head read.
         */
        stageOnly?: 'locked' | 'refund';
      }
    | { kind: 'portfolio'; chainId: number };
};

/** Terminal outcome of one wallet-executed write. */
export type WriteOutcome =
  | 'confirmed'
  | 'cancelled'
  | 'unsupported'
  | 'failed'
  /** The wallet accepted the batch but the status poll hit its deadline — still pending. */
  | 'pending';

/** Injected ports: everything the pipelines need from the React layer. */
export type ExecDeps = {
  provider: Eip1193ProviderLike;
  eoa: Hex;
  chain: Chain;
  dispatch: (event: TxEvent) => void;
  dispatchAccount: (event: AccountEvent) => void;
  reportProviderLimitation: () => void;
  signAuthorization: (
    request: AuthorizationRequest,
    walletAddress: Hex,
  ) => Promise<SignedAuthorization>;
  /**
   * Receipt-by-hash fallback for 5792 bundles whose calls-status receipts carry no logs.
   * The injected impl owns the retry/backoff (the UI keeps exactly one receipt re-read,
   * chain-pinned); absent port or null return = echo rows degrade to their quotes.
   */
  readReceiptByHash?: (input: {
    chainId: number;
    hash: Hex;
  }) => Promise<readonly ReceiptLogView[] | null>;
  /** True once the hook's run generation changed (reset or a newer flow). */
  isStale: () => boolean;
  /** Test/integration seam: cross-tab session lock (defaults to Web Locks/FIFO). */
  sessionLock?: SessionLockPort;
  /** Test/integration seam: shared nonce floor store (defaults to localStorage+memory). */
  sessionFloor?: SessionFloorStore;
  /** Test seam: bounded lock wait; production uses 60s. */
  sessionLockWaitMs?: number;
};

/** RPC missing / not exposed by this provider (wallet_sendCalls, wallet_getCallsStatus). */
function isMethodUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (code === -32601 || code === -32604) return true;
  const message = String((error as { message?: unknown }).message ?? '');
  return /not supported|not implemented|method not found|does not exist|not available|unsupported/i.test(
    message,
  );
}

function unsupported(deps: ExecDeps): WriteOutcome {
  deps.dispatch({ type: 'wallet-unsupported' });
  return 'unsupported';
}

/** Capability answers are stable for one provider connection + chain + account. */
const atomicSupport = new WeakMap<Eip1193ProviderLike, Map<string, Promise<boolean>>>();

function atomicKey(chainId: number, address: Hex): string {
  return `${chainId}:${address.toLowerCase()}`;
}

function atomicSupportFor(provider: Eip1193ProviderLike): Map<string, Promise<boolean>> {
  let entries = atomicSupport.get(provider);
  if (!entries) {
    entries = new Map();
    atomicSupport.set(provider, entries);
  }
  return entries;
}

/**
 * Cached capability probe. The wallet round trip can take seconds on some builds, and its
 * answer only changes when the wallet's own feature set does — one probe per provider
 * connection covers every click on the page. Only a positive answer is cached: a wallet that
 * gains 5792 support later must not stay blocked behind a page-lifetime "no".
 *
 * The answer is parsed for the requested chain, but a flat-envelope wallet answers for its
 * active chain: warming with a stale chain id can only cost one extra probe on the real
 * chain, never a wrong capability.
 */
export function resolveAtomicCalls(
  provider: Eip1193ProviderLike,
  chainId: number,
  address: Hex,
): Promise<boolean> {
  const entries = atomicSupportFor(provider);
  const key = atomicKey(chainId, address);
  const cached = entries.get(key);
  if (cached) return cached;
  const probe = supportsAtomicCalls((args) => provider.request(args), chainId, address).then(
    (supported) => {
      if (!supported && entries.get(key) === probe) entries.delete(key);
      return supported;
    },
  );
  entries.set(key, probe);
  return probe;
}

/** A wallet that answered unsupported at send time must be re-probed on the next click. */
export function forgetAtomicCalls(
  provider: Eip1193ProviderLike,
  chainId: number,
  address: Hex,
): void {
  atomicSupportFor(provider).delete(atomicKey(chainId, address));
}

/**
 * Bounded wait for the cross-tab session lock. A provider/RPC request that never settles
 * (embedded Privy signing is silent) must fail with retry guidance, not hang every later
 * write forever. The lock itself — Web Locks with an AbortSignal, or the test FIFO — lives
 * in session-lock.ts; a timed-out waiter is removed from the queue without releasing a
 * successor, which is the bug the old promise-chain lock had.
 */
const SESSION_LOCK_WAIT_MS = 60_000;

/** Dev-only diagnostics for nullable absence reads: log outside production, resolve null. */
const devCatchNull =
  (label: string) =>
  (error: unknown): null => {
    if (process.env.NODE_ENV !== 'production') console.error(label, error);
    return null;
  };

/** What the resolved receipt actually settles once replacement detection is applied. */
type Settlement =
  | { kind: 'cancelled' }
  | { kind: 'replaced'; hash: Hex }
  | { kind: 'succeeded'; hash: Hex; logs: readonly ReceiptLogView[] }
  | { kind: 'reverted' };

/**
 * Receipt wait shared by the direct and session pipelines, including replacement
 * classification. viem resolves the SUBSTITUTE transaction's receipt whenever the wallet
 * cancels or speeds the submitted hash up (same from+nonce), so "a receipt arrived" is not
 * "this write succeeded": a cancel's receipt is itself a successful self-send, and the
 * replacement hash is the only hash that exists on chain. A rejected wait means the outcome
 * is unknown — viem's 180s deadline, or an RPC failure that outlived the transport retries —
 * not that the write failed: it may still land, so the caller keeps Confirming… and reports
 * 'pending', the same contract as the 5792 status deadline (runCalls). Once a settlement
 * resolves, that settlement — not the run generation — decides the outcome: a reset only
 * suppresses the machine events, because callers read 'failed' as "nothing landed" and may
 * retry a write that already did.
 */
async function awaitSettlement(
  wait: (
    onReplaced: (reason: ReplacementReason) => void,
  ) => Promise<WaitForTransactionReceiptReturnType>,
): Promise<Settlement | null> {
  try {
    let replacement: ReplacementReason | null = null;
    const receipt = await wait((reason) => {
      replacement = reason;
    });
    if (replacement === 'cancelled') return { kind: 'cancelled' };
    if (replacement === 'replaced') return { kind: 'replaced', hash: receipt.transactionHash };
    if (receipt.status !== 'success') return { kind: 'reverted' };
    // The settled receipt's event logs ride the settlement: the success dialog decodes its
    // echo rows from these instead of re-fetching the receipt. viem's log objects satisfy
    // the narrower view shape structurally (address/data/topics).
    return {
      kind: 'succeeded',
      hash: receipt.transactionHash,
      logs: receipt.logs as readonly ReceiptLogView[],
    };
  } catch (error) {
    // Dev-only diagnostics: timeout and persistent RPC failure are expected rejections
    // here (the caller keeps Confirming…), but a programming error must not vanish.
    if (process.env.NODE_ENV !== 'production') {
      console.error('[tx] receipt wait failed', error);
    }
    return null;
  }
}

const SETTLEMENT_TIMEOUT_MS = 180_000;
const SETTLEMENT_POLL_MS = 1_000;
const SETTLEMENT_SOURCE_TIMEOUT_MS = 3_000;

// Raw single-attempt JSON-RPC receipt reads: viem's typed action retries internally
// (several backoff rounds per call), which would stretch each poll tick across seconds
// and blur the fail-grace accounting below. `eth_getTransactionReceipt` answers null
// while pending — exactly the "answered, not mined" signal the tick logic needs.
type ReceiptSource = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
};

/**
 * Receipt wait with two independent paths. viem's watcher also classifies replacements, but
 * it leans on the wallet provider's block polling and full-block reads — providers that
 * throttle or reject those leave the UI in Confirming… even though the write landed. So a
 * direct poll races it: every tick asks the wallet reader and (where registered) the
 * browser read-only client for THIS hash's receipt. Only a receipt whose transactionHash is
 * the submitted hash can settle the poll path — a substitute's receipt belongs to viem's
 * replacement classification, never to a success verdict. A single path erroring (provider
 * limitation, endpoint down) never settles the wait: polling continues until the other path
 * answers, both paths stay down for several consecutive ticks, or the 180 s deadline —
 * the same unknown-means-pending contract as before, without giving up on the first
 * transient rate-limit tick.
 */
function watchSettlement(
  reader: {
    waitForTransactionReceipt: (args: {
      hash: Hex;
      onReplaced: (args: { reason: ReplacementReason }) => void;
    }) => Promise<WaitForTransactionReceiptReturnType>;
  },
  walletSource: ReceiptSource,
  chainId: number,
  hash: Hex,
  onReplaced: (reason: ReplacementReason) => void,
): Promise<WaitForTransactionReceiptReturnType> {
  const browser = getBrowserReadClient(chainId);
  // The wallet source is the raw EIP-1193 provider (single attempt by construction —
  // viem's client layer retries each request several times and would stretch every tick);
  // the browser source rides its registered read client as-is.
  const sources: ReceiptSource[] = browser
    ? [walletSource, { request: (args) => browser.request(args as never) }]
    : [walletSource];
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: WaitForTransactionReceiptReturnType) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(error);
    };
    let viemRejected = false;
    reader
      .waitForTransactionReceipt({ hash, onReplaced: ({ reason }) => onReplaced(reason) })
      .then(finish)
      .catch(() => {
        viemRejected = true;
      });
    const deadline = Date.now() + SETTLEMENT_TIMEOUT_MS;
    type SourceOutcome = 'found' | 'answered' | 'error';
    const SOURCE_TIMEOUT = Symbol('settlement-source-timeout');
    const trySource = async (source: ReceiptSource): Promise<SourceOutcome> => {
      try {
        const raw = await Promise.race([
          source.request({ method: 'eth_getTransactionReceipt', params: [hash] }),
          new Promise<typeof SOURCE_TIMEOUT>((resolveTimeout) =>
            setTimeout(() => resolveTimeout(SOURCE_TIMEOUT), SETTLEMENT_SOURCE_TIMEOUT_MS),
          ),
        ]);
        if (raw === SOURCE_TIMEOUT) return 'error';
        if (raw == null) return 'answered';
        if (typeof raw !== 'object') return 'error';
        const receipt = raw as {
          transactionHash?: unknown;
          status?: unknown;
          logs?: WaitForTransactionReceiptReturnType['logs'];
        };
        if (typeof receipt.transactionHash !== 'string') return 'error';
        if (receipt.transactionHash.toLowerCase() === hash.toLowerCase()) {
          // Only the fields the settlement reads (status/hash/logs) are materialized.
          finish({
            transactionHash: hash,
            status: receipt.status === '0x1' ? 'success' : 'reverted',
            logs: receipt.logs ?? [],
          } as WaitForTransactionReceiptReturnType);
          return 'found';
        }
        return 'answered';
      } catch (error) {
        const name = error instanceof Error ? error.name : '';
        const message = error instanceof Error ? error.message : '';
        return name.includes('NotFound') || /not found/i.test(message) ? 'answered' : 'error';
      }
    };
    let silentTicks = 0;
    const tick = async () => {
      if (settled) return;
      let answered = false;
      for (const source of sources) {
        const outcome = await trySource(source);
        if (settled) return;
        if (outcome === 'answered') answered = true;
        else if (outcome === 'found') return;
      }
      if (settled) return;
      if (answered) silentTicks = 0;
      else if (viemRejected) silentTicks += 1;
      // Both paths down for several consecutive ticks (viem rejected, no source answers —
      // a single rate-limit tick must not strand a landing tx): settle as unknown, and the
      // caller reports pending, exactly the pre-race contract.
      if (silentTicks >= 2) {
        fail(new Error('receipt sources unavailable'));
        return;
      }
      if (Date.now() >= deadline) {
        fail(new Error('settlement wait timed out'));
        return;
      }
      timer = setTimeout(tick, SETTLEMENT_POLL_MS);
    };
    void tick();
  });
}

/**
 * Shared settlement tail for the direct and session pipelines: emit the signed/pending states,
 * await the receipt, and map the settlement to the tx state machine. `onSettled` runs on the
 * success path (before receipt-success) only when the run is not stale.
 */
async function settleAndDispatch(
  deps: ExecDeps,
  reader: Parameters<typeof watchSettlement>[0],
  hash: Hex,
  onSettled?: (hash: Hex) => void,
): Promise<WriteOutcome> {
  const { provider, dispatch } = deps;
  dispatch({ type: 'tx-signed', hash });
  dispatch({ type: 'receipt-pending' });
  const settlement = await awaitSettlement((onReplaced) =>
    watchSettlement(
      reader,
      { request: (args) => provider.request(args) },
      deps.chain.id,
      hash,
      onReplaced,
    ),
  );
  if (settlement === null) return 'pending';
  const stale = deps.isStale();
  if (settlement.kind === 'cancelled') {
    // Wallet "Cancel" is a same-nonce self-send: its success receipt is not this write.
    if (!stale) dispatch({ type: 'user-rejected' });
    return 'cancelled';
  }
  if (settlement.kind === 'replaced') {
    // A different transaction took the nonce: this write never executed.
    if (!stale) dispatch({ type: 'tx-replaced', hash: settlement.hash });
    return 'failed';
  }
  if (settlement.kind === 'reverted') {
    if (!stale) dispatch({ type: 'tx-reverted', kind: 'reverted' });
    return 'failed';
  }
  if (!stale) onSettled?.(settlement.hash);
  if (!stale) {
    dispatch({
      type: 'receipt-success',
      hash: settlement.hash,
      logs: settlement.logs,
    });
  }
  return 'confirmed';
}

/**
 * Direct EOA write (§7/§14 simple-call exception): sign and broadcast the exact fields
 * with no site-side simulation or review — the wallet's own pre-flight is the failure
 * surface. Faucet claims use this.
 */
export async function runDirect(
  spec: WriteSpec & { direct: NonNullable<WriteSpec['direct']> },
  deps: ExecDeps,
): Promise<WriteOutcome> {
  const direct = spec.direct;
  const { provider, eoa, dispatch } = deps;
  // Fast pre-lock chain gate: eth_sendTransaction is bound to the wallet's ACTIVE chain,
  // and contract addresses are per-chain identical — a lagging wallet (failed alignment,
  // manual in-wallet switch mid-flow) would sign an irreversible claim on the wrong chain.
  // This is NOT the last line: viem's sendTransaction re-reads eth_chainId and calls
  // assertCurrentChain inside the lock below. A wallet that switches after that assertion
  // and still signs is wallet-owned behavior the site cannot close.
  const live = Number.parseInt(String(await provider.request({ method: 'eth_chainId' })), 16);
  if (live !== spec.expectedChainId) {
    dispatch({ type: 'tx-reverted', kind: 'wrong-network' });
    return 'failed';
  }
  const reader = createPublicClient({
    chain: deps.chain,
    transport: custom({ request: provider.request }),
  });
  const wallet = createWalletClient({
    chain: deps.chain,
    transport: custom({ request: provider.request }),
  });
  dispatch({ type: 'preflight-ok' });
  // Reuse the session-path event chain for state progress: the authorization legs only
  // advance the tx machine so tx-signed lands from 'Awaiting transaction signature…'.
  dispatch({ type: 'authorization-requested' });
  dispatch({ type: 'authorization-signed' });
  dispatch({ type: 'simulation-ok' });
  // Same cross-tab session lock as the type-4 path: a direct EOA send from the same
  // account consumes the next pending nonce, so an in-flight faucet claim and a Kernel
  // batch prepared at the same nonce would invalidate each other's authorization/broadcast.
  // The wallet chooses the direct nonce; the best-effort floor write below records it for
  // the next session prepare when the node can already serve the tx.
  const floorStore = deps.sessionFloor ?? defaultSessionFloorStore;
  const floorKey = sessionFloorKey(spec.expectedChainId, eoa);
  let hash: Hex;
  try {
    const locked = await withSessionLock(
      deps.sessionLock,
      sessionLockName(spec.expectedChainId, eoa),
      deps.sessionLockWaitMs ?? SESSION_LOCK_WAIT_MS,
      async () => {
        const sent = await wallet.sendTransaction({
          account: eoa,
          chain: deps.chain,
          to: direct.to,
          data: direct.data,
          value: direct.value ?? 0n,
          // In-app fee control (embedded wallets): the quote came from the same call shape,
          // so the send must use it rather than let the provider re-price behind the dialog.
          ...(spec.gasLimit != null ? { gas: spec.gasLimit } : {}),
          ...(spec.maxFeePerGas != null ? { maxFeePerGas: spec.maxFeePerGas } : {}),
          ...(spec.maxPriorityFeePerGas != null
            ? { maxPriorityFeePerGas: spec.maxPriorityFeePerGas }
            : {}),
        });
        // Bounded best-effort room for the floor write: the wallet already broadcast, so an
        // unresponsive getTransaction must never hold the cross-tab lock (or the UI) past a
        // short deadline. A miss/timeout simply skips the optional lag guard.
        const tx = await readTransactionBounded(() =>
          reader
            .getTransaction({ hash: sent })
            .then((tx) => (tx == null ? null : { nonce: tx.nonce })),
        );
        if (tx != null) {
          floorStore.write(floorKey, { nonce: tx.nonce + 1, hash: sent, at: Date.now() });
        }
        return sent;
      },
    );
    if (!locked.acquired) {
      dispatch({ type: 'tx-reverted', kind: 'session-busy' });
      return 'failed';
    }
    hash = locked.value;
  } catch (error) {
    if (isUserRejection(error)) {
      dispatch({ type: 'user-rejected' });
      return 'cancelled';
    }
    // Same class as the session catches: a missing signer is a capability gap, not a revert.
    if (isSignerUnavailable(error)) return unsupported(deps);
    dispatch({ type: 'tx-reverted', kind: classifyWriteError(error) });
    return 'failed';
  }
  return settleAndDispatch(deps, reader, hash);
}

/** Kernel session batch (embedded wallet only; the caller guarantees the wallet kind). */
export async function runSession(spec: WriteSpec, deps: ExecDeps): Promise<WriteOutcome> {
  const { provider, eoa, dispatch } = deps;
  const ports: Type4Ports = buildType4Ports({
    provider,
    chain: deps.chain,
    signAuthorization: (request, walletAddress) => deps.signAuthorization(request, walletAddress),
  });

  // §6.4 gate. The only size known before the batch is measured is a caller-supplied
  // limit (the gas control); without one the gate runs in prepareType4 against the
  // measured limit. Nothing here ever assumes a gas number of its own.
  const reader = createPublicClient({
    chain: deps.chain,
    transport: custom({ request: provider.request }),
  });
  const [balance, gasPrice] = await Promise.all([
    reader.getBalance({ address: eoa }).catch(devCatchNull('[tx] balance read failed')),
    reader.getGasPrice().catch(devCatchNull('[tx] gas price read failed')),
  ]);
  if (balance == null || gasPrice == null) {
    // Pre-send reads must not reject into the fire-and-forget call sites: the machine is
    // still in Preparing… (simulation-failed would be a no-op) and nothing is broadcast
    // yet, so a plain failure is honest.
    if (deps.isStale()) return 'failed';
    dispatch({ type: 'tx-reverted', kind: 'network' });
    return 'failed';
  }
  // §6.4 gate on numbers that are actually known now: a caller-supplied limit (the gas
  // control) is checked here, before any signature; without one the limit only exists once
  // the batch is measured inside prepareType4, which does the same check there.
  const gateFeePerGas = spec.maxFeePerGas ?? gasPrice * 2n;
  if (deps.isStale()) return 'failed';
  dispatch({ type: 'preflight-ok' });
  if (spec.gasLimit != null && balance < spec.gasLimit * gateFeePerGas + (spec.value ?? 0n)) {
    dispatch({ type: 'preflight-block-gas' });
    return 'failed';
  }
  if (!spec.kernel) {
    // No authorization leg exists, so simulation-failed has no reachable state.
    dispatch({ type: 'tx-reverted', kind: 'unknown' });
    return 'failed';
  }
  dispatch({ type: 'authorization-requested' });
  deps.dispatchAccount({ type: 'request-authorization' });
  // Prepare → broadcast holds the cross-tab session lock (per chain+eoa): a second flow
  // queues behind the first and re-prepares on the consumed tx nonce instead of colliding
  // on it. The wait is bounded (a predecessor stuck on a silent provider/RPC request must
  // not hang this flow forever) and the receipt wait below runs outside the lock so
  // parallel Confirming… screens do not serialize on block times.
  const kernel = spec.kernel;
  const floorStore = deps.sessionFloor ?? defaultSessionFloorStore;
  const floorKey = sessionFloorKey(spec.expectedChainId, eoa);
  type BroadcastResult =
    | {
        acquired: true;
        value: { sent: true; hash: Hex } | { sent: false; outcome: WriteOutcome };
      }
    | { acquired: false };
  let broadcast: BroadcastResult;
  try {
    broadcast = await withSessionLock(
      deps.sessionLock,
      sessionLockName(spec.expectedChainId, eoa),
      deps.sessionLockWaitMs ?? SESSION_LOCK_WAIT_MS,
      async (): Promise<{ sent: true; hash: Hex } | { sent: false; outcome: WriteOutcome }> => {
        // Acquire-and-revalidate: a generation reset while queued abandons the flow before
        // it prompts for a signature the reset flow will never use.
        if (deps.isStale()) return { sent: false as const, outcome: 'failed' as const };
        let prepared: UnsignedType4 & { scope: PrepareScope };
        try {
          const result = await prepareType4(ports, {
            eoa,
            kernel,
            expectedChainId: spec.expectedChainId,
            batchCallData: spec.batchCallData,
            value: spec.value,
            quoteId: spec.quoteId,
            minOutput: spec.minOutput,
            slippageBps: spec.slippageBps,
            deadline: spec.deadline,
            manifestVersion: spec.manifestVersion,
            nativeBalance: balance,
            feePerGas: gateFeePerGas,
            ...(spec.gasLimit != null ? { gasLimit: spec.gasLimit } : {}),
            ...(spec.maxFeePerGas != null ? { maxFeePerGas: spec.maxFeePerGas } : {}),
            ...(spec.maxPriorityFeePerGas != null
              ? { maxPriorityFeePerGas: spec.maxPriorityFeePerGas }
              : {}),
          } satisfies PrepareInput);
          if (!('prepared' in result)) {
            if (process.env.NODE_ENV !== 'production') {
              console.error('[tx] prepare blocked', result.blocked, result.revert);
            }
            if (result.blocked === 'insufficient-native-balance') {
              deps.dispatchAccount({ type: 'reject-authorization' });
              dispatch({ type: 'preflight-block-gas' });
            } else if (result.blocked === 'simulation-failed') {
              dispatch({ type: 'authorization-signed' });
              deps.dispatchAccount({ type: 'authorization-signed' });
              dispatch({
                type: 'simulation-failed',
                kind: result.errorKind ?? result.revert?.kind ?? 'unknown',
              });
            } else if (result.blocked === 'chain-mismatch' || result.blocked === 'chain-id-zero') {
              // The wallet answered on a chain the spec was not built for: alignment ran at
              // submission, so this means it failed or the wallet moved mid-review — the
              // wrong-network line is the honest verdict (not a generic unknown).
              dispatch({ type: 'authorization-signed' });
              deps.dispatchAccount({ type: 'authorization-signed' });
              dispatch({ type: 'simulation-failed', kind: 'wrong-network' });
            } else {
              dispatch({ type: 'authorization-signed' });
              dispatch({ type: 'simulation-failed', kind: 'unknown' });
            }
            return { sent: false as const, outcome: 'failed' as const };
          }
          prepared = result.prepared;
        } catch (error) {
          // Dev-only diagnostics: the chain/authorization/simulation failure classes look
          // identical in the UI (one generic line), so keep the raw error visible on the console.
          if (process.env.NODE_ENV !== 'production') {
            console.error('[tx] session prepare failed', error);
          }
          deps.dispatchAccount({ type: 'reject-authorization' });
          if (isUserRejection(error)) {
            dispatch({ type: 'user-rejected' });
            return { sent: false as const, outcome: 'cancelled' as const };
          }
          if (isSignerUnavailable(error))
            return { sent: false as const, outcome: unsupported(deps) };
          // Non-4001: a capability/technical failure, never "you declined".
          if (isMethodUnavailable(error)) deps.reportProviderLimitation();
          dispatch({ type: 'authorization-signed' });
          dispatch({ type: 'simulation-failed', kind: classifyWriteError(error) });
          return { sent: false as const, outcome: 'failed' as const };
        }
        if (deps.isStale()) return { sent: false as const, outcome: 'failed' as const };
        dispatch({ type: 'authorization-signed' });
        deps.dispatchAccount({ type: 'authorization-signed' });
        deps.dispatchAccount({ type: 'authorization-submitted' });
        dispatch({ type: 'simulation-ok' });

        // Scope freshness at send time (§16): nonce/code/chain drift voids the
        // simulation. A failed verification read aborts too — sending on unverified scope
        // is worse than failing while nothing is broadcast, and the await must not reject
        // past the executor.
        const [freshNonce, freshCode, freshChainId] = await Promise.all([
          ports.getPendingNonce(eoa).catch(devCatchNull('[tx] freshness read failed')),
          ports.getCode(eoa).catch(devCatchNull('[tx] freshness read failed')),
          ports.getChainId().catch(devCatchNull('[tx] freshness read failed')),
        ]);
        if (freshNonce == null || freshCode == null || freshChainId == null) {
          if (deps.isStale()) return { sent: false as const, outcome: 'failed' as const };
          dispatch({ type: 'tx-reverted', kind: 'network' });
          return { sent: false as const, outcome: 'failed' as const };
        }
        if (
          needsReprepare(prepared.scope, {
            ...prepared.scope,
            chainId: freshChainId,
            nonce: freshNonce,
            accountCode: freshCode,
          })
        ) {
          dispatch({ type: 'scope-stale' });
          return { sent: false as const, outcome: 'failed' as const };
        }
        if (deps.isStale()) return { sent: false as const, outcome: 'failed' as const };

        // Shared nonce floor: the freshness re-read observes mined state, not the mempool,
        // so under RPC lag it can hand back a nonce this origin already consumed (in this
        // tab or another one). A hash returned from a prior send means the node
        // accepted that transaction — fail closed with retry guidance instead of
        // broadcasting into the same nonce. The floor is read and written under the lock;
        // resolveSessionFloor clears one whose transaction the node no longer knows after
        // the TTL, so a dropped transaction cannot deadlock every later write.
        const floor = await resolveSessionFloor(
          floorStore,
          floorKey,
          (hash) =>
            readTransactionBounded(() =>
              reader
                .getTransaction({ hash })
                .then((tx) => (tx == null ? null : { nonce: tx.nonce })),
            ),
          Date.now(),
        );
        if (floor != null && (prepared.scope.nonce < floor.nonce || freshNonce < floor.nonce)) {
          dispatch({ type: 'tx-reverted', kind: 'session-busy' });
          return { sent: false as const, outcome: 'failed' as const };
        }

        try {
          // Broadcast the simulated preparation: object identity means the same object
          // prepared above is signed and sent, with scope freshness re-checked before here.
          const hash = await ports.sendType4(prepared);
          floorStore.write(floorKey, {
            nonce: prepared.scope.nonce + 1,
            hash,
            at: Date.now(),
          });
          return { sent: true as const, hash };
        } catch (error) {
          // Dev-only diagnostics, mirroring the prepare catch: sign/broadcast failures are
          // otherwise indistinguishable (one generic reverted line).
          if (process.env.NODE_ENV !== 'production') {
            console.error('[tx] session send failed', error);
          }
          deps.dispatchAccount({ type: 'reject-authorization' });
          if (isUserRejection(error)) {
            dispatch({ type: 'user-rejected' });
            return { sent: false as const, outcome: 'cancelled' as const };
          }
          // Before isMethodUnavailable: "signer not available" also matches its /not available/.
          if (isSignerUnavailable(error))
            return { sent: false as const, outcome: unsupported(deps) };
          if (isMethodUnavailable(error)) deps.reportProviderLimitation();
          dispatch({ type: 'tx-reverted', kind: classifyWriteError(error) });
          return { sent: false as const, outcome: 'failed' as const };
        }
      },
    );
  } catch (error) {
    dispatch({ type: 'tx-reverted', kind: classifyWriteError(error) });
    return 'failed';
  }
  if (!broadcast.acquired) {
    // The predecessor never settled its provider request: fail with retry guidance
    // instead of hanging this flow behind a write it cannot cancel.
    dispatch({ type: 'tx-reverted', kind: 'session-busy' });
    return 'failed';
  }
  if (!broadcast.value.sent) return broadcast.value.outcome;
  const hash = broadcast.value.hash;
  return settleAndDispatch(deps, reader, hash, (confirmedHash) => {
    if (spec.crossChain) {
      // Source leg: recorded so the receipt link points at the only hash that exists on
      // chain; the destination arrival is a separate later event nothing on the frontend
      // waits for (LayerZero's official DVNs auto-deliver; lz-arrival.ts observes arrival).
      dispatch({ type: 'source-confirmed', hash: confirmedHash });
    }
  });
}

/**
 * Explain a batch the wallet reported as reverted on-chain. EIP-5792 receipts carry
 * a status only — no revert payload — so the same calls are replayed through
 * eth_call: a replay that reverts returns the contract's own revert data, which
 * decodes to the exact error class. When the replay executes uncapped but still fails
 * at the gas the reverted transaction actually burnt, the batch ran out of gas.
 *
 * Only a Kernel-delegated account executes the Kernel batch ABI at the EOA address.
 * Other smart accounts cannot be replayed faithfully; a plain EOA (the non-atomic
 * bridge) replays each call against its own target.
 */
async function explainBatchFailure(
  deps: ExecDeps,
  request: (args: { method: string; params?: unknown }) => Promise<unknown>,
  calls: readonly BatchExecution[],
  kernel: Hex | undefined,
  failedGasUsed?: bigint,
): Promise<RevertKind | TxErrorKind> {
  const decodeReplayError = (error: unknown): RevertKind | TxErrorKind => {
    const revertData = extractRevertData(error);
    return revertData ? decodeNestedRevert(revertData).kind : 'reverted';
  };
  let code: string | null = null;
  try {
    const raw = await request({ method: 'eth_getCode', params: [deps.eoa, 'latest'] });
    code = typeof raw === 'string' ? raw : null;
  } catch {
    code = null;
  }
  const capability = detectCodeCapability(code, kernel ?? '');
  if (capability === 'kernel-delegated') {
    const data = encodeKernelExecute(calls);
    const replay = (gas?: bigint) =>
      request({
        method: 'eth_call',
        params: [
          { from: deps.eoa, to: deps.eoa, data, ...(gas != null ? { gas: numberToHex(gas) } : {}) },
          'latest',
        ],
      });
    let replayFailure: unknown = null;
    try {
      await replay();
    } catch (error) {
      replayFailure = error;
    }
    if (replayFailure != null) return decodeReplayError(replayFailure);
    if (failedGasUsed != null) {
      try {
        await replay(failedGasUsed);
      } catch {
        return 'out-of-gas';
      }
    }
    return 'reverted';
  }
  if (capability !== 'plain-eoa') return 'reverted';
  // Plain EOA: calldata at the EOA address executes empty code and says nothing about
  // the calls, so replay each call against its own target from the same sender.
  const replayCall = (call: BatchExecution, gas?: bigint) =>
    request({
      method: 'eth_call',
      params: [
        {
          from: deps.eoa,
          to: call.target,
          data: call.callData,
          value: numberToHex(call.value),
          ...(gas != null ? { gas: numberToHex(gas) } : {}),
        },
        'latest',
      ],
    });
  let replayFailure: unknown = null;
  const replayed: BatchExecution[] = [];
  for (const call of calls) {
    try {
      await replayCall(call);
      replayed.push(call);
    } catch (error) {
      replayFailure = error;
      break;
    }
  }
  if (replayFailure != null) return decodeReplayError(replayFailure);
  if (failedGasUsed != null) {
    for (const call of replayed) {
      try {
        await replayCall(call, failedGasUsed);
      } catch {
        return 'out-of-gas';
      }
    }
  }
  return 'reverted';
}

/** The receipt that stands for the failure: the reverted leg, else the first receipt. */
function failedReceiptOf(status: CallsStatusResult): CallsReceipt | undefined {
  return status.receipts?.find((receipt) => receipt.status === '0x0') ?? status.receipts?.[0];
}

/** Gas the wallet says the reverted transaction burnt, when it reports one. */
function receiptGasUsedOf(receipt: CallsReceipt | undefined): bigint | undefined {
  const raw = receipt?.gasUsed;
  if (raw == null) return undefined;
  try {
    return BigInt(raw);
  } catch {
    return undefined;
  }
}

/** EIP-5792 wallet_sendCalls batch (external wallets; the wallet owns the upgrade). */
export async function runCalls(spec: WriteSpec, deps: ExecDeps): Promise<WriteOutcome> {
  const calls = spec.calls;
  if (!calls || calls.length === 0) return unsupported(deps);
  const { provider, eoa, dispatch } = deps;
  const request = (args: { method: string; params?: unknown }) => provider.request(args);
  const atomic = await resolveAtomicCalls(deps.provider, deps.chain.id, eoa);
  if (!atomic) {
    // One method missing on this wallet, not a broken provider: do not poison the
    // account centre's capability gate.
    return unsupported(deps);
  }
  if (deps.isStale()) return 'failed';
  dispatch({ type: 'preflight-ok' });
  let batchId: string | null;
  try {
    const response = await request({
      method: 'wallet_sendCalls',
      params: sendCallsParams({
        from: eoa,
        chain: deps.chain,
        calls: calls.map(executionToCall),
      }),
    });
    batchId = sendCallsId(response);
  } catch (error) {
    if (isUserRejection(error)) {
      dispatch({ type: 'user-rejected' });
      return 'cancelled';
    }
    if (isMethodUnavailable(error)) {
      forgetAtomicCalls(deps.provider, deps.chain.id, eoa);
      return unsupported(deps);
    }
    dispatch({ type: 'tx-reverted', kind: classifyWriteError(error) });
    return 'failed';
  }
  if (batchId == null) {
    dispatch({ type: 'tx-reverted', kind: 'unknown' });
    return 'failed';
  }
  dispatch({ type: 'calls-submitted', batchId });
  const status = await pollCallsStatus(request, batchId);
  // Deadline hit: the bundle may still land — keep Confirming… and report 'pending'
  // instead of fabricating a cancellation. Checked before staleness: a reset does not turn
  // a still-unknown bundle into a failure either.
  if (status.status === 'timeout') return 'pending';
  const stale = deps.isStale();
  if (status.status === 'failure') {
    // The batch landed and reverted on-chain (wallet 400/500 + reverted receipt): this
    // is the batch's own revert class, not a wallet-side infrastructure failure. The
    // receipt hash replaces the bundle id — the failure dialog links the real revert.
    const failed = failedReceiptOf(status);
    const hash = failed?.transactionHash ?? null;
    if (!stale) {
      dispatch({
        type: 'tx-reverted',
        kind: await explainBatchFailure(
          deps,
          request,
          calls,
          spec.kernel,
          receiptGasUsedOf(failed),
        ),
        hash,
      });
    }
    return 'failed';
  }
  if (status.status === 'success') {
    // Mixed/partial batches must not read as a clean success (atomic is requested, but
    // the wallet is the authority; a reverted leg is a failure).
    const reverted = status.receipts?.some((receipt) => receipt.status === '0x0');
    if (reverted) {
      const failed = failedReceiptOf(status);
      const hash = failed?.transactionHash ?? null;
      if (!stale) {
        dispatch({
          type: 'tx-reverted',
          kind: await explainBatchFailure(
            deps,
            request,
            calls,
            spec.kernel,
            receiptGasUsedOf(failed),
          ),
          hash,
        });
      }
      return 'failed';
    }
    // No receipts (some wallets omit them): there is no on-chain hash to link.
    // A bundle id is not a transaction hash — carry null so the receipt UI hides
    // the explorer row instead of pointing at `${explorer}/tx/<bundleId>`.
    const receipt = status.receipts?.[0];
    const hash = receipt?.transactionHash ?? null;
    // Echo rows decode the receipt's event logs: 5792 receipts carry them on wallets that
    // report logs; when absent, ONE chain-pinned by-hash read fills the gap (the injected
    // port owns the retry — the executor stays single-attempt, and a miss degrades the
    // echo rows to their quotes, never blocks the dialog).
    let logs = receipt?.logs;
    if (logs == null && hash != null) {
      logs = (await deps.readReceiptByHash?.({ chainId: spec.expectedChainId, hash })) ?? undefined;
    }
    // Cross-chain: same split as the Kernel session path — the source batch concludes
    // the dialog lifecycle; the arrival leg stays recorded in the crossChain context.
    if (spec.crossChain && !stale && hash != null) {
      dispatch({ type: 'source-confirmed', hash });
    }
    if (!stale) {
      dispatch({
        type: 'receipt-success',
        hash,
        ...(logs != null ? { logs } : {}),
      });
    }
    return 'confirmed';
  }
  if (!stale) dispatch({ type: 'tx-reverted', kind: 'unknown' });
  return 'failed';
}
