'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'

import { TxHashLink } from '@/components/global/tx-hash-link'
import { Button } from '@/components/ui/button'
import {
  AirdropClientError, buildAccountLookupTypedData, buildVoucherAuthorizationTypedData,
  createDeadline, createLookupDeadline, postAirdropAccountVouchers, postVoucherAuthorization,
  postVoucherClaim, randomNonceHex,
} from '@/lib/airdrop/client'
import {
  AirdropEvmError, encodeClaimVoucherData, ensureProviderChain, readProviderChainId,
  sendProviderTransaction, signTypedDataWithProvider, verifyVoucherClaimOnChain,
  type AirdropEip1193Provider,
} from '@/lib/airdrop/evm'
import type { AirdropAccount, AirdropConfig, AirdropSolanaVoucher } from '@/lib/airdrop/types'
import {
  isAlertErrorCode, normalizeAirdropError, voucherFlowDataState, voucherFlowError,
  voucherFlowPendingTxHash, voucherFlowsReducer, type AirdropUiError, type VoucherClaimRecord,
  type VoucherFlowEvent, type VoucherFlowsState,
} from '@/lib/airdrop/ui-state'
import type { Locale } from '@/lib/data/site-data'

import {
  IDLE_VOUCHER_STATE, VOUCHER_POLL_DELAYS, createUiError, errorDetail,
  missingWalletError, voucherPhaseText, type AirdropCopy,
} from './airdrop-helpers'

interface VoucherListCardProps {
  locale: Locale
  copy: AirdropCopy
  config: AirdropConfig
  account: AirdropAccount | null
  connectedAddress: string | null
  loadAccount: (address: string) => Promise<void>
  refreshSolanaAccount: () => Promise<void>
  provider: () => AirdropEip1193Provider | null
  onSwitchChain: (chainId: number) => Promise<boolean>
  resetKey: string
}

export function VoucherListCard(props: VoucherListCardProps) {
  const {
    locale,
    copy,
    config,
    account,
    connectedAddress,
    loadAccount,
    refreshSolanaAccount,
    provider,
    onSwitchChain,
    resetKey,
  } = props
  const [voucherFlows, voucherDispatch] = useReducer(
    voucherFlowsReducer,
    {} as VoucherFlowsState,
  )
  const [voucherList, setVoucherList] = useState<AirdropSolanaVoucher[]>([])
  const [vouchersLoaded, setVouchersLoaded] = useState(false)
  const [lookupLoading, setLookupLoading] = useState(false)
  const [lookupError, setLookupError] = useState<AirdropUiError | null>(null)
  const voucherEpochRef = useRef(0)
  const voucherLookupSequenceRef = useRef(0)

  const dispatchVoucherEvent = useCallback((voucherId: string, event: VoucherFlowEvent) => {
    voucherDispatch({ type: 'DISPATCH', voucherId, event })
  }, [])

  useLayoutEffect(() => {
    voucherEpochRef.current += 1
    voucherLookupSequenceRef.current += 1
    voucherDispatch({ type: 'RESET' })
    setVoucherList([])
    setVouchersLoaded(false)
    setLookupLoading(false)
    setLookupError(null)
  }, [resetKey])

  useEffect(() => {
    return () => {
      voucherEpochRef.current += 1
      voucherLookupSequenceRef.current += 1
    }
  }, [])

  const solanaWritesEnabled = config.solana.enabled && config.solana.claimChainId !== null
  const connectedMatchesAccount =
    connectedAddress !== null &&
    account !== null &&
    connectedAddress === account.account.toLowerCase()

  const handleLoadVouchers = useCallback(async () => {
    const sequence = ++voucherLookupSequenceRef.current
    const stale = (): boolean => voucherLookupSequenceRef.current !== sequence
    setLookupLoading(false)
    if (account === null) return
    const evmProvider = provider()
    if (evmProvider === null || connectedAddress === null) {
      setLookupError(missingWalletError())
      return
    }
    if (connectedAddress !== account.account.toLowerCase()) {
      setLookupError(createUiError('ACCOUNT_MISMATCH', copy.readOnlyMismatch))
      return
    }
    const chainId = config.claimChains[0]?.chainId
    if (chainId === undefined) {
      setLookupError(createUiError('CHAIN_NOT_SUPPORTED', copy.serviceError))
      return
    }
    setLookupLoading(true)
    setLookupError(null)
    try {
      const nonce = randomNonceHex()
      const deadline = createLookupDeadline()
      const typedData = buildAccountLookupTypedData({
        appDomain: config.appDomain,
        environment: config.environment,
        account: connectedAddress,
        chainId,
        nonce,
        deadline,
      })
      const signature = await signTypedDataWithProvider(evmProvider, connectedAddress, typedData)
      if (stale()) return
      const response = await postAirdropAccountVouchers({
        account: connectedAddress,
        chainId,
        appDomain: config.appDomain,
        environment: config.environment,
        nonce,
        deadline,
        signature,
      })
      if (stale()) return
      setVoucherList(response.solanaVouchers)
      setVouchersLoaded(true)
    } catch (error) {
      if (!stale()) setLookupError(normalizeAirdropError(error))
    } finally {
      if (!stale()) setLookupLoading(false)
    }
  }, [
    account,
    config.appDomain,
    config.claimChains,
    config.environment,
    connectedAddress,
    copy.readOnlyMismatch,
    copy.serviceError,
    provider,
  ])

  const verifyAndReportVoucher = useCallback(
    async (
      evmProvider: AirdropEip1193Provider,
      voucher: AirdropSolanaVoucher,
      claim: VoucherClaimRecord,
      epoch: number,
    ) => {
      if (claim.txHash === null) return
      const stale = (): boolean => voucherEpochRef.current !== epoch
      const txHash = claim.txHash as `0x${string}`
      if (!stale()) dispatchVoucherEvent(voucher.voucherId, { type: 'REPORTING' })
      try {
        await verifyVoucherClaimOnChain(evmProvider, {
          distributor: claim.distributor ?? '',
          credit: claim.credit ?? '',
          poolId: claim.poolId,
          voucherId: claim.voucherId,
          account: claim.account,
          amountWei: claim.amountWei,
          txHash,
        })
        if (stale()) return
        await postVoucherClaim({
          poolId: claim.poolId,
          voucherId: claim.voucherId,
          account: claim.account,
          chainId: claim.chainId,
          txHash,
        })
        if (stale()) return
        dispatchVoucherEvent(voucher.voucherId, { type: 'SUCCEEDED' })
        setVoucherList((current) =>
          current.map((item) =>
            item.voucherId === voucher.voucherId
              ? { ...item, status: 'claimed', txHash }
              : item,
          ),
        )
        await loadAccount(claim.account)
        if (stale()) return
        await refreshSolanaAccount()
        if (stale()) return
      } catch (error) {
        if (stale()) return
        const normalized = normalizeAirdropError(error)
        if (normalized.code === 'VOUCHER_ALREADY_USED') {
          dispatchVoucherEvent(voucher.voucherId, {
            type: 'USED_PENDING_SYNC',
            error: normalized,
          })
          return
        }
        if (normalized.code === 'ALREADY_CLAIMED') {
          dispatchVoucherEvent(voucher.voucherId, { type: 'SUCCEEDED' })
          if (voucher.txHash !== null) {
            setVoucherList((current) =>
              current.map((item) =>
                item.voucherId === voucher.voucherId
                  ? { ...item, status: 'claimed', txHash: voucher.txHash }
                  : item,
              ),
            )
          }
          await loadAccount(claim.account)
          if (stale()) return
          return
        }
        if (normalized.code === 'TX_PENDING') {
          dispatchVoucherEvent(voucher.voucherId, { type: 'REPORT_PENDING', error: normalized })
          return
        }
        if (normalized.code === 'TX_REVERTED') {
          dispatchVoucherEvent(voucher.voucherId, { type: 'FAILED', claim, error: normalized })
          return
        }
        dispatchVoucherEvent(voucher.voucherId, { type: 'REPORT_RETRYABLE', error: normalized })
      }
    },
    [dispatchVoucherEvent, loadAccount, refreshSolanaAccount],
  )

  const handleVoucherClaim = useCallback(
    async (voucher: AirdropSolanaVoucher) => {
      if (account === null || !solanaWritesEnabled) return
      const epoch = voucherEpochRef.current
      const stale = (): boolean => voucherEpochRef.current !== epoch
      const chainId = config.solana.claimChainId ?? voucher.claimChainId
      const chain = config.claimChains.find((item) => item.chainId === chainId)
      const baseClaim: VoucherClaimRecord = {
        voucherId: voucher.voucherId,
        account: connectedAddress ?? account.account,
        chainId,
        txHash: null,
        distributor: chain?.distributor ?? null,
        credit: chain?.credit ?? null,
        poolId: config.solana.poolId,
        amountWei: voucher.amountWei,
      }
      const dispatchVoucher = (event: VoucherFlowEvent): void => {
        if (stale()) return
        dispatchVoucherEvent(voucher.voucherId, event)
      }
      const evmProvider = provider()
      if (evmProvider === null || connectedAddress === null) {
        dispatchVoucher({
          type: 'MISSING_WALLET',
          claim: baseClaim,
          error: missingWalletError(),
        })
        return
      }
      if (chainId === null || chain === undefined) {
        dispatchVoucher({
          type: 'FAILED',
          claim: baseClaim,
          error: createUiError('CHAIN_NOT_SUPPORTED', copy.serviceError),
        })
        return
      }
      if (connectedAddress !== account.account.toLowerCase()) {
        dispatchVoucher({
          type: 'FAILED',
          claim: baseClaim,
          error: createUiError('ACCOUNT_MISMATCH', copy.readOnlyMismatch),
        })
        return
      }
      dispatchVoucher({ type: 'START_SIGNING', claim: baseClaim })
      let claim: VoucherClaimRecord = baseClaim
      let authorizationFailed = false
      try {
        await ensureProviderChain(evmProvider, chainId, onSwitchChain)
        if (stale()) return
        const nonce = randomNonceHex()
        const deadline = createDeadline()
        const typedData = buildVoucherAuthorizationTypedData({
          appDomain: config.appDomain,
          environment: config.environment,
          poolId: config.solana.poolId,
          voucherId: voucher.voucherId,
          account: connectedAddress,
          targetChainId: chainId,
          nonce,
          deadline,
        })
        const signature = await signTypedDataWithProvider(evmProvider, connectedAddress, typedData)
        if (stale()) return
        authorizationFailed = true
        const authorization = await postVoucherAuthorization({
          poolId: config.solana.poolId,
          voucherId: voucher.voucherId,
          account: connectedAddress,
          targetChainId: chainId,
          appDomain: config.appDomain,
          environment: config.environment,
          nonce,
          deadline,
          signature,
        })
        if (stale()) return
        if (
          authorization.authorization.voucherId.toLowerCase() !== voucher.voucherId.toLowerCase() ||
          authorization.authorization.amountWei !== voucher.amountWei ||
          authorization.authorization.account.toLowerCase() !== connectedAddress.toLowerCase()
        ) {
          throw new AirdropClientError('CONFIG_MISMATCH', 503, 'Voucher authorization mismatch')
        }
        authorizationFailed = false
        claim = {
          ...baseClaim,
          chainId: authorization.authorization.chainId,
          distributor: authorization.authorization.verifyingContract,
          credit: authorization.authorization.credit,
          amountWei: authorization.authorization.amountWei,
        }
        dispatchVoucher({ type: 'AUTHORIZED', claim })
        const data = encodeClaimVoucherData({
          poolId: authorization.authorization.poolId,
          voucherId: authorization.authorization.voucherId,
          amountWei: authorization.authorization.amountWei,
          to: connectedAddress,
          deadline: authorization.authorization.deadline,
          signature: authorization.authorization.signature,
        })
        const liveChainId = await readProviderChainId(evmProvider)
        if (stale()) return
        if (liveChainId !== claim.chainId) {
          throw new AirdropEvmError('wrong-network', 'Wallet is on the wrong network')
        }
        const txHash = await sendProviderTransaction(evmProvider, {
          from: connectedAddress,
          to: authorization.authorization.verifyingContract,
          data,
        })
        if (stale()) return
        claim = { ...claim, txHash }
        dispatchVoucher({ type: 'TX_SENT', txHash })
        await verifyAndReportVoucher(evmProvider, voucher, claim, epoch)
      } catch (error) {
        if (stale()) return
        const normalized = normalizeAirdropError(error)
        if (
          claim.txHash === null &&
          (normalized.code === 'CHAIN_LOCK_CONFLICT' ||
            normalized.code === 'SIGNER_UNAVAILABLE' ||
            authorizationFailed)
        ) {
          await loadAccount(account.account)
          if (stale()) return
        }
        if (normalized.code === 'VOUCHER_ALREADY_USED') {
          dispatchVoucher({ type: 'USED_PENDING_SYNC', error: normalized })
          return
        }
        if (normalized.code === 'ALREADY_CLAIMED') {
          dispatchVoucher({ type: 'SUCCEEDED' })
          await loadAccount(claim.txHash !== null ? claim.account : account.account)
          if (stale()) return
          return
        }
        if (claim.txHash !== null) {
          if (normalized.code === 'TX_PENDING') {
            dispatchVoucher({ type: 'REPORT_PENDING', error: normalized })
            return
          }
          if (normalized.code === 'TX_REVERTED') {
            dispatchVoucher({ type: 'FAILED', claim, error: normalized })
            return
          }
          dispatchVoucher({ type: 'REPORT_RETRYABLE', error: normalized })
          return
        }
        if (
          normalized.code === 'WALLET_REJECTED' ||
          normalized.code === 'WRONG_NETWORK' ||
          normalized.code === 'MISSING_WALLET'
        ) {
          dispatchVoucher({ type: normalized.code, claim, error: normalized })
          return
        }
        dispatchVoucher({ type: 'FAILED', claim, error: normalized })
      }
    },
    [
      account,
      config,
      connectedAddress,
      copy.readOnlyMismatch,
      copy.serviceError,
      dispatchVoucherEvent,
      loadAccount,
      onSwitchChain,
      provider,
      solanaWritesEnabled,
      verifyAndReportVoucher,
    ],
  )

  const handleRetryVoucherReport = useCallback(
    async (voucher: AirdropSolanaVoucher) => {
      const state = voucherFlows[voucher.voucherId] ?? IDLE_VOUCHER_STATE
      if (!('claim' in state) || state.claim.txHash === null) return
      const epoch = voucherEpochRef.current
      const evmProvider = provider()
      if (evmProvider === null) {
        dispatchVoucherEvent(voucher.voucherId, {
          type: 'REPORT_RETRYABLE',
          error: missingWalletError(),
        })
        return
      }
      await verifyAndReportVoucher(evmProvider, voucher, state.claim, epoch)
    },
    [dispatchVoucherEvent, provider, verifyAndReportVoucher, voucherFlows],
  )

  const pendingSyncVoucherIds = useMemo(
    () =>
      Object.entries(voucherFlows)
        .filter(([, state]) => state.phase === 'used_pending_sync')
        .map(([voucherId]) => voucherId),
    [voucherFlows],
  )
  const hasPendingVoucherSync = pendingSyncVoucherIds.some((voucherId) => {
    const voucher = voucherList.find((item) => item.voucherId === voucherId)
    return voucher !== undefined && voucher.status !== 'claimed'
  })
  const accountAddress = account?.account ?? null

  useEffect(() => {
    if (!hasPendingVoucherSync || accountAddress === null) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0
    const schedule = (): void => {
      if (cancelled || attempt >= VOUCHER_POLL_DELAYS.length) return
      const delay = VOUCHER_POLL_DELAYS[attempt]!
      timer = setTimeout(() => {
        if (cancelled) return
        attempt += 1
        void loadAccount(accountAddress)
        schedule()
      }, delay)
    }
    schedule()
    return () => {
      cancelled = true
      if (timer !== null) clearTimeout(timer)
    }
  }, [accountAddress, hasPendingVoucherSync, loadAccount])

  return (
    <div data-airdrop-vouchers>
      <h3>{copy.voucherTitle}</h3>
      {account !== null ? (
        <div data-airdrop-voucher-lookup>
          <Button
            type="button"
            data-airdrop-action="verify-account-vouchers"
            disabled={!connectedMatchesAccount || lookupLoading}
            onClick={() => void handleLoadVouchers()}
          >
            {lookupLoading ? copy.verifyingWalletVouchers : copy.verifyWalletVouchers}
          </Button>
          {!connectedMatchesAccount ? (
            <p
              role="status"
              data-state="state.data.error"
              data-error-code={connectedAddress !== null ? 'ACCOUNT_MISMATCH' : 'MISSING_WALLET'}
            >
              {connectedAddress !== null ? copy.readOnlyMismatch : copy.connectEvmFirst}
            </p>
          ) : null}
          {lookupError !== null ? (
            <p
              role="status"
              data-error-code={lookupError.code}
            >
              {errorDetail(copy, lookupError.code)} <code>{lookupError.code}</code>
            </p>
          ) : null}
        </div>
      ) : null}
      {voucherList.some((voucher) => voucher.status === 'unclaimed') &&
      !connectedMatchesAccount ? (
        <p
          role="status"
          data-state="state.data.error"
          data-error-code={connectedAddress !== null ? 'ACCOUNT_MISMATCH' : 'MISSING_WALLET'}
        >
          {connectedAddress !== null ? copy.readOnlyMismatch : copy.connectEvmFirst}
        </p>
      ) : null}
      {vouchersLoaded && voucherList.length === 0 ? (
        <p data-state="state.data.empty">{copy.noVouchers}</p>
      ) : (
        <ul>
          {voucherList.map((voucher) => {
            const flow = voucherFlows[voucher.voucherId] ?? IDLE_VOUCHER_STATE
            const serverClaimed = voucher.status === 'claimed'
            const flowError = serverClaimed ? null : voucherFlowError(flow)
            const pendingTxHash = serverClaimed ? null : voucherFlowPendingTxHash(flow)
            const phase = flow.phase
            const claim = 'claim' in flow ? flow.claim : null
            const displayTxHash = serverClaimed
              ? voucher.txHash
              : (pendingTxHash ?? voucher.txHash)
            const txChainId = claim?.chainId ?? voucher.claimChainId
            const voucherState = voucherFlowDataState(voucher.status, flow)
            const buttonDisabled =
              !connectedMatchesAccount ||
              !solanaWritesEnabled ||
              [
                'signing',
                'submitting',
                'confirming',
                'reporting',
                'report_retryable',
                'used_pending_sync',
                'succeeded',
              ].some((activePhase) => activePhase === phase)
            const showPending =
              pendingTxHash !== null &&
              ['confirming', 'report_retryable', 'reporting'].some(
                (activePhase) => activePhase === phase,
              )
            return (
              <li
                key={voucher.voucherId}
                data-airdrop-voucher={voucher.voucherId}
                data-voucher-status={voucher.status}
                data-state={voucherState}
                data-error-code={flowError?.code ?? undefined}
              >
                <p>
                  {copy.voucherStatus}:{' '}
                  {voucher.status === 'claimed' ? copy.voucherClaimed : copy.unclaimed}
                </p>
                <p>{voucher.solanaAddress}</p>
                <p>
                  voucherId: <code>{voucher.voucherId}</code>
                </p>
                <p>
                  {copy.amountLabel}: {voucher.amountUsd} crUUSD ({voucher.amountWei})
                </p>
                <p>
                  {copy.solanaClaimChain}: {voucher.claimChainId}
                </p>
                {displayTxHash ? (
                  <TxHashLink locale={locale} txHash={displayTxHash} txChainId={txChainId} />
                ) : null}
                {voucher.status === 'unclaimed' ? (
                  <Button
                    type="button"
                    data-airdrop-action="claim-voucher"
                    data-voucher-id={voucher.voucherId}
                    disabled={buttonDisabled}
                    onClick={() => void handleVoucherClaim(voucher)}
                  >
                    {phase === 'used_pending_sync' || phase === 'succeeded'
                      ? copy.voucherClaimed
                      : [
                            'signing',
                            'submitting',
                            'confirming',
                            'reporting',
                            'report_retryable',
                          ].some((activePhase) => activePhase === phase)
                        ? copy.voucherClaiming
                        : copy.voucherClaim}
                  </Button>
                ) : null}
                {showPending && pendingTxHash !== null ? (
                  <div data-airdrop-voucher-pending>
                    <h4>{copy.pendingTitle}</h4>
                    <p>{copy.pendingBody}</p>
                    <Button
                      type="button"
                      data-airdrop-action="report-voucher-claim"
                      data-voucher-id={voucher.voucherId}
                      disabled={phase === 'reporting'}
                      onClick={() => void handleRetryVoucherReport(voucher)}
                    >
                      {copy.retryReport}
                    </Button>
                  </div>
                ) : null}
                {!serverClaimed && voucherPhaseText(copy, phase) ? (
                  <p>{voucherPhaseText(copy, phase)}</p>
                ) : null}
                {flowError !== null ? (
                  <p
                    role={isAlertErrorCode(flowError.code) ? 'alert' : 'status'}
                    data-error-code={flowError.code}
                  >
                    {errorDetail(copy, flowError.code)} <code>{flowError.code}</code>
                  </p>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
