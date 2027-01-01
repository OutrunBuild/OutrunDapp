'use client'

import { LoaderCircle, User } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import type { Locale } from '@/lib/data/site-data'
import type { TxActivityRecord } from '@/lib/web3/tx-activity-journal'

import { AccountDialogView } from '../global/account-dialog-view'
import { getCopy } from '../global/copy'

const SAMPLE_ADDRESS = '0xBec9A12E4F5678901234567890AbCdEf12346D12'
const SAMPLE_IDENTITY = { provider: 'google' as const, name: 'Casey' }

function buildMixedRecords(now: number): readonly TxActivityRecord[] {
  return [
    {
      version: 1,
      id: 'specimen-pending',
      account: SAMPLE_ADDRESS.toLowerCase(),
      chainId: 421614,
      action: 'swap',
      summary: '250 UUSD',
      status: 'pending',
      txHash: `0x${'a1'.repeat(32)}`,
      errorKind: null,
      createdAt: now - 25_000,
      updatedAt: now - 25_000,
    },
    {
      version: 1,
      id: 'specimen-confirmed-1',
      account: SAMPLE_ADDRESS.toLowerCase(),
      chainId: 11155111,
      action: 'mint-pol',
      summary: '1,200 PEPE + 500 UUSD',
      status: 'confirmed',
      txHash: `0x${'b2'.repeat(32)}`,
      errorKind: null,
      createdAt: now - 4 * 60_000,
      updatedAt: now - 3 * 60_000,
    },
    {
      version: 1,
      id: 'specimen-failed',
      account: SAMPLE_ADDRESS.toLowerCase(),
      chainId: 84532,
      action: 'add-liquidity',
      summary: '400 UUSD + 9,500 PEPE',
      status: 'failed',
      txHash: `0x${'c3'.repeat(32)}`,
      errorKind: 'reverted',
      createdAt: now - 18 * 60_000,
      updatedAt: now - 17 * 60_000,
    },
    {
      version: 1,
      id: 'specimen-replaced',
      account: SAMPLE_ADDRESS.toLowerCase(),
      chainId: 11155111,
      action: 'bridge',
      summary: '100 UUSD',
      status: 'failed',
      txHash: `0x${'d4'.repeat(32)}`,
      errorKind: 'replaced',
      createdAt: now - 2 * 3_600_000,
      updatedAt: now - 2 * 3_600_000,
    },
    {
      version: 1,
      id: 'specimen-confirmed-2',
      account: SAMPLE_ADDRESS.toLowerCase(),
      chainId: 421614,
      action: 'claim',
      summary: null,
      status: 'confirmed',
      txHash: `0x${'e5'.repeat(32)}`,
      errorKind: null,
      createdAt: now - 26 * 3_600_000,
      updatedAt: now - 26 * 3_600_000,
    },
  ]
}

type PreviewMode = 'closed' | 'empty' | 'mixed' | 'pending'

export function TxActivitySpecimen({ locale }: { locale: Locale }) {
  const copy = getCopy(locale)
  const [mode, setMode] = useState<PreviewMode>('closed')
  const [mixedRecords, setMixedRecords] = useState<readonly TxActivityRecord[]>([])

  const openMixed = (): void => {
    setMixedRecords(buildMixedRecords(Date.now()))
    setMode('mixed')
  }

  const openPending = (): void => {
    setMixedRecords(buildMixedRecords(Date.now()).slice(0, 1))
    setMode('pending')
  }

  const activeRecords: readonly TxActivityRecord[] = mode === 'empty' ? [] : mixedRecords

  const pendingBadge = copy.wallet.activity.pendingBadge.replace('{count}', '1')

  return (
    <div className="ds-row">
      <div className="ds-specimen">
        <Button
          type="button"
          className="wallet-control ax-ghost-cta"
          data-pending="true"
          onClick={openMixed}
        >
          <LoaderCircle
            data-icon="inline-start"
            className="wallet-control__spinner"
            aria-hidden="true"
          />
          <span className="wallet-control__connected" data-label="pending">
            <span data-numeric>{pendingBadge}</span>
          </span>
        </Button>
        <code data-numeric>wallet-control[data-pending]</code>
      </div>

      <div className="ds-specimen">
        <button
          type="button"
          className="locale-menu__item account-menu__item"
          onClick={openMixed}
        >
          <User data-icon="inline-start" aria-hidden="true" className="size-4" />
          <span>{copy.wallet.select.account}</span>
          <span className="account-menu__badge" data-numeric aria-hidden="true">
            <span className="ax-signal-dot" />1
          </span>
        </button>
        <code data-numeric>account-menu__badge</code>
      </div>

      <div className="ds-specimen">
        <Button variant="outline" size="sm" onClick={openMixed}>
          {copy.wallet.activity.heading}
        </Button>
        <code data-numeric>mixed</code>
      </div>

      <div className="ds-specimen">
        <Button variant="outline" size="sm" onClick={() => setMode('empty')}>
          {copy.wallet.activity.emptyTitle}
        </Button>
        <code data-numeric>empty</code>
      </div>

      <div className="ds-specimen">
        <Button variant="outline" size="sm" onClick={openPending}>
          {copy.wallet.activity.statusPending}
        </Button>
        <code data-numeric>pending</code>
      </div>

      <AccountDialogView
        locale={locale}
        open={mode !== 'closed'}
        onOpenChange={(next) => {
          if (!next) setMode('closed')
        }}
        identity={SAMPLE_IDENTITY}
        address={SAMPLE_ADDRESS}
        hasEmbedded={true}
        recordsOverride={activeRecords}
        onClearOverride={() =>
          setMixedRecords((prev) => prev.filter((entry) => entry.status === 'pending'))
        }
      />
    </div>
  )
}
