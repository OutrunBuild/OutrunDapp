'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useComplianceGate } from '@/components/compliance/compliance-gate-provider'
import { TxHashLink } from '@/components/global/tx-hash-link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  buildBindingMessage, buildSolanaLookupMessage, createDeadline, createLookupDeadline,
  fetchAirdropSolanaAccount, postAirdropSolanaLookup, postSolanaBinding, randomNonceHex,
} from '@/lib/airdrop/client'
import { personalSignWithProvider, type AirdropEip1193Provider } from '@/lib/airdrop/evm'
import {
  connectPhantomWallet, discoverPhantomWallet, signPhantomMessage,
  type PhantomAccount, type PhantomWallet,
} from '@/lib/airdrop/phantom'
import type {
  AirdropConfig, AirdropSolanaAccount, AirdropSolanaLookupResponse,
} from '@/lib/airdrop/types'
import {
  errorCodeDataState, isAlertErrorCode, normalizeAirdropError, type AirdropUiError,
} from '@/lib/airdrop/ui-state'
import type { Locale } from '@/lib/data/site-data'

import {
  bindDataState, createUiError, errorDetail, flowErrorPhase, missingWalletError,
  type AirdropCopy, type BindPhase,
} from './airdrop-helpers'

type PhantomState =
  | { status: 'idle' }
  | { status: 'connecting' }
  | { status: 'connected'; account: PhantomAccount }
  | { status: 'unavailable' }
  | { status: 'error'; error: AirdropUiError }

interface SolanaBindCardProps {
  locale: Locale
  copy: AirdropCopy
  config: AirdropConfig
  connectedAddress: string | null
  loadAccount: (address: string) => Promise<void>
  onRegisterPhantomRefresh: (refresh: (() => Promise<void>) | null) => void
  provider: () => AirdropEip1193Provider | null
  resetKey: string
}

export function SolanaBindCard({
  locale, copy, config, connectedAddress, loadAccount, onRegisterPhantomRefresh,
  provider, resetKey,
}: SolanaBindCardProps) {
  const compliance = useComplianceGate()
  const [phantomState, setPhantomState] = useState<PhantomState>({ status: 'idle' })
  const phantomWalletRef = useRef<PhantomWallet | null>(null)
  const phantomAccountRef = useRef<PhantomAccount | null>(null)
  const bindGatingRef = useRef(false)

  const [solanaQuery, setSolanaQuery] = useState('')
  const [solanaAccount, setSolanaAccount] = useState<AirdropSolanaAccount | null>(null)
  const [solanaLoading, setSolanaLoading] = useState(false)
  const [solanaError, setSolanaError] = useState<AirdropUiError | null>(null)
  const [bindPhase, setBindPhase] = useState<BindPhase>('idle')
  const [bindError, setBindError] = useState<AirdropUiError | null>(null)
  const [privateLookup, setPrivateLookup] = useState<AirdropSolanaLookupResponse | null>(null)
  const [lookupLoading, setLookupLoading] = useState(false)
  const [lookupError, setLookupError] = useState<AirdropUiError | null>(null)

  const solanaRequestSeq = useRef(0)
  const bindEpochRef = useRef(0)
  const lookupRequestSeq = useRef(0)

  useLayoutEffect(() => {
    bindEpochRef.current += 1
    lookupRequestSeq.current += 1
    setBindPhase('idle')
    setBindError(null)
    setPrivateLookup(null)
    setLookupLoading(false)
    setLookupError(null)
  }, [resetKey])

  useEffect(() => {
    return () => {
      bindEpochRef.current += 1
      solanaRequestSeq.current += 1
      lookupRequestSeq.current += 1
    }
  }, [])

  const loadSolanaAccount = useCallback(
    async (address: string, options?: { preserveLookup?: boolean }) => {
      const trimmed = address.trim()
      if (trimmed.length === 0) return
      const requestId = ++solanaRequestSeq.current
      lookupRequestSeq.current += 1
      if (!options?.preserveLookup) setPrivateLookup(null)
      setLookupLoading(false)
      setLookupError(null)
      setSolanaLoading(true)
      setSolanaError(null)
      try {
        const loaded = await fetchAirdropSolanaAccount(trimmed)
        if (requestId !== solanaRequestSeq.current) return
        setSolanaAccount(loaded)
      } catch (error) {
        if (requestId !== solanaRequestSeq.current) return
        setSolanaError(normalizeAirdropError(error))
        if (!options?.preserveLookup) setSolanaAccount(null)
      } finally {
        if (requestId === solanaRequestSeq.current) setSolanaLoading(false)
      }
    },
    [],
  )

  useEffect(() => {
    onRegisterPhantomRefresh(async () => {
      if (phantomAccountRef.current === null) return
      await loadSolanaAccount(phantomAccountRef.current.address)
    })
    return () => onRegisterPhantomRefresh(null)
  }, [loadSolanaAccount, onRegisterPhantomRefresh])

  const solanaWritesEnabled = config.solana.enabled && config.solana.claimChainId !== null
  const bindablePhantom =
    phantomState.status === 'connected' &&
    solanaAccount !== null &&
    phantomState.account.address === solanaAccount.solanaAddress
      ? phantomState.account
      : null
  const phantomBindingMismatch =
    phantomState.status === 'connected' &&
    solanaAccount !== null &&
    phantomState.account.address !== solanaAccount.solanaAddress

  const handleLookupBinding = useCallback(async () => {
    const requestId = ++lookupRequestSeq.current
    const stale = (): boolean => lookupRequestSeq.current !== requestId
    setLookupLoading(false)
    const wallet = phantomWalletRef.current
    const phantom = phantomState.status === 'connected' ? phantomState.account : null
    if (wallet === null || phantom === null || solanaAccount === null) {
      setLookupError(missingWalletError(copy.connectPhantomFirst))
      return
    }
    if (phantom.address !== solanaAccount.solanaAddress) {
      setLookupError(createUiError('ACCOUNT_MISMATCH', copy.phantomMismatch))
      return
    }
    const accepted = await compliance.ensureAccepted()
    if (!accepted || stale()) return
    setLookupLoading(true)
    setLookupError(null)
    try {
      const nonce = randomNonceHex()
      const deadline = createLookupDeadline()
      const message = buildSolanaLookupMessage({
        appDomain: config.appDomain,
        environment: config.environment,
        poolId: config.solana.poolId,
        solanaAddress: phantom.address,
        nonce,
        deadline,
      })
      const solanaSignature = await signPhantomMessage(wallet, phantom, message)
      if (stale()) return
      const lookup = await postAirdropSolanaLookup({
        poolId: config.solana.poolId,
        solanaAddress: phantom.address,
        appDomain: config.appDomain,
        environment: config.environment,
        nonce,
        deadline,
        solanaSignature,
      })
      if (stale()) return
      setPrivateLookup(lookup)
    } catch (error) {
      if (!stale()) setLookupError(normalizeAirdropError(error))
    } finally {
      if (!stale()) setLookupLoading(false)
    }
  }, [compliance, config, copy.connectPhantomFirst, copy.phantomMismatch, solanaAccount, phantomState])

  const handlePhantomConnect = useCallback(async () => {
    setPhantomState({ status: 'connecting' })
    setBindError(null)
    setSolanaAccount(null)
    setSolanaError(null)
    solanaRequestSeq.current += 1
    bindEpochRef.current += 1
    lookupRequestSeq.current += 1
    setPrivateLookup(null)
    setLookupLoading(false)
    setLookupError(null)
    setBindPhase('idle')
    let wallet: PhantomWallet | null
    try {
      wallet = await discoverPhantomWallet()
    } catch (error) {
      setPhantomState({ status: 'error', error: normalizeAirdropError(error) })
      return
    }
    if (wallet === null) {
      setPhantomState({ status: 'unavailable' })
      return
    }
    try {
      const phantomAccountValue = await connectPhantomWallet(wallet)
      phantomWalletRef.current = wallet
      phantomAccountRef.current = phantomAccountValue
      setPhantomState({ status: 'connected', account: phantomAccountValue })
      setSolanaQuery(phantomAccountValue.address)
      await loadSolanaAccount(phantomAccountValue.address)
    } catch (error) {
      phantomWalletRef.current = null
      phantomAccountRef.current = null
      setPhantomState({ status: 'error', error: normalizeAirdropError(error) })
    }
  }, [loadSolanaAccount])

  const handleBindSolana = useCallback(async () => {
    const targetClaimChainId = config.solana.claimChainId
    if (!solanaWritesEnabled || targetClaimChainId === null) return
    const epoch = bindEpochRef.current
    const stale = (): boolean => bindEpochRef.current !== epoch
    const evmProvider = provider()
    const wallet = phantomWalletRef.current
    const phantom = bindablePhantom
    if (evmProvider === null || connectedAddress === null) {
      setBindPhase('missing_wallet')
      setBindError(missingWalletError(copy.connectEvmFirst))
      return
    }
    if (wallet === null || phantom === null) {
      if (phantomBindingMismatch) {
        setBindPhase('failed')
        setBindError(createUiError('ACCOUNT_MISMATCH', copy.phantomMismatch))
      } else {
        setBindPhase('missing_wallet')
        setBindError(missingWalletError(copy.connectPhantomFirst))
      }
      return
    }
    if (stale() || bindGatingRef.current) return
    bindGatingRef.current = true
    let accepted = false
    try {
      accepted = await compliance.ensureAccepted()
    } finally {
      bindGatingRef.current = false
    }
    if (!accepted || stale()) return
    setBindError(null)
    setBindPhase('signing')
    try {
      const nonce = randomNonceHex()
      const deadline = createDeadline()
      const message = buildBindingMessage({
        appDomain: config.appDomain, environment: config.environment,
        poolId: config.solana.poolId, solanaAddress: phantom.address,
        evmAddress: connectedAddress, targetChainId: targetClaimChainId,
        nonce, deadline,
      })
      const evmSignature = await personalSignWithProvider(evmProvider, connectedAddress, message)
      if (stale()) return
      const solanaSignature = await signPhantomMessage(wallet, phantom, message)
      if (stale()) return
      setBindPhase('submitting')
      const bound = await postSolanaBinding({
        poolId: config.solana.poolId, solanaAddress: phantom.address,
        evmAddress: connectedAddress, targetChainId: targetClaimChainId,
        appDomain: config.appDomain, environment: config.environment,
        nonce, deadline, evmSignature, solanaSignature,
      })
      if (stale()) return
      setBindPhase('succeeded')
      setLookupError(null)
      setPrivateLookup({
        environment: config.environment,
        poolId: bound.binding.poolId,
        solanaAddress: bound.binding.solanaAddress,
        bound: true,
        binding: {
          evmAddress: bound.binding.evmAddress,
          claimChainId: bound.binding.claimChainId as 11155111,
          boundAt: bound.binding.boundAt,
        },
        voucher: {
          voucherId: bound.binding.voucherId,
          claimChainId: bound.binding.claimChainId as 11155111,
          status: 'unclaimed',
          txHash: null,
        },
      })
      await loadSolanaAccount(phantom.address, { preserveLookup: true })
      if (stale()) return
      await loadAccount(connectedAddress)
      if (stale()) return
    } catch (error) {
      if (stale()) return
      const normalized = normalizeAirdropError(error)
      if (normalized.code === 'CHAIN_LOCK_CONFLICT' || normalized.code === 'SIGNER_UNAVAILABLE') {
        await loadAccount(connectedAddress)
        if (stale()) return
      }
      setBindPhase(flowErrorPhase(normalized))
      setBindError(normalized)
    }
  }, [
    bindablePhantom,
    compliance,
    config,
    connectedAddress,
    copy.connectEvmFirst,
    copy.connectPhantomFirst,
    copy.phantomMismatch,
    loadAccount,
    loadSolanaAccount,
    phantomBindingMismatch,
    provider,
    solanaWritesEnabled,
  ])

  return (
    <>
      <h2>{copy.solanaTitle}</h2>
      <p>{copy.solanaSub}</p>
      {!solanaWritesEnabled ? <p role="status">{copy.statusUnavailableNote}</p> : null}
      {phantomState.status !== 'connected' ? (
        <Button
          type="button"
          data-airdrop-action="connect-phantom"
          disabled={phantomState.status === 'connecting'}
          onClick={() => void handlePhantomConnect()}
        >
          {phantomState.status === 'connecting' ? copy.phantomConnecting : copy.phantomConnect}
        </Button>
      ) : (
        <p data-airdrop-phantom>
          Phantom: <code>{phantomState.account.address}</code>
        </p>
      )}
      {phantomState.status === 'unavailable' ? (
        <p role="status" data-state="state.wallet.disconnected">
          {copy.phantomUnavailable}
        </p>
      ) : null}
      {phantomState.status === 'error' ? (
        <p
          role={isAlertErrorCode(phantomState.error.code) ? 'alert' : 'status'}
          data-state={
            phantomState.error.code === 'WALLET_REJECTED'
              ? 'state.transaction.rejected'
              : 'state.transaction.failed'
          }
          data-error-code={phantomState.error.code}
        >
          {errorDetail(copy, phantomState.error.code)}{' '}
          <code>{phantomState.error.code}</code>
        </p>
      ) : null}
      <label htmlFor="airdrop-solana-address">{copy.solanaAddressLabel}</label>
      <Input
        id="airdrop-solana-address"
        value={solanaQuery}
        placeholder={copy.solanaAddressPlaceholder}
        onChange={(event) => setSolanaQuery(event.target.value)}
      />
      <Button
        type="button"
        data-airdrop-action="query-solana"
        disabled={solanaLoading || solanaQuery.trim().length === 0}
        onClick={() => void loadSolanaAccount(solanaQuery.trim())}
      >
        {solanaLoading ? copy.solanaQuerying : copy.solanaQuery}
      </Button>
      {solanaLoading ? <p data-state="state.data.loading">{copy.solanaQuerying}</p> : null}
      {solanaError !== null ? (
        <p
          data-state={errorCodeDataState(solanaError.code)}
          data-error-code={solanaError.code}
          role={isAlertErrorCode(solanaError.code) ? 'alert' : 'status'}
        >
          {errorDetail(copy, solanaError.code)} <code>{solanaError.code}</code>
        </p>
      ) : null}
      {solanaAccount ? (
        <div data-airdrop-solana-account data-eligible={solanaAccount.eligible}>
          {solanaAccount.eligible && solanaAccount.allocation ? (
            <dl>
              <dt>{copy.solanaEligible}</dt>
              <dd>{copy.eligible}</dd>
              <dt>{copy.amountLabel}</dt>
              <dd>{solanaAccount.allocation.amountUsd}</dd>
              <dt>{copy.amountWeiLabel}</dt>
              <dd>{solanaAccount.allocation.amountWei}</dd>
              <dt>{copy.tierLabel}</dt>
              <dd>{solanaAccount.allocation.tier}</dd>
              <dt>{copy.protocolsLabel}</dt>
              <dd>{solanaAccount.allocation.protocols.join(', ') || '—'}</dd>
              <dt>{copy.solanaClaimChain}</dt>
              <dd>
                {privateLookup?.binding?.claimChainId ??
                  privateLookup?.voucher?.claimChainId ??
                  config.solana.claimChainId ??
                  '—'}
              </dd>
            </dl>
          ) : (
            <p data-state="state.data.empty">{copy.solanaNotEligible}</p>
          )}
          {privateLookup === null ? (
            <div data-airdrop-binding data-airdrop-state="unknown">
              <h3>{copy.bindingTitle}</h3>
              {phantomBindingMismatch ? (
                <p
                  role="status"
                  data-state="state.wallet.disconnected"
                  data-error-code="ACCOUNT_MISMATCH"
                >
                  {copy.phantomMismatch}
                </p>
              ) : null}
              <Button
                type="button"
                data-airdrop-action="verify-phantom-binding"
                disabled={
                  lookupLoading ||
                  phantomState.status !== 'connected' ||
                  phantomBindingMismatch
                }
                onClick={() => void handleLookupBinding()}
              >
                {lookupLoading ? copy.verifyingPhantomBinding : copy.verifyPhantomBinding}
              </Button>
              {lookupError !== null ? (
                <p role="status" data-error-code={lookupError.code}>
                  {errorDetail(copy, lookupError.code)} <code>{lookupError.code}</code>
                </p>
              ) : null}
            </div>
          ) : privateLookup.bound ? (
            <div data-airdrop-binding data-airdrop-state="bound">
              <h3>{copy.bound}</h3>
              <p>
                {copy.bindingEvm}: <code>{privateLookup.binding?.evmAddress ?? '—'}</code>
              </p>
              <p>
                {copy.boundAt}: {privateLookup.binding?.boundAt ?? '—'}
              </p>
              {lookupError !== null ? (
                <p role="status" data-error-code={lookupError.code}>
                  {errorDetail(copy, lookupError.code)} <code>{lookupError.code}</code>
                </p>
              ) : null}
            </div>
          ) : solanaAccount.eligible ? (
            <div data-airdrop-bind>
              <h3>{copy.bindingTitle}</h3>
              {phantomBindingMismatch ? (
                <p
                  role="status"
                  data-state="state.wallet.disconnected"
                  data-error-code="ACCOUNT_MISMATCH"
                >
                  {copy.phantomMismatch}
                </p>
              ) : null}
              <Button
                type="button"
                data-airdrop-action="bind-solana"
                disabled={
                  !solanaWritesEnabled ||
                  bindablePhantom === null ||
                  bindPhase === 'signing' ||
                  bindPhase === 'submitting'
                }
                onClick={() => void handleBindSolana()}
              >
                {bindPhase === 'signing' || bindPhase === 'submitting'
                  ? copy.binding
                  : copy.bind}
              </Button>
            </div>
          ) : null}
          {privateLookup?.voucher ? (
            <div
              data-airdrop-solana-voucher
              data-voucher-status={privateLookup.voucher.status}
            >
              <h3>{copy.voucherTitle}</h3>
              <p>
                {copy.voucherStatus}:{' '}
                {privateLookup.voucher.status === 'claimed' ? copy.voucherClaimed : copy.unclaimed}
              </p>
              <p>
                voucherId: <code>{privateLookup.voucher.voucherId}</code>
              </p>
              <p>
                {copy.solanaClaimChain}: {privateLookup.voucher.claimChainId}
              </p>
              {privateLookup.voucher.txHash !== null ? (
                <TxHashLink
                  locale={locale}
                  txHash={privateLookup.voucher.txHash}
                  txChainId={privateLookup.voucher.claimChainId}
                />
              ) : null}
            </div>
          ) : null}
          <div
            data-state={bindDataState(bindPhase)}
            data-error-code={bindError?.code ?? undefined}
            aria-live="assertive"
          >
            {bindPhase === 'succeeded' ? <p>{copy.bound}</p> : null}
            {bindPhase === 'signing' ? <p>{copy.signing}</p> : null}
            {bindPhase === 'submitting' ? <p>{copy.submitting}</p> : null}
            {bindError !== null ? (
              <p
                role={isAlertErrorCode(bindError.code) ? 'alert' : 'status'}
                data-error-code={bindError.code}
              >
                {errorDetail(copy, bindError.code)} <code>{bindError.code}</code>
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}
