'use client'

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'

import { useComplianceGate } from '@/components/compliance/compliance-gate-provider'
import { TxHashLink } from '@/components/global/tx-hash-link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  AirdropClientError, buildClaimChainIntentTypedData, createDeadline,
  postMerkleAuthorization, postMerkleClaim, randomNonceHex,
} from '@/lib/airdrop/client'
import {
  AirdropEvmError, encodeClaimMerkleData, ensureProviderChain, readProviderChainId,
  sendProviderTransaction, signTypedDataWithProvider, verifyMerkleClaimOnChain,
  type AirdropEip1193Provider,
} from '@/lib/airdrop/evm'
import type { AirdropAccount, AirdropClaimChain, AirdropConfig } from '@/lib/airdrop/types'
import {
  errorCodeDataState, isAlertErrorCode, merkleFlowDataState, merkleFlowError,
  merkleFlowPendingTxHash, merkleFlowReducer, normalizeAirdropError,
  type AirdropUiError, type MerkleClaimRecord, type MerkleFlowState,
} from '@/lib/airdrop/ui-state'
import type { Locale } from '@/lib/data/site-data'

import {
  IDLE_MERKLE_STATE, createUiError, errorDetail, merkleButtonLabel, merklePhaseText,
  missingWalletError, type AirdropCopy,
} from './airdrop-helpers'

interface EvmClaimCardProps {
  locale: Locale
  copy: AirdropCopy
  config: AirdropConfig
  account: AirdropAccount | null
  accountLoading: boolean
  accountError: AirdropUiError | null
  connectedAddress: string | null
  walletConnected: boolean
  onConnectWallet: () => void
  onSwitchChain: (chainId: number) => Promise<boolean>
  queryAddress: string
  onQueryAddressChange: (value: string) => void
  onQuery: () => void
  loadAccount: (address: string) => Promise<void>
  onAccountLockUpdated: (accountAddress: string, lock: { targetChainId: number; lockedAt: string }) => void
  resetKey: string
  provider: () => AirdropEip1193Provider | null
  rootState: string
  onMerkleStateChange: (state: MerkleFlowState) => void
}

export function EvmClaimCard({
  locale, copy, config, account, accountLoading, accountError, connectedAddress,
  walletConnected, onConnectWallet, onSwitchChain, queryAddress, onQueryAddressChange,
  onQuery, loadAccount, onAccountLockUpdated, resetKey, provider, rootState, onMerkleStateChange,
}: EvmClaimCardProps) {
  const compliance = useComplianceGate()
  const [selectedChainId, setSelectedChainId] = useState<number | null>(null)
  const [confirmedChainId, setConfirmedChainId] = useState<number | null>(null)
  const [merkleState, merkleDispatch] = useReducer(merkleFlowReducer, IDLE_MERKLE_STATE)
  const accountIdentityRef = useRef<string | null>(null)
  const merkleEpochRef = useRef(0)
  const merkleGatingRef = useRef(false)

  const resetMerkleFlow = useCallback(() => {
    merkleEpochRef.current += 1
    merkleDispatch({ type: 'RESET' })
  }, [])

  useLayoutEffect(() => {
    merkleEpochRef.current += 1
    merkleDispatch({ type: 'RESET' })
    setConfirmedChainId(null)
  }, [resetKey])

  useEffect(() => {
    return () => {
      merkleEpochRef.current += 1
    }
  }, [])

  useLayoutEffect(() => {
    if (account === null) {
      accountIdentityRef.current = null
      setSelectedChainId(null)
      setConfirmedChainId(null)
      return
    }
    const identity = account.account.toLowerCase()
    const identityChanged = accountIdentityRef.current !== identity
    accountIdentityRef.current = identity
    if (account.lock !== null) {
      setSelectedChainId(account.lock.targetChainId)
      setConfirmedChainId(account.lock.targetChainId)
      return
    }
    if (identityChanged) {
      const preferred =
        account.defaultTargetChainId !== null &&
        config.claimChains.some((chain) => chain.chainId === account.defaultTargetChainId)
          ? account.defaultTargetChainId
          : (config.claimChains[0]?.chainId ?? account.defaultTargetChainId)
      setSelectedChainId(preferred)
      setConfirmedChainId(null)
      return
    }
    setSelectedChainId((current) => {
      if (current !== null && config.claimChains.some((chain) => chain.chainId === current)) {
        return current
      }
      return account.defaultTargetChainId ?? config.claimChains[0]?.chainId ?? null
    })
  }, [account, config])

  useLayoutEffect(() => {
    onMerkleStateChange(merkleState)
  }, [merkleState, onMerkleStateChange])

  const enabledChains: AirdropClaimChain[] = config.claimChains
  const selectedChain = enabledChains.find((chain) => chain.chainId === selectedChainId) ?? null
  const connectedMatchesAccount =
    connectedAddress !== null && account !== null &&
    connectedAddress === account.account.toLowerCase()
  const accountClaimed = account?.claimed.status === 'claimed'
  const locked = account?.lock !== null && account?.lock !== undefined
  const canConfirmChain =
    account !== null && account.eligible && account.claimable &&
    selectedChain !== null && !locked && !accountClaimed
  const canClaimMerkle =
    account !== null && account.allocation !== null && account.claimable &&
    !accountClaimed && selectedChain !== null && !locked
      ? connectedMatchesAccount && confirmedChainId === selectedChain.chainId
      : locked && connectedMatchesAccount
        ? account.claimable
        : false

  const merkleError = merkleFlowError(merkleState)
  const merklePendingTxHash = merkleFlowPendingTxHash(merkleState)
  const merkleClaim = 'claim' in merkleState ? merkleState.claim : null
  const merklePhase = merkleState.phase
  const merkleBusy = [
    'signing', 'submitting', 'confirming', 'reporting', 'report_retryable', 'succeeded',
  ].some((phase) => phase === merklePhase)
  const showMerklePending = merklePendingTxHash !== null

  const verifyAndReportMerkle = useCallback(
    async (evmProvider: AirdropEip1193Provider, claim: MerkleClaimRecord, epoch: number) => {
      if (claim.txHash === null) return
      const stale = (): boolean => merkleEpochRef.current !== epoch
      const txHash = claim.txHash as `0x${string}`
      if (!stale()) merkleDispatch({ type: 'REPORTING' })
      try {
        await verifyMerkleClaimOnChain(evmProvider, {
          distributor: claim.distributor, credit: claim.credit, campaignId: claim.campaignId,
          account: claim.account, amountWei: claim.amountWei, txHash,
        })
        if (stale()) return
        await postMerkleClaim({
          campaignId: claim.campaignId, chainId: claim.chainId,
          account: claim.account, txHash,
        })
        if (stale()) return
        merkleDispatch({ type: 'SUCCEEDED' })
        await loadAccount(claim.account)
        if (stale()) return
      } catch (error) {
        if (stale()) return
        const normalized = normalizeAirdropError(error)
        if (normalized.code === 'ALREADY_CLAIMED') {
          merkleDispatch({ type: 'SUCCEEDED' })
          await loadAccount(claim.account)
          return
        }
        if (normalized.code === 'TX_PENDING') {
          merkleDispatch({ type: 'REPORT_PENDING', error: normalized })
          return
        }
        if (normalized.code === 'TX_REVERTED') {
          merkleDispatch({ type: 'FAILED', claim, error: normalized })
          return
        }
        merkleDispatch({ type: 'REPORT_RETRYABLE', error: normalized })
      }
    },
    [loadAccount],
  )

  const handleMerkleClaim = useCallback(async () => {
    if (account === null || account.allocation === null || selectedChain === null) {
      return
    }
    const epoch = merkleEpochRef.current
    const stale = (): boolean => merkleEpochRef.current !== epoch
    const chainId = account.lock?.targetChainId ?? selectedChain.chainId
    const chain = enabledChains.find((item) => item.chainId === chainId)
    const baseClaim: MerkleClaimRecord = {
      account: connectedAddress ?? account.account, chainId, txHash: null,
      distributor: chain?.distributor ?? '', credit: chain?.credit ?? '',
      amountWei: account.allocation.amountWei, campaignId: config.campaignId,
    }
    if (connectedAddress === null) {
      merkleDispatch({ type: 'MISSING_WALLET', claim: baseClaim, error: missingWalletError() })
      return
    }
    if (!connectedMatchesAccount) {
      merkleDispatch({
        type: 'FAILED', claim: baseClaim,
        error: createUiError('ACCOUNT_MISMATCH', copy.readOnlyMismatch),
      })
      return
    }
    const evmProvider = provider()
    if (evmProvider === null) {
      merkleDispatch({ type: 'MISSING_WALLET', claim: baseClaim, error: missingWalletError() })
      return
    }
    if (chain === undefined) {
      merkleDispatch({
        type: 'FAILED', claim: baseClaim,
        error: createUiError('CHAIN_NOT_SUPPORTED', copy.serviceError),
      })
      return
    }
    if (merkleGatingRef.current) return
    merkleGatingRef.current = true
    let accepted = false
    try {
      accepted = await compliance.ensureAccepted()
    } finally {
      merkleGatingRef.current = false
    }
    if (!accepted || stale()) return
    merkleDispatch({ type: 'START_SIGNING', claim: baseClaim })
    let claim: MerkleClaimRecord = baseClaim
    let authorizationFailed = false
    try {
      await ensureProviderChain(evmProvider, chainId, onSwitchChain)
      if (stale()) return
      const nonce = randomNonceHex()
      const deadline = createDeadline()
      const typedData = buildClaimChainIntentTypedData({
        appDomain: config.appDomain, environment: config.environment,
        campaignId: config.campaignId, account: connectedAddress,
        targetChainId: chainId, nonce, deadline,
      })
      const signature = await signTypedDataWithProvider(evmProvider, connectedAddress, typedData)
      if (stale()) return
      authorizationFailed = true
      const authorization = await postMerkleAuthorization({
        campaignId: config.campaignId, account: connectedAddress, targetChainId: chainId,
        appDomain: config.appDomain, environment: config.environment, nonce, deadline, signature,
      })
      if (stale()) return
      if (
        authorization.authorization.amountWei !== account.allocation.amountWei ||
        authorization.authorization.account.toLowerCase() !== connectedAddress.toLowerCase()
      ) {
        throw new AirdropClientError('CONFIG_MISMATCH', 503, 'Merkle authorization mismatch')
      }
      authorizationFailed = false
      if (authorization.lock) {
        onAccountLockUpdated(account.account, authorization.lock)
      }
      claim = {
        ...baseClaim,
        chainId: authorization.authorization.chainId,
        distributor: authorization.authorization.verifyingContract,
        credit: authorization.authorization.credit,
        amountWei: authorization.authorization.amountWei,
      }
      merkleDispatch({ type: 'AUTHORIZED', claim })
      const data = encodeClaimMerkleData({
        campaignId: authorization.authorization.campaignId,
        amountWei: authorization.authorization.amountWei,
        merkleProof: authorization.authorization.merkleProof,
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
        from: connectedAddress, to: authorization.authorization.verifyingContract, data,
      })
      if (stale()) return
      claim = { ...claim, txHash }
      merkleDispatch({ type: 'TX_SENT', txHash })
      await verifyAndReportMerkle(evmProvider, claim, epoch)
    } catch (error) {
      if (stale()) return
      const normalized = normalizeAirdropError(error)
      if (
        normalized.code === 'CHAIN_LOCK_CONFLICT' ||
        normalized.code === 'SIGNER_UNAVAILABLE' ||
        authorizationFailed
      ) {
        await loadAccount(account.account)
        if (stale()) return
      }
      if (
        normalized.code === 'WALLET_REJECTED' ||
        normalized.code === 'WRONG_NETWORK' ||
        normalized.code === 'MISSING_WALLET'
      ) {
        merkleDispatch({ type: normalized.code, claim, error: normalized })
        return
      }
      merkleDispatch({ type: 'FAILED', claim, error: normalized })
    }
  }, [
    account, compliance, config, connectedAddress, connectedMatchesAccount, copy.readOnlyMismatch,
    copy.serviceError, enabledChains, loadAccount, onAccountLockUpdated, onSwitchChain,
    provider, selectedChain, verifyAndReportMerkle,
  ])

  const handleRetryMerkleReport = useCallback(async () => {
    if (merklePendingTxHash === null || merkleClaim === null) return
    const epoch = merkleEpochRef.current
    const evmProvider = provider()
    if (evmProvider === null) {
      merkleDispatch({ type: 'REPORT_RETRYABLE', error: missingWalletError() })
      return
    }
    await verifyAndReportMerkle(evmProvider, merkleClaim, epoch)
  }, [merkleClaim, merklePendingTxHash, provider, verifyAndReportMerkle])

  const displayedLockedChainId =
    account?.lock?.targetChainId ?? merkleError?.lockedChainId ??
    accountError?.lockedChainId ?? null
  const displayedLockedChain =
    displayedLockedChainId !== null
      ? (enabledChains.find((chain) => chain.chainId === displayedLockedChainId) ?? null)
      : null

  return (
    <section
      className="pf-panel"
      aria-label={copy.evmTitle}
      data-state={rootState}
      data-error-code={accountError?.code ?? merkleError?.code ?? account?.reasonCode ?? undefined}
    >
      <div className="pf-panel__body">
        <h2>{copy.evmTitle}</h2>
        <p>{copy.evmSub}</p>
        {!walletConnected ? (
          <Button type="button" onClick={onConnectWallet}>{copy.connectWallet}</Button>
        ) : null}
        <label htmlFor="airdrop-evm-address">{copy.addressLabel}</label>
        <Input
          id="airdrop-evm-address"
          value={queryAddress}
          placeholder={copy.addressPlaceholder}
          onChange={(event) => onQueryAddressChange(event.target.value)}
          aria-invalid={accountError !== null}
        />
        <Button
          type="button"
          data-airdrop-action="query-evm"
          disabled={accountLoading || queryAddress.trim().length === 0}
          onClick={onQuery}
        >
          {accountLoading ? copy.querying : copy.query}
        </Button>
        {accountLoading ? (
          <p data-state="state.data.loading" aria-live="polite">{copy.querying}</p>
        ) : null}
        {accountError !== null ? (
          <p
            data-state={errorCodeDataState(accountError.code)}
            data-error-code={accountError.code}
            role={isAlertErrorCode(accountError.code) ? 'alert' : 'status'}
            aria-live={isAlertErrorCode(accountError.code) ? 'assertive' : 'polite'}
          >
            {errorDetail(copy, accountError.code)} <code>{accountError.code}</code>
          </p>
        ) : null}
        {account !== null ? (
          <div
            data-airdrop-account
            data-eligible={account.eligible}
            data-claimable={account.claimable}
            data-reason-code={account.reasonCode ?? ''}
          >
            {account.eligible && account.allocation ? (
              <>
                <h3>{copy.eligibilityTitle}</h3>
                <dl>
                  <dt>{copy.eligible}</dt>
                  <dd>{copy.eligible}</dd>
                  <dt>{copy.amountLabel}</dt>
                  <dd data-airdrop-amount-usd>{account.allocation.amountUsd}</dd>
                  <dt>{copy.amountWeiLabel}</dt>
                  <dd data-airdrop-amount-wei>{account.allocation.amountWei}</dd>
                  <dt>{copy.tierLabel}</dt>
                  <dd>{account.allocation.tier}</dd>
                  <dt>{copy.primaryChainLabel}</dt>
                  <dd>{account.allocation.primaryChain}</dd>
                  <dt>{copy.protocolsLabel}</dt>
                  <dd>{account.allocation.protocols.join(', ') || '—'}</dd>
                  <dt>{copy.claimable}</dt>
                  <dd>{account.claimable ? copy.claimable : copy.notClaimable}</dd>
                  {account.reasonCode ? (
                    <>
                      <dt>{copy.reasonLabel}</dt>
                      <dd data-error-code={account.reasonCode}>
                        {errorDetail(copy, account.reasonCode)} <code>{account.reasonCode}</code>
                      </dd>
                    </>
                  ) : null}
                </dl>
                {account.claimed.status === 'claimed' ? (
                  <div data-airdrop-claimed data-state="state.transaction.succeeded">
                    <h3>{copy.alreadyClaimed}</h3>
                    <p>{copy.claimedChain}: {account.claimed.chainId ?? '—'}</p>
                    <p>{copy.txHash}: {account.claimed.txHash ?? '—'}</p>
                    {account.claimed.txHash !== null && account.claimed.chainId !== null ? (
                      <TxHashLink
                        locale={locale}
                        txHash={account.claimed.txHash}
                        txChainId={account.claimed.chainId}
                      />
                    ) : null}
                  </div>
                ) : null}
                {displayedLockedChainId !== null ? (
                  <p data-airdrop-lock data-locked-chain-id={displayedLockedChainId}>
                    {copy.lockedChain}: {displayedLockedChain?.displayName ?? '—'} (
                    {displayedLockedChainId})
                    {account.lock ? (
                      <>
                        {' · '}
                        {copy.lockedOn} {account.lock.lockedAt}
                      </>
                    ) : null}
                  </p>
                ) : null}
                {!account.claimable && account.reasonCode ? (
                  <p
                    role={isAlertErrorCode(account.reasonCode) ? 'alert' : 'status'}
                    data-state={errorCodeDataState(account.reasonCode)}
                    data-error-code={account.reasonCode}
                  >
                    {errorDetail(copy, account.reasonCode)}
                  </p>
                ) : null}
                {account.claimed.status !== 'claimed' && account.claimable ? (
                  <div data-airdrop-evm-claim>
                    <label htmlFor="airdrop-chain-select">{copy.targetChainLabel}</label>
                    <select
                      id="airdrop-chain-select"
                      value={selectedChainId ?? ''}
                      disabled={locked || merkleBusy}
                      onChange={(event) => {
                        const next = Number(event.target.value)
                        resetMerkleFlow()
                        setSelectedChainId(Number.isFinite(next) ? next : null)
                        setConfirmedChainId(null)
                      }}
                    >
                      {enabledChains.map((chain) => (
                        <option key={chain.chainId} value={chain.chainId}>
                          {chain.displayName}
                        </option>
                      ))}
                    </select>
                    {locked ? <p>{copy.lockedChainNote}</p> : null}
                    {!locked && selectedChain !== null ? (
                      <Button
                        type="button"
                        data-airdrop-action="confirm-chain"
                        disabled={!canConfirmChain || merkleBusy}
                        onClick={() => {
                          resetMerkleFlow()
                          setConfirmedChainId(selectedChain.chainId)
                        }}
                      >
                        {confirmedChainId === selectedChain.chainId
                          ? copy.confirmedChain
                          : copy.confirmChain}
                      </Button>
                    ) : null}
                    {account.account.toLowerCase() !== connectedAddress &&
                    connectedAddress !== null ? (
                      <p data-state="state.data.error" data-error-code="ACCOUNT_MISMATCH" role="status">
                        {copy.readOnlyMismatch}
                      </p>
                    ) : null}
                    <Button
                      type="button"
                      data-airdrop-action="claim-merkle"
                      disabled={!canClaimMerkle || merkleBusy}
                      onClick={() => void handleMerkleClaim()}
                    >
                      {merkleButtonLabel(copy, merklePhase)}
                    </Button>
                  </div>
                ) : null}
              </>
            ) : (
              <div data-state="state.data.empty">
                <h3>{copy.notEligible}</h3>
                {account.reasonCode ? (
                  <p data-error-code={account.reasonCode}>
                    {errorDetail(copy, account.reasonCode)} <code>{account.reasonCode}</code>
                  </p>
                ) : null}
              </div>
            )}
            <div
              data-state={merkleFlowDataState(merkleState)}
              data-error-code={merkleError?.code ?? undefined}
              aria-live="assertive"
            >
              {merklePhaseText(copy, merklePhase) ? (
                <p>{merklePhaseText(copy, merklePhase)}</p>
              ) : null}
              {merkleError !== null ? (
                <p
                  role={isAlertErrorCode(merkleError.code) ? 'alert' : 'status'}
                  data-error-code={merkleError.code}
                >
                  {errorDetail(copy, merkleError.code)} <code>{merkleError.code}</code>
                </p>
              ) : null}
              {showMerklePending && merklePendingTxHash !== null ? (
                <div data-airdrop-pending>
                  <h3>{copy.pendingTitle}</h3>
                  <p>{copy.pendingBody}</p>
                  <TxHashLink
                    locale={locale}
                    txHash={merklePendingTxHash}
                    txChainId={merkleClaim?.chainId ?? null}
                  />
                  <Button
                    type="button"
                    data-airdrop-action="retry-merkle-report"
                    disabled={merklePhase === 'reporting'}
                    onClick={() => void handleRetryMerkleReport()}
                  >
                    {copy.retryReport}
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}
