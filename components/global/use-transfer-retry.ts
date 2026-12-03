'use client'
// Retry a cross-chain message that was verified but never executed.
//
// The destination endpoint keeps the payload and lets anyone execute it; the caller only has to
// hand back the packet the source chain emitted. Rebuilding that packet from the source receipt
// keeps the retry honest — the bytes come from the chain, not from anything stored locally. The
// user's own wallet pays the destination gas: no relayer, no privileged key, no server-side
// signing (the owner-signed relay path was removed on purpose; this is its permissionless
// replacement).
//
// A retry is only offered while the destination still holds the message: the pre-flight read of
// the stored payload hash turns "already executed" into an honest answer instead of spending gas
// on a transaction that can only revert.
import { useCallback, useState } from 'react'
import { createPublicClient, custom, type Hex } from 'viem'

import type { Locale } from '@/lib/data/site-data'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import { getClientChainConfig } from '@/lib/web3/chains'
import { readInboundPayloadHash, type InboundLane } from '@/lib/web3/lz-arrival'
import { buildLzReceiveCalldata } from '@/lib/web3/lz-packet'
import { findRetryPacket, oftContractKey, retryStillPending } from '@/lib/web3/lz-retry'
import type { WriteSpec } from '@/lib/web3/tx-executor'

import { fmtTokenAmountExact } from './amount-format'
import { getCopy } from './copy'
import {
  readCachedOftEndpoint,
  requestTransferRefresh,
  type BridgeTransferView,
} from './cross-chain-transfers'
import { useAccountCenter } from './use-account-center'
import { useEnsureExecutionChain } from './use-execution-chain'
import { useTxCenter } from './use-tx-center'
import { useTxSuccessGate } from './use-tx-success'
import { useTxConfirm, type ConfirmReview } from './tx-confirm-dialog'
import type { TxSuccessRow } from './tx-success-dialog'

/** Why a clicked retry did not reach the confirmation window. */
export type RetryOutcome = 'already' | 'no-packet' | 'failed'

export type TransferRetry = ReturnType<typeof useTransferRetry>

export function useTransferRetry(locale: Locale) {
  const copy = getCopy(locale).portfolio.assets
  const center = useAccountCenter()
  const ensureExecutionChain = useEnsureExecutionChain()
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<{ id: string; kind: RetryOutcome } | null>(null)
  const [review, setReview] = useState<ConfirmReview | null>(null)
  const [rows, setRows] = useState<TxSuccessRow[]>([])

  const startRetry = useCallback(
    async (transfer: BridgeTransferView): Promise<void> => {
      if (!center.connected || center.address == null) return
      // One retry at a time: a second click while this one resolves would build a second spec.
      if (busyId != null || confirm.preparing || confirm.open) return
      const eoa = center.address as Hex
      setBusyId(transfer.id)
      setOutcome(null)
      try {
        // The receipt is the source of the packet: re-reading it costs one call and removes any
        // dependency on what the journal kept.
        const srcClient = getBrowserReadClient(transfer.srcChainId)
        if (!srcClient) {
          setOutcome({ id: transfer.id, kind: 'no-packet' })
          return
        }
        const sourceReceipt = await srcClient.getTransactionReceipt({ hash: transfer.id as Hex })
        const packet = findRetryPacket(sourceReceipt.logs, {
          sender: transfer.token as Hex,
          dstEid: transfer.dstEid ?? -1,
          nonce: transfer.nonce,
        })
        if (!packet) {
          setOutcome({ id: transfer.id, kind: 'no-packet' })
          return
        }
        const resolved = getClientChainConfig(transfer.dstChainId)
        if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
          setOutcome({ id: transfer.id, kind: 'failed' })
          return
        }
        const contracts = resolved.config.contracts.addresses
        // The token's own OFT contract on the destination chain, not the router hook: a retry is a
        // plain call to the LayerZero endpoint, so no session wrapper is involved.
        const dstOft = contracts[oftContractKey(transfer.tokenKind, transfer.symbol)]
        if (!dstOft) {
          setOutcome({ id: transfer.id, kind: 'failed' })
          return
        }
        // The execution happens on the destination chain: the wallet follows it silently, the
        // same way every other cross-chain row selects the chain its action runs on.
        if (!(await ensureExecutionChain(transfer.dstChainId))) {
          setOutcome({ id: transfer.id, kind: 'failed' })
          return
        }
        const provider = getActiveEip1193Provider()
        if (!provider) {
          setOutcome({ id: transfer.id, kind: 'failed' })
          return
        }
        const client = createPublicClient({
          chain: resolved.config.viemChain,
          transport: custom({ request: provider.request }),
        })
        // The arrival reads take a plain PublicClient surface: the lane getters only need reads.
        // The lane poll resolved this destination's endpoint before it offered the retry, so the
        // click takes it from the same cache: the destination pays one read here — the
        // payload-hash slot that proves the message is still waiting.
        const endpoint = await readCachedOftEndpoint(client, transfer.dstChainId, dstOft as Hex)
        const lane: InboundLane = {
          endpoint,
          dstOft: dstOft as Hex,
          srcEid: packet.srcEid,
          sender: packet.sender,
        }
        const stored = await readInboundPayloadHash(client, lane, packet.nonce)
        if (!retryStillPending(stored)) {
          // It executed between the click and now (or the executor landed it): nothing to send,
          // and the lane read that proves it is also the freshest arrival signal.
          requestTransferRefresh()
          setOutcome({ id: transfer.id, kind: 'already' })
          return
        }
        const callData = buildLzReceiveCalldata(packet)
        const amount = fmtTokenAmountExact(BigInt(transfer.amountLD), transfer.decimals, locale)
        const spec: WriteSpec = {
          account: eoa,
          expectedChainId: transfer.dstChainId,
          batchCallData: callData,
          direct: { to: endpoint, data: callData },
          quoteId: `lz-retry:${transfer.id}`,
          minOutput: '—',
          slippageBps: 0,
          deadline: Math.floor(Date.now() / 1000) + 1800,
          manifestVersion: resolved.config.contracts.abiVersion,
          crossChain: false,
          writeScope: { kind: 'portfolio', chainId: transfer.dstChainId },
        }
        setReview({
          kind: 'exchange',
          input: [{ label: copy.transferRetry, amount, symbol: transfer.symbol }],
          output: [],
        })
        setRows([{ label: copy.transferRetry, value: amount, symbol: transfer.symbol }])
        await confirm.request(spec, {
          onOutcome: (confirmed) => {
            // The row may sit on a minute-scale poll: ask the lane now so the block moves to
            // "recently arrived" while the user is still looking at it.
            if (confirmed === 'confirmed') requestTransferRefresh()
          },
        })
      } catch {
        setOutcome({ id: transfer.id, kind: 'failed' })
      } finally {
        setBusyId(null)
      }
    },
    [busyId, center.address, center.connected, confirm, copy.transferRetry, ensureExecutionChain, locale],
  )

  return {
    connected: center.connected,
    startRetry,
    busyId,
    outcome,
    review,
    rows,
    confirm,
    tx,
    successOpen,
    setSuccessOpen,
    receipt,
  }
}
