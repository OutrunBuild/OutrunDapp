'use client';

import { useEffect, useState } from 'react';
import { createPublicClient, custom, formatUnits, type Chain, type Hex } from 'viem';

import type { Locale } from '@/lib/data/site-data';
import { psmAbi } from '@/lib/web3/abis';
import { executionChainId, getClientChainConfig } from '@/lib/web3/chains';
import { getActiveEip1193Provider } from '@/lib/web3/active-provider';
import { getBrowserReadClient } from '@/lib/web3/browser-rpc';
import { encodeKernelExecute } from '@/lib/web3/kernel';
import { toBaseUnits } from '@/lib/web3/base-units';
import {
  approvalCall,
  psmMintCall,
  psmRedeemCall,
} from '@/lib/web3/session-actions';

import {
  readAllowances,
  readErc20Meta,
  type ContractReader,
} from '@/lib/web3/execution-reads';
import { useAccountCenter } from './use-account-center';
import { usePageChain } from './page-chain-provider';
import { useEnsureExecutionChain } from './use-execution-chain';
import { useTxConfirm } from './tx-confirm-dialog';
import { useTxCenter, type WriteSpec } from './use-tx-center';
import { specMatches } from './write-prewarm';

/**
 * Both directions' allowance over the wallet provider, probed only while the wallet sits on
 * `chainId`: the provider serves no other chain, and stamping another chain's legs with this
 * chain id would let the click skip a required approval. Check-then-read — the live chain is
 * probed again once the reads land, and a wallet chain move inside the window drops them.
 */
async function warmAllowances(
  provider: NonNullable<ReturnType<typeof getActiveEip1193Provider>>,
  chain: Chain,
  eoa: Hex,
  reserveToken: Hex,
  uAsset: Hex,
  psm: Hex,
  chainId: number,
): Promise<Partial<Record<Hex, bigint>>> {
  const client = createPublicClient({
    chain,
    transport: custom({ request: provider.request }),
  });
  const reader: ContractReader = {
    read: (readParams) => client.readContract(readParams) as Promise<unknown>,
  };
  const [reserveAllowance, uAssetAllowance] = await Promise.all([
    readAllowances(reader, eoa, [{ token: reserveToken, spender: psm }])
      .then(([value]) => value)
      .catch(() => null),
    readAllowances(reader, eoa, [{ token: uAsset, spender: psm }])
      .then(([value]) => value)
      .catch(() => null),
  ]);
  const liveAfter = Number.parseInt(String(await provider.request({ method: 'eth_chainId' })), 16);
  if (liveAfter !== chainId) return {};
  const allowance: Partial<Record<Hex, bigint>> = {};
  if (reserveAllowance != null) allowance[reserveToken] = reserveAllowance;
  if (uAssetAllowance != null) allowance[uAsset] = uAssetAllowance;
  return allowance;
}

/**
 * Shared PSM face-value swap flow (Faucet Get-UUSD dialog + Portfolio Mint dialog).
 * Static reads (PSM pair addresses, token decimals) are pre-read once per account/chain
 * over the browser RPC — wallet-independent, so they warm whatever chain the wallet sits on —
 * and cached; the click path only probes the mutable allowance over the wallet provider and
 * fires the wallet.
 * The review object is a state-machine anchor only: no estimateGas/balance read happens on
 * the click path (a rendered fee row comes from useGasQuote inside the review dialogs).
 * The two dialogs keep their own copy and layout; only the pipeline is shared.
 */
export function usePsmSwap(
  locale: Locale,
  uAssetSymbol: string,
  /** Execution chain the host dialog picked (portfolio Mint); absent = the page chain
   *  (faucet, where the header selector owns the chain). */
  chainIdOverride?: number | null,
) {
  const center = useAccountCenter();
  const { pageChainId } = usePageChain();
  const targetChainId = chainIdOverride ?? pageChainId;
  const ensureExecutionChain = useEnsureExecutionChain();
  const { connected, connectAction: toggle } = center;
  const tx = useTxCenter();
  const confirm = useTxConfirm(locale, tx);
  const [resolving, setResolving] = useState(false);
  const [resolveFailed, setResolveFailed] = useState(false);
  // Wallet refused/failed the EIP-7702 authorization before any popup: a capability gap
  // (e.g. MetaMask without 7702 signing), not a user decline.
  const [walletUnsupported, setWalletUnsupported] = useState(false);
  /** The wallet accepted the flow but the execution failed (revert, RPC, gas). */
  const [executionFailed, setExecutionFailed] = useState(false);
  const [pairCache, setPairCache] = useState<{
    chainId: number;
    address: string;
    reserveToken: Hex;
    uAsset: Hex;
    reserveDecimals: number;
    uAssetDecimals: number;
    /** Last probed allowance per pay token (stale-ok: only skips a probe when it already covers). */
    allowance: Partial<Record<Hex, bigint>>;
  } | null>(null);

  const executionReady =
    center.source === 'real' &&
    connected &&
    targetChainId != null &&
    center.address != null;

  // A wallet/chain switch may bring a 7702-capable account; clear the stale capability
  // failure so the CTA is not left permanently disabled.
  useEffect(() => {
    setWalletUnsupported(false);
  }, [center.address, targetChainId]);

  // Pre-read static PSM data once the account/chain is known (async-* waterfall rule:
  // independent reads in one Promise.all, started before the click so the click path
  // needs only the mutable allowance probe). The pair addresses and decimals are deployment
  // constants: they ride the browser RPC, which serves this chain whatever chain the wallet
  // sits on. The mutable allowance stays on the wallet provider — the channel the click reads
  // it on — and is warmed only while the wallet sits on this chain.
  useEffect(() => {
    if (center.source !== 'real' || !connected || targetChainId == null || center.address == null) {
      setPairCache(null);
      return;
    }
    const provider = getActiveEip1193Provider();
    const chainId = executionChainId(targetChainId);
    const eoa = center.address;
    const resolved = getClientChainConfig(chainId);
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return;
    const psm = resolved.config.contracts.addresses[`OutrunPSM.${uAssetSymbol}`] as
      | Hex
      | undefined;
    if (!psm) return;
    // Without a browser endpoint the statics have no wallet-independent channel: the cache
    // stays cold and the click reads them inline.
    const browser = getBrowserReadClient(chainId);
    if (!browser) return;
    let cancelled = false;
    const staticReader: ContractReader = {
      read: (readParams) => browser.readContract(readParams) as Promise<unknown>,
    };
    void (async () => {
      try {
        // The wallet's live chain is probed beside the pair: only a wallet already on this
        // chain gets its allowances warmed, in the decimals' round over the wallet provider.
        const [[reserveToken, uAsset], live] = await Promise.all([
          Promise.all([
            staticReader.read({ address: psm, abi: psmAbi, functionName: 'reserveToken' }),
            staticReader.read({ address: psm, abi: psmAbi, functionName: 'uAsset' }),
          ]) as Promise<[Hex, Hex]>,
          provider
            ? provider
                .request({ method: 'eth_chainId' })
                // A wallet that answers nothing (locked, reconnecting) only forgoes the
                // allowance warm-up: the statics are this read's to give regardless.
                .then((value) => Number.parseInt(String(value), 16))
                .catch(() => null)
            : Promise.resolve(null),
        ]);
        const [{ decimals: reserveDecimals }, { decimals: uAssetDecimals }, allowance] =
          await Promise.all([
            readErc20Meta(staticReader, reserveToken),
            readErc20Meta(staticReader, uAsset),
            // A wallet chain move or a failed re-probe leaves the statics in place with no
            // warmed allowance — the click probes it.
            provider != null && live === chainId
              ? warmAllowances(
                  provider,
                  resolved.config.viemChain,
                  eoa as Hex,
                  reserveToken,
                  uAsset,
                  psm,
                  chainId,
                ).catch(() => ({}))
              : {},
          ]);
        if (!cancelled) {
          setPairCache({
            chainId,
            address: eoa,
            reserveToken,
            uAsset,
            reserveDecimals,
            uAssetDecimals,
            allowance,
          });
        }
      } catch {
        if (!cancelled) setPairCache(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [center.source, connected, targetChainId, center.address, uAssetSymbol]);

  type Labels = { paySymbol: string; outSymbol: string; feeText: string }
  type PairInfo = {
    reserveToken: Hex
    uAsset: Hex
    reserveDecimals: number
    uAssetDecimals: number
  }
  type Prepared = { spec: WriteSpec; chainId: number; pair: PairInfo }
  type StartOptions = {
    previewQuote?: boolean
    /** Receipt-echo pair resolved on the click path (needed until the pre-read lands — or
     *  for a chain with no browser endpoint, where it never does). */
    onResolvedPair?: (pair: PairInfo) => void
    /** A spec prewarmed while the draft was still (Layer 2). Used only when it was built
     *  for the chain this click executes on. */
    prepared?: Prepared
    /** Layer 2 click path: resolve the prewarmed product AFTER the wallet has been aligned,
     *  so a cold build reads the chain the send will execute on. */
    resolvePrepared?: () => Promise<Prepared | null>
  }

  /**
   * Reads + batch assembly for one draft. No chain alignment and no failure UI: the click
   * calls it after aligning the wallet, the background prewarm calls it while the user is
   * still typing. Returns null when the deployment cannot serve this write (the click shows
   * the failure; a prewarm stays quiet).
   */
  async function prepare(
    mode: 'mint' | 'redeem',
    amount: string,
    labels: Labels,
    options?: Pick<StartOptions, 'previewQuote'>,
  ): Promise<Prepared | null> {
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || !eoa || targetChainId == null) return null
    const chainId = executionChainId(targetChainId)
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null
    const contracts = resolved.config.contracts.addresses
    const psm = contracts[`OutrunPSM.${uAssetSymbol}`] as Hex | undefined
    const kernel = resolved.config.kernel7702Implementation as Hex
    if (!psm) return null
    // Static pair data comes from the pre-read cache; only the mutable allowance is
    // probed on the click path. A missing cache (pre-read still in flight, or no browser
    // endpoint for the chain) falls back to the same reads inline so the click never dead-ends.
    let reserveToken: Hex
    let uAsset: Hex
    let reserveDecimals: number
    let uAssetDecimals: number
    // The pay leg's allowance when the pair had to be read inline: it depends on the pair
    // addresses alone, so it rides beside the decimals instead of waiting a round for them.
    let inlineAllowance: bigint | null = null
    if (
      pairCache != null &&
      pairCache.chainId === chainId &&
      pairCache.address.toLowerCase() === eoa.toLowerCase()
    ) {
      reserveToken = pairCache.reserveToken
      uAsset = pairCache.uAsset
      reserveDecimals = pairCache.reserveDecimals
      uAssetDecimals = pairCache.uAssetDecimals
    } else {
      const warmClient = createPublicClient({
        chain: resolved.config.viemChain,
        transport: custom({ request: provider.request }),
      })
      const warmReader: ContractReader = {
        read: (readParams) => warmClient.readContract(readParams) as Promise<unknown>,
      }
      const [warmReserve, warmUAsset] = (await Promise.all([
        warmReader.read({ address: psm, abi: psmAbi, functionName: 'reserveToken' }),
        warmReader.read({ address: psm, abi: psmAbi, functionName: 'uAsset' }),
      ])) as [Hex, Hex]
      reserveToken = warmReserve
      uAsset = warmUAsset
      const inlinePayToken = mode === 'mint' ? reserveToken : uAsset
      const [reserveMeta, uAssetMeta, probedAllowance] = await Promise.all([
        readErc20Meta(warmReader, reserveToken),
        readErc20Meta(warmReader, uAsset),
        readAllowances(warmReader, eoa, [{ token: inlinePayToken, spender: psm }]).then(
          ([value]) => value ?? null,
        ),
      ])
      reserveDecimals = reserveMeta.decimals
      uAssetDecimals = uAssetMeta.decimals
      inlineAllowance = probedAllowance
    }
    const payDecimals = mode === 'mint' ? reserveDecimals : uAssetDecimals
    const client = createPublicClient({
      chain: resolved.config.viemChain,
      transport: custom({ request: provider.request }),
    })
    const reader: ContractReader = {
      read: (readParams) => client.readContract(readParams) as Promise<unknown>,
    }
    const payToken = (mode === 'mint' ? reserveToken : uAsset) as Hex
    const amountIn = toBaseUnits(amount, payDecimals)
    if (amountIn === 0n) throw new Error('typed amount below one base unit')
    // Allowance: reuse the warmed value when it already covers, otherwise probe once.
    // Either way refresh silently in the background so the next click is warmer —
    // the popup never waits for this read. Every write is chain/account-guarded: a
    // cross-chain Mint may replace the cache while a read is in flight, and the PSM/
    // token addresses are identical across testnets, so an unguarded merge would leak
    // chain A's allowance into chain B and skip a required approval.
    const allowanceCacheKey =
      pairCache != null &&
      pairCache.chainId === chainId &&
      pairCache.address.toLowerCase() === eoa.toLowerCase()
        ? pairCache
        : null
    const mergeAllowance = (token: Hex, value: bigint): void => {
      setPairCache((prev) =>
        prev != null &&
        prev.chainId === chainId &&
        prev.address.toLowerCase() === eoa.toLowerCase()
          ? { ...prev, allowance: { ...prev.allowance, [token]: value } }
          : prev,
      )
    }
    const cachedAllowance = allowanceCacheKey?.allowance[payToken]
    let allowance: bigint
    if (inlineAllowance != null) {
      allowance = inlineAllowance
      // A pre-read that landed while this build was reading still gets the value: the next
      // click on a covering allowance then skips its probe.
      mergeAllowance(payToken, inlineAllowance)
    } else if (cachedAllowance != null && cachedAllowance >= amountIn) {
      allowance = cachedAllowance
      const refreshReader: ContractReader = {
        read: (readParams) => client.readContract(readParams) as Promise<unknown>,
      }
      void readAllowances(refreshReader, eoa, [{ token: payToken, spender: psm }])
        .then(([fresh]) => mergeAllowance(payToken, fresh!))
        .catch(() => undefined)
    } else {
      ;[allowance] = await readAllowances(reader, eoa, [{ token: payToken, spender: psm }])
      mergeAllowance(payToken, allowance)
    }
    const approval = allowance < amountIn ? approvalCall(payToken, psm, amountIn) : undefined
    const action =
      mode === 'mint' ? psmMintCall(psm, eoa, amountIn) : psmRedeemCall(psm, eoa, amountIn)
    const calls = approval ? [approval, action] : [action]
    // PSM mint/redeem are direct contract calls: the Kernel batch carries the approval
    // and the action only. The Hook session guards are swap-only (hook beforeSwap reads
    // activePrincipal; PSM never routes through a hook pool) — wrapping PSM in
    // begin/end adds a revert surface (beginAccountSession rejects callers without code)
    // for no protection. External wallets already send these same legs via 5792.
    const batch = encodeKernelExecute(calls)
    // The host dialog already lists the deal facts; the quote read only feeds the spec's
    // minOutput metadata (the faucet host derives its own receive preview at click time,
    // so it passes previewQuote:false and keeps the click path read-free).
    let minOutput = '—'
    if (options?.previewQuote !== false) {
      const outToken = (mode === 'mint' ? uAsset : reserveToken) as Hex
      const [{ decimals: outDecimals }] = await Promise.all([readErc20Meta(reader, outToken)])
      const quoted = (await reader.read({
        address: psm,
        abi: psmAbi,
        functionName: mode === 'mint' ? 'quoteMint' : 'quoteRedeem',
        args: [amountIn],
      })) as bigint
      minOutput = `${formatUnits(quoted, outDecimals)} ${labels.outSymbol}`
    }
    // One spec for both entry points: embedded wallets stage the shared review, external
    // wallets execute into their own confirmation. Failure mapping rides the outcome
    // callback so it fires at the same point on both routes.
    const spec: WriteSpec = {
      review: {
        chainId,
        account: eoa,
        targetContract: psm,
        functionName: mode === 'mint' ? 'mint' : 'redeem',
        inputs: `${formatUnits(amountIn, payDecimals)} ${labels.paySymbol}`,
        minOutput,
        fee: labels.feeText,
        gasPayer: eoa,
        authorizationChange: approval
          ? `${formatUnits(amountIn, payDecimals)} ${labels.paySymbol}`
          : '—',
        estimatedGas: '—',
        nativeBalance: '—',
      },
      kernel,
      expectedChainId: chainId,
      batchCallData: batch,
      quoteId: `psm:${uAssetSymbol}:${mode}:${amountIn}`,
      minOutput,
      slippageBps: 0,
      deadline: Math.floor(Date.now() / 1000) + 3600,
      manifestVersion: resolved.config.contracts.abiVersion,
      crossChain: false,
      writeScope: { kind: 'portfolio', chainId },
      // 5792 legs for external wallets (embedded wallets use batchCallData instead).
      calls,
    }
    return {
      spec,
      chainId,
      pair: { reserveToken, uAsset, reserveDecimals, uAssetDecimals },
    }
  }

  async function start(
    mode: 'mint' | 'redeem',
    amount: string,
    labels: Labels,
    options?: StartOptions,
  ): Promise<void> {
    if (!executionReady || resolving) return
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (targetChainId == null) return
    const chainId = executionChainId(targetChainId)
    if (!provider || !eoa) {
      setResolveFailed(true)
      return
    }
    // Lock the CTA before the wallet switch (up to the 15s switch deadline): a second click
    // must not stage a parallel spec, and the deployment guards below need no wallet.
    setResolving(true)
    setResolveFailed(false)
    setWalletUnsupported(false)
    setExecutionFailed(false)
    try {
      const resolved = getClientChainConfig(chainId)
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        setResolveFailed(true)
        return
      }
      if (!resolved.config.contracts.addresses[`OutrunPSM.${uAssetSymbol}`]) {
        setResolveFailed(true)
        return
      }
      // Submission-time alignment: the wallet silently moves to the target chain first.
      if (!(await ensureExecutionChain(chainId))) {
        setResolveFailed(true)
        return
      }
      // A spec prewarmed while the draft was still is resolved only after this alignment:
      // a cold build must read the chain the send executes on. A product is accepted only
      // for the same chain, payer and PSM it was built against.
      const psmAddress = resolved.config.contracts.addresses[`OutrunPSM.${uAssetSymbol}`] as Hex
      const supplied = options?.resolvePrepared
        ? await options.resolvePrepared()
        : (options?.prepared ?? null)
      const usable =
        supplied != null &&
        specMatches({ spec: supplied.spec, chainId, account: eoa }) &&
        supplied.spec.review?.targetContract.toLowerCase() === psmAddress.toLowerCase()
      const prepared = usable
        ? supplied
        : await prepare(mode, amount, labels, { previewQuote: options?.previewQuote })
      if (prepared == null) {
        setResolveFailed(true)
        return
      }
      // The host's receipt echo reads the hook's pair, null until the pre-read lands: hand it
      // the pair this click resolved before the write opens.
      options?.onResolvedPair?.(prepared.pair)
      await confirm.request(prepared.spec, {
        onOutcome: (outcome) => {
          if (outcome === 'unsupported') setWalletUnsupported(true)
          else if (outcome === 'failed') setExecutionFailed(true)
        },
      })
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }
  return {
    center,
    connected,
    toggle,
    tx,
    confirm,
    executionReady,
    start,
    prepare,
    resolving,
    resolveFailed,
    walletUnsupported,
    executionFailed,
    /** Static PSM pair for the receipt echo: legs' contracts + decimals (null until pre-read). */
    pair:
      pairCache == null
        ? null
        : {
            reserveToken: pairCache.reserveToken,
            uAsset: pairCache.uAsset,
            reserveDecimals: pairCache.reserveDecimals,
            uAssetDecimals: pairCache.uAssetDecimals,
          },
  };
}
