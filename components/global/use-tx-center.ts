'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Hex } from 'viem';

import { getClientChainConfig } from '@/lib/web3/chains';
import { requireWritableChain } from '@/lib/web3/capability-guard';
import { getBrowserReadClient } from '@/lib/web3/browser-rpc';
import type { ReceiptLogView } from '@/lib/web3/transfer-receipt';
import {
  getActiveEip1193Provider,
  isWeb3Configured,
  useActiveEip1193Provider,
} from '@/lib/web3/active-provider';
import {
  INITIAL_TX_CONTEXT,
  reduceTx,
  txDisplayOf,
  type TxContext,
  type TxDisplay,
  type TxEvent,
} from '@/lib/web3/tx-center';
import {
  resolveAtomicCalls,
  runCalls,
  runDirect,
  runSession,
  type ExecDeps,
  type WriteOutcome,
  type WriteSpec,
} from '@/lib/web3/tx-executor';
import { routeWrite, type WalletKind } from '@/lib/web3/write-route';
import {
  buildAuthorizationRequest,
  type AuthorizationRequest,
  type SignedAuthorization,
} from '@/lib/web3/type4-pipeline';
import { detectCodeCapability } from '@/lib/web3/account';
import { classifyTxAction, isTxHash, sanitizeTxSummary } from '@/lib/web3/tx-activity-journal';

import { useComplianceGate } from '@/components/compliance/compliance-gate-provider';
import {
  attachTxActivityHash,
  discardTxActivity,
  settleTxActivity,
  startTxActivity,
} from './tx-activity';
import { useAccountCenter } from './use-account-center'
import { usePageChain } from './page-chain-provider';
import { useWalletAuthorization, useWalletList } from './use-privy-wallet';
import { notifyVerseWrite } from './verse-write-signal';
import { invalidateGasPrewarms } from './use-gas-quote';
import { invalidateWritePrewarms } from './write-prewarm';

export type { WriteOutcome, WriteSpec } from '@/lib/web3/tx-executor';

export type WriteFlow = {
  context: TxContext;
  display: TxDisplay;
  /** A write is staged, running or holding a terminal state. */
  active: boolean;
  /** Direct EOA write, no review panel (§29: faucet claims). */
  executeDirect: (spec: WriteSpec) => Promise<WriteOutcome>;
  /**
   * Review-less execution (§29): the wallet-appropriate path for the same spec.
   * Embedded wallets walk the Kernel type-4 pipeline; external wallets run the 5792
   * legs in their own prompt (no authorization signing, no review UI).
   */
  executeSession: (spec: WriteSpec) => Promise<WriteOutcome>;
  /**
   * Fee-preview sizing input: when the active account is a plain EOA, sign the authorization
   * this write will carry so the node can price the delegated batch. The send re-signs at its
   * own nonce; an authorization is inert until a transaction carries it. null = the account
   * already carries a delegation, so no preview is needed. Throws when signing fails.
   */
  previewAuthorization: (
    kernel: Hex,
    /** The chain the write targets — the authorization is chain-pinned (EIP-7702) */
    chainId: number,
  ) => Promise<{ authorization: SignedAuthorization; nonce: number } | null>;
  reset: () => void;
  running: boolean;
  /** Execution wallet kind: embedded (Privy) signs straight into the Kernel pipeline;
   *  external wallets carry their own confirmation UI. `unknown` = address known but the
   *  wallet list has not resolved it yet (treated as embedded, the pre-refactor default). */
  walletKind: WalletKind;
};

/**
 * Transaction-center hook: state machine, re-entrancy lock, run generation and the one
 * wallet router. All wallet-execution logic lives in lib/web3/tx-executor.ts (pure,
 * port-injected); this hook only wires React state and Privy's signer into it.
 *
 * Routing (`routeWrite` in lib/web3/write-route.ts):
 * - direct → plain EOA write.
 * - Privy embedded / unknown (wallet list not ready) → Kernel type-4.
 * - external → EIP-5792 wallet_sendCalls when the spec carries `calls`, else unsupported.
 */
export function useTxCenter(): WriteFlow {
  const center = useAccountCenter();
  const compliance = useComplianceGate();
  const router = useRouter();
  const { signAuthorization } = useWalletAuthorization();
  const { wallets } = useWalletList();
  const walletKind = useMemo<WalletKind>(() => {
    const address = center.address?.toLowerCase();
    if (!address) return 'unknown';
    const wallet = wallets.find((entry) => entry.address.toLowerCase() === address);
    if (!wallet) return 'unknown';
    return wallet.walletClientType === 'privy' ? 'embedded' : 'external';
  }, [center.address, wallets]);
  const walletKindRef = useRef<WalletKind>(walletKind);
  walletKindRef.current = walletKind;
  const liveAddressRef = useRef<string | null>(center.address);
  liveAddressRef.current = center.address;
  const liveConnectedRef = useRef<boolean>(center.connected);
  liveConnectedRef.current = center.connected;
  const unmountedRef = useRef(false);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  // The 5792 capability probe is a full wallet round trip (seconds on some wallet builds)
  // whose answer does not change during a connection. Run it once the connection settles so
  // the first write does not pay it between Confirm and the prompt.
  const activeProvider = useActiveEip1193Provider();
  const { pageChainId } = usePageChain();
  useEffect(() => {
    const address = center.address as Hex | null;
    if (walletKind !== 'external' || activeProvider == null || address == null) return;
    void resolveAtomicCalls(activeProvider, pageChainId, address);
  }, [walletKind, activeProvider, center.address, pageChainId]);

  const [context, setContext] = useState<TxContext>(INITIAL_TX_CONTEXT);
  const [active, setActive] = useState(false);
  const [running, setRunning] = useState(false);
  // Synchronous re-entrancy lock: React state lands a render late, so two clicks in the
  // same tick would both pass a state-based guard and send twice.
  const runningRef = useRef(false);
  // Run generation: begin/reset/cancel bump it so a stale async continuation can never
  // write into a reset or a newer flow.
  const runSeqRef = useRef(0);
  // Last hash the flow dispatched (tx-signed / receipt-success) — the post-write server
  // refresh gates subgraph freshness on the write's OWN block, which needs the receipt.
  const lastHashRef = useRef<string | null>(null);

  const dispatch = useCallback((event: TxEvent) => {
    if (
      (event.type === 'tx-signed' || event.type === 'receipt-success') &&
      'hash' in event &&
      event.hash
    ) {
      lastHashRef.current = event.hash;
    }
    setContext((current) => reduceTx(current, event));
  }, []);

  const signType4Authorization = useCallback(
    async (request: AuthorizationRequest, walletAddress: Hex): Promise<SignedAuthorization> => {
      const signed = await signAuthorization(
        {
          contractAddress: request.contractAddress,
          chainId: request.chainId,
          nonce: request.nonce,
          executor: 'self',
        },
        { address: walletAddress },
      );
      return {
        chainId: signed.chainId,
        address: signed.address,
        nonce: signed.nonce,
        r: signed.r,
        s: signed.s,
        yParity: signed.yParity,
        v: (signed as { v?: bigint }).v,
      };
    },
    [signAuthorization],
  );

  const begin = useCallback(
    (spec: WriteSpec) => {
      runSeqRef.current += 1;
      // A run that never dispatches a real hash (5792 wallets that omit receipts) must not
      // inherit the previous run's hash: the post-write gate would poll/refresh the wrong block.
      lastHashRef.current = null;
      setActive(true);
      dispatch({ type: 'begin', review: spec.review ?? null, chainId: spec.expectedChainId });
    },
    [dispatch],
  );

/**
 * One locked execution: resolves provider/chain, builds the injected deps, routes by
 * wallet kind. The per-instance lock stops re-entrant clicks in THIS dialog; concurrent
 * flows across dialogs serialize on the executor's module session lock (per chain+eoa,
 * prepare → broadcast) so two prepares cannot share one tx nonce. The lock is released
 * only when the wallet call actually settles.
 */
  const run = useCallback(
    async (spec: WriteSpec, kind: WalletKind): Promise<WriteOutcome> => {
      const provider = getActiveEip1193Provider();
      const address = center.address;
      if (!provider || !address || !isWeb3Configured()) {
        dispatch({ type: 'tx-reverted', kind: 'unknown' });
        return 'failed';
      }
      if (runningRef.current) return 'pending';
      // Active-environment write gate: a spec for a chain outside the current environment
      // (or one whose manifest did not certify `write`) fails closed before any wallet call.
      try {
        requireWritableChain(spec.expectedChainId);
      } catch {
        dispatch({ type: 'tx-reverted', kind: 'wrong-network' });
        return 'failed';
      }
      // Route on the chain the spec was assembled for, not the cached wallet chainId: that
      // cache is what lags behind an in-wallet switch, and routing on it would hand a batch
      // built for one chain to a wallet sitting on another. Preparation verified the provider
      // answered this chain, so the spec is the stronger truth.
      const resolved = getClientChainConfig(spec.expectedChainId);
      if (resolved.status !== 'ok') {
        dispatch({ type: 'tx-reverted', kind: 'unknown' });
        return 'failed';
      }
      // A send begins now: products prewarmed for OTHER drafts are already stale (nonce,
      // balance, allowance are about to move), so drop them before anything is broadcast.
      invalidateGasPrewarms();
      invalidateWritePrewarms();
      runningRef.current = true;
      setRunning(true);
      const seq = runSeqRef.current;
      const activityId = startTxActivity({
        account: address,
        chainId: spec.expectedChainId,
        action: classifyTxAction(spec),
        summary: sanitizeTxSummary(spec.review?.inputs),
      });
      let activitySettled = false;
      let activityHasHash = false;
      const dispatchWithActivity = (event: TxEvent): void => {
        dispatch(event);
        if (event.type === 'tx-signed' || event.type === 'source-confirmed') {
          if (isTxHash(event.hash)) {
            activityHasHash = true;
            attachTxActivityHash(activityId, event.hash);
          }
        } else if (event.type === 'receipt-success') {
          activitySettled = true;
          settleTxActivity(activityId, { status: 'confirmed', txHash: event.hash });
        } else if (event.type === 'tx-reverted') {
          activitySettled = true;
          settleTxActivity(activityId, {
            status: 'failed',
            txHash: event.hash,
            errorKind: event.kind,
          });
        } else if (event.type === 'simulation-failed') {
          activitySettled = true;
          settleTxActivity(activityId, { status: 'failed', errorKind: event.kind });
        } else if (event.type === 'tx-replaced') {
          activitySettled = true;
          settleTxActivity(activityId, {
            status: 'failed',
            txHash: event.hash,
            errorKind: 'replaced',
          });
        } else if (event.type === 'user-rejected') {
          activitySettled = true;
          if (activityHasHash) {
            settleTxActivity(activityId, { status: 'failed', errorKind: 'replaced' });
          } else {
            discardTxActivity(activityId);
          }
        } else if (event.type === 'wallet-unsupported') {
          activitySettled = true;
          discardTxActivity(activityId);
        }
      };
      const deps: ExecDeps = {
        provider,
        eoa: address as Hex,
        chain: resolved.config.viemChain,
        dispatch: dispatchWithActivity,
        dispatchAccount: center.dispatchAccount,
        reportProviderLimitation: center.reportProviderLimitation,
        signAuthorization: signType4Authorization,
        readReceiptByHash,
        isStale: () => seq !== runSeqRef.current,
      };
      let outcome: WriteOutcome = 'failed';
      try {
        switch (routeWrite(spec, kind)) {
          case 'direct':
            outcome = await runDirect(
              spec as WriteSpec & { direct: NonNullable<WriteSpec['direct']> },
              deps,
            );
            break;
          case 'calls':
            outcome = await runCalls(spec, deps);
            break;
          case 'session':
            outcome = await runSession(spec, deps);
            break;
          case 'unsupported':
            dispatchWithActivity({ type: 'wallet-unsupported' });
            outcome = 'unsupported';
        }
      } finally {
        if (!activitySettled) {
          if (outcome === 'confirmed') {
            settleTxActivity(activityId, { status: 'confirmed' });
          } else if ((outcome === 'cancelled' || outcome === 'unsupported') && !activityHasHash) {
            discardTxActivity(activityId);
          } else if (outcome !== 'pending') {
            settleTxActivity(activityId, { status: 'failed', errorKind: 'unknown' });
          }
        }
        runningRef.current = false;
        setRunning(false);
        // The send moved the nonce / balance / allowance: any fee or spec prewarmed for a
        // write the user is still drafting describes a state that no longer holds.
        invalidateGasPrewarms();
        invalidateWritePrewarms();
      }
      // Central post-write refresh: any flow whose spec declares `writeScope` gets its
      // dependent data converged. Wiring it HERE — not per dialog — is what stops the
      // stale-numbers class of bug from reappearing on future write surfaces. The write's
      // own hash rides along so the freshness gate targets the receipt block (no overshoot
      // past the write into a perpetually head-trailing index).
      // A reset generation abandons the live flow: its settled outcome still goes back to
      // the caller, but the central refresh must not fire on it — lastHashRef (written by
      // tx-signed, which runCalls never dispatches) can still point at an earlier write.
      if (outcome === 'confirmed' && !deps.isStale() && spec.writeScope) {
        const scope = spec.writeScope;
        const txHash = lastHashRef.current;
        // Client-side twin of the central refresh: mounted personal-value probes re-read
        // once the browser RPC can serve the write's receipt (verse-write-signal). Portfolio
        // values are client-side reads entirely, so for the portfolio scope this probe
        // re-run IS the convergence — no server refresh exists. The write's chain and hash
        // ride along so the poll targets the right chain; the shared refund flow retires its
        // own row from the confirmed outcome, independent of this re-read.
        notifyVerseWrite({
          chainId: scope.chainId,
          ...(scope.kind === 'verse'
            ? {
                verseId: scope.verseId,
                ...(scope.stageOnly ? { stageOnly: scope.stageOnly } : {}),
              }
            : {}),
          ...(txHash ? { txHash } : {}),
        });
        if (scope.kind === 'verse') {
          // Route fetch, not a Server Action: the convergence (subgraph gate → invalidate →
          // prime) must not queue behind an unrelated in-flight action on this client.
          void fetch('/api/verse-write-refresh', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              chainId: scope.chainId,
              verseId: scope.verseId,
              ...(txHash ? { txHash } : {}),
              // Stage-advance writes gate on the served stage (see write-refresh-core): the
              // subgraph index has nothing to offer for a write that moves no graph value.
              ...(scope.stageOnly ? { stageOnly: scope.stageOnly } : {}),
            }),
          })
            .catch(() => undefined)
            .finally(() => router.refresh());
        }
      }
      return outcome;
    },
    [center, dispatch, router, signType4Authorization],
  );

  const runRef = useRef(run);
  runRef.current = run;
  const gatingRef = useRef(false);

  // The wallet's own confirm screen is the only review — executeSession/executeDirect go
  // straight to the wallet (no site-side confirm step).

  const reset = useCallback(() => {
    runSeqRef.current += 1;
    setActive(false);
    setRunning(false);
    // Do NOT clear runningRef here: an in-flight wallet request cannot be cancelled, and
    // re-enabling the guard would let a reopened dialog send a second batch. The runner's
    // finally clears it when the wallet call actually settles.
    setContext(INITIAL_TX_CONTEXT);
  }, []);

  const awaitComplianceGate = useCallback(
    async (spec: WriteSpec): Promise<'proceed' | 'cancelled' | 'pending'> => {
      const seqBeforeGate = runSeqRef.current;
      const initialAddress = liveAddressRef.current?.toLowerCase() ?? null;
      gatingRef.current = true;
      let accepted: boolean;
      try {
        accepted = await compliance.ensureAccepted();
      } finally {
        gatingRef.current = false;
      }
      if (!accepted) return 'cancelled';
      if (runningRef.current) return 'pending';
      const liveAddress = liveAddressRef.current?.toLowerCase() ?? null;
      if (
        unmountedRef.current ||
        runSeqRef.current !== seqBeforeGate ||
        liveConnectedRef.current === false ||
        !isWeb3Configured() ||
        initialAddress == null ||
        liveAddress == null ||
        liveAddress !== initialAddress ||
        (spec.deadline > 0 && Date.now() / 1000 > spec.deadline)
      ) {
        return 'cancelled';
      }
      return 'proceed';
    },
    [compliance],
  );

  const executeDirect = useCallback(
    async (spec: WriteSpec): Promise<WriteOutcome> => {
      if (!spec.direct || runningRef.current) return 'failed';
      if (gatingRef.current) return 'pending';
      if (compliance.status !== 'accepted') {
        const gate = await awaitComplianceGate(spec);
        if (gate !== 'proceed') return gate;
      }
      begin(spec);
      return runRef.current(spec, walletKindRef.current);
    },
    [awaitComplianceGate, begin, compliance.status],
  );

  const executeSession = useCallback(
    async (spec: WriteSpec): Promise<WriteOutcome> => {
      if (runningRef.current || gatingRef.current) return 'pending';
      if (compliance.status !== 'accepted') {
        const gate = await awaitComplianceGate(spec);
        if (gate !== 'proceed') return gate;
      }
      begin(spec);
      return runRef.current(spec, walletKindRef.current);
    },
    [awaitComplianceGate, begin, compliance.status],
  );

  const previewAuthorization = useCallback(
    async (
      kernel: Hex,
      requestedChainId: number,
    ): Promise<{ authorization: SignedAuthorization; nonce: number } | null> => {
      if (unmountedRef.current) return null;
      const accepted = await compliance.ensureAccepted();
      if (!accepted || unmountedRef.current) return null;
      const address = liveAddressRef.current as Hex | null;
      const provider = getActiveEip1193Provider();
      if (!liveConnectedRef.current || !isWeb3Configured() || !address || !provider) return null;
      const chainId = requestedChainId;
      const code = (await provider.request({
        method: 'eth_getCode',
        params: [address, 'latest'],
      })) as Hex;
      if (detectCodeCapability(code, kernel) !== 'plain-eoa') return null;
      const pending = Number(
        await provider.request({ method: 'eth_getTransactionCount', params: [address, 'pending'] }),
      );
      return {
        authorization: await signType4Authorization(
          buildAuthorizationRequest({ kernel, chainId, authNonce: pending + 1 }),
          address,
        ),
        nonce: pending,
      };
    },
    [compliance, signType4Authorization],
  );

  return {
    context,
    display: txDisplayOf(active ? context.state : null, context.txHash),
    active,
    executeDirect,
    executeSession,
    previewAuthorization,
    reset,
    running,
    walletKind,
  };
}

/**
 * 5792 receipts without logs: one chain-pinned browser-RPC read fills the echo gap. This
 * is the UI layer's single sanctioned receipt re-read — the retry/backoff lives here so
 * the executor stays single-attempt. Null after the budget = echo rows keep their quotes.
 */
async function readReceiptByHash(input: {
  chainId: number;
  hash: Hex;
}): Promise<readonly ReceiptLogView[] | null> {
  const client = getBrowserReadClient(input.chainId);
  if (!client) return null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const receipt = await client.getTransactionReceipt({ hash: input.hash });
      return receipt.logs as readonly ReceiptLogView[];
    } catch {
      // Public nodes may not have indexed the bundle's block yet: back off and retry.
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  return null;
}

/**
 * A confirmed write clears the caller's amount inputs (failed/cancelled keeps them for
 * retry/revise). `display` stays 'confirmed' until reset, so the clear runs once per
 * landing; `clear` is kept in a ref, so callers can pass an inline closure.
 */
export function useClearOnConfirmed(display: TxDisplay, clear: () => void): void {
  const clearRef = useRef(clear);
  clearRef.current = clear;
  useEffect(() => {
    if (display === 'confirmed') clearRef.current();
  }, [display]);
}
