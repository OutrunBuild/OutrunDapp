'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { fetchAirdropAccount, fetchAirdropConfig } from '@/lib/airdrop/client'
import type { AirdropEip1193Provider } from '@/lib/airdrop/evm'
import type { AirdropAccount, AirdropConfig } from '@/lib/airdrop/types'
import {
  deriveAirdropRootState, normalizeAirdropError, type AirdropUiError, type MerkleFlowState,
} from '@/lib/airdrop/ui-state'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import type { Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useAccountCenter } from '../global/use-account-center'
import { EvmClaimCard } from './evm-claim-card'
import { SolanaBindCard } from './solana-bind-card'
import { VoucherListCard } from './voucher-list-card'
import { IDLE_MERKLE_STATE, errorDetail, isEvmAddress, statusLabel } from './airdrop-helpers'

export { errorDetail }

export function AirdropClient({ locale }: { locale: Locale }) {
  const copy = getCopy(locale).airdrop
  const center = useAccountCenter()
  const activeProvider = useActiveEip1193Provider()
  const connectedAddress = center.address?.toLowerCase() ?? null

  const [config, setConfig] = useState<AirdropConfig | null>(null)
  const [configLoading, setConfigLoading] = useState(true)
  const [configError, setConfigError] = useState<AirdropUiError | null>(null)

  const [queryAddress, setQueryAddress] = useState('')
  const [account, setAccount] = useState<AirdropAccount | null>(null)
  const [accountLoading, setAccountLoading] = useState(false)
  const [accountError, setAccountError] = useState<AirdropUiError | null>(null)
  const [rootMerkleState, setRootMerkleState] = useState<MerkleFlowState>(IDLE_MERKLE_STATE)

  const accountRequestSeq = useRef(0)
  const solanaRefreshRef = useRef<(() => Promise<void>) | null>(null)

  const provider = useCallback(
    (): AirdropEip1193Provider | null => activeProvider ?? getActiveEip1193Provider(),
    [activeProvider],
  )

  const loadConfig = useCallback(async () => {
    setConfigLoading(true)
    setConfigError(null)
    try {
      const loaded = await fetchAirdropConfig()
      setConfig(loaded)
    } catch (error) {
      setConfigError(normalizeAirdropError(error))
    } finally {
      setConfigLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  const loadAccount = useCallback(
    async (address: string) => {
      const requestId = ++accountRequestSeq.current
      if (!isEvmAddress(address)) {
        setAccountError({
          code: 'INVALID_REQUEST',
          message: copy.addressLabel,
          lockedChainId: null,
          retryAfterSeconds: null,
        })
        setAccount(null)
        setAccountLoading(false)
        return
      }
      setAccountLoading(true)
      setAccountError(null)
      try {
        const loaded = await fetchAirdropAccount(address)
        if (requestId !== accountRequestSeq.current) return
        setAccount(loaded)
      } catch (error) {
        if (requestId !== accountRequestSeq.current) return
        setAccountError(normalizeAirdropError(error))
        setAccount((current) =>
          current !== null && current.account.toLowerCase() === address.toLowerCase()
            ? current
            : null,
        )
      } finally {
        if (requestId === accountRequestSeq.current) setAccountLoading(false)
      }
    },
    [copy.addressLabel],
  )

  useEffect(() => {
    if (connectedAddress === null) return
    setQueryAddress(connectedAddress)
    void loadAccount(connectedAddress)
  }, [connectedAddress, loadAccount])

  const handleAccountLockUpdated = useCallback(
    (accountAddress: string, lock: { targetChainId: number; lockedAt: string }) => {
      setAccount((current) =>
        current !== null && current.account.toLowerCase() === accountAddress.toLowerCase()
          ? {
              ...current,
              lock: {
                targetChainId: lock.targetChainId,
                lockedAt: lock.lockedAt,
              },
            }
          : current,
      )
    },
    [],
  )

  const handleRegisterPhantomRefresh = useCallback(
    (refresh: (() => Promise<void>) | null) => {
      solanaRefreshRef.current = refresh
    },
    [],
  )

  const refreshSolanaAccount = useCallback(async () => {
    const refresh = solanaRefreshRef.current
    if (refresh !== null) await refresh()
  }, [])

  const handleMerkleStateChange = useCallback((state: MerkleFlowState) => {
    setRootMerkleState(state)
  }, [])

  const accountIdentity = account?.account.toLowerCase() ?? null
  const resetKey = `${connectedAddress ?? ''}:${accountIdentity ?? ''}`

  const campaignStatusText = config === null ? '' : statusLabel(copy, config.campaignStatus)
  const rootState = deriveAirdropRootState({
    configError,
    configLoading,
    config,
    accountLoading,
    account,
    accountError,
    connectedAddress,
    merkleState: rootMerkleState,
  })

  return (
    <div data-airdrop-root data-state={rootState}>
      {configLoading ? (
        <section className="pf-panel" data-state="state.data.loading" aria-live="polite">
          <div className="pf-panel__body">
            <p>{copy.querying}</p>
          </div>
        </section>
      ) : null}
      {configError !== null ? (
        <section
          className="pf-panel"
          data-state="state.data.error"
          data-error-code={configError.code}
          aria-live="assertive"
        >
          <div className="pf-panel__body">
            <p>{copy.configError}</p>
            <p>
              <code data-error-code={configError.code}>{configError.code}</code>
            </p>
            <p>{errorDetail(copy, configError.code)}</p>
            <Button type="button" onClick={() => void loadConfig()}>
              {copy.retry}
            </Button>
          </div>
        </section>
      ) : null}
      {config !== null && !configLoading ? (
        <>
          <header className="page-intro">
            <div>
              <h1 className="ax-fault-title">
                {copy.title}
                <span className="ax-fault-title__chroma" data-dup={copy.title} aria-hidden="true" />
                <span className="ax-fault-title__rip" data-dup={copy.title} aria-hidden="true" />
              </h1>
              <p>{copy.sub}</p>
              <p>{copy.ruleSummary}</p>
            </div>
          </header>

          <section className="pf-panel" aria-label={copy.overviewTitle}>
            <div className="pf-panel__body">
              <h2>{copy.overviewTitle}</h2>
              <dl>
                <dt>{copy.networkLabel}</dt>
                <dd>{copy.networkTestnet}</dd>
                <dt>{copy.statusLabel}</dt>
                <dd data-airdrop-status={config.campaignStatus}>{campaignStatusText}</dd>
                <dt>{copy.tokenLabel ?? 'Token'}</dt>
                <dd>{config.tokenSymbol}</dd>
              </dl>
              {config.campaignStatus === 'paused' ? (
                <p role="status">{copy.statusPausedNote}</p>
              ) : null}
              {config.campaignStatus === 'not_started' ? (
                <p role="status">{copy.statusNotStartedNote}</p>
              ) : null}
              {config.campaignStatus === 'ended' ? (
                <p role="status">{copy.statusEndedNote}</p>
              ) : null}
              {config.campaignStatus === 'unavailable' ? (
                <p role="status">{copy.statusUnavailableNote}</p>
              ) : null}
            </div>
          </section>

          <EvmClaimCard
            locale={locale}
            copy={copy}
            config={config}
            account={account}
            accountLoading={accountLoading}
            accountError={accountError}
            connectedAddress={connectedAddress}
            walletConnected={center.connected}
            onConnectWallet={center.connectAction}
            onSwitchChain={center.switchChainAction}
            queryAddress={queryAddress}
            onQueryAddressChange={setQueryAddress}
            onQuery={() => void loadAccount(queryAddress.trim())}
            loadAccount={loadAccount}
            onAccountLockUpdated={handleAccountLockUpdated}
            resetKey={resetKey}
            provider={provider}
            rootState={rootState}
            onMerkleStateChange={handleMerkleStateChange}
          />

          <section className="pf-panel" aria-label={copy.solanaTitle}>
            <div className="pf-panel__body">
              <SolanaBindCard
                locale={locale}
                copy={copy}
                config={config}
                connectedAddress={connectedAddress}
                loadAccount={loadAccount}
                onRegisterPhantomRefresh={handleRegisterPhantomRefresh}
                provider={provider}
                resetKey={resetKey}
              />
              <VoucherListCard
                locale={locale}
                copy={copy}
                config={config}
                account={account}
                connectedAddress={connectedAddress}
                loadAccount={loadAccount}
                refreshSolanaAccount={refreshSolanaAccount}
                provider={provider}
                onSwitchChain={center.switchChainAction}
                resetKey={resetKey}
              />
            </div>
          </section>
        </>
      ) : null}
    </div>
  )
}
