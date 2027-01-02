'use client'

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import type { Locale } from '@/lib/data/types'

import { ComplianceAckDialog } from '../compliance/compliance-ack-dialog'

type SpecimenMode = 'closed' | 'unchecked' | 'ready' | 'updated'

export interface ComplianceAckSpecimenLabels {
  readonly unchecked: string
  readonly ready: string
  readonly updated: string
}

export function ComplianceAckSpecimen({
  locale,
  labels,
}: {
  locale: Locale
  labels: ComplianceAckSpecimenLabels
}) {
  const [mode, setMode] = useState<SpecimenMode>('closed')
  const [termsChecked, setTermsChecked] = useState(false)
  const [riskChecked, setRiskChecked] = useState(false)

  const openMode = (next: Exclude<SpecimenMode, 'closed'>): void => {
    const prechecked = next === 'ready'
    setTermsChecked(prechecked)
    setRiskChecked(prechecked)
    setMode(next)
  }

  return (
    <div className="ds-row">
      <div className="ds-specimen">
        <Button variant="outline" size="sm" onClick={() => openMode('unchecked')}>
          {labels.unchecked}
        </Button>
        <code data-numeric>disabled</code>
      </div>

      <div className="ds-specimen">
        <Button variant="outline" size="sm" onClick={() => openMode('ready')}>
          {labels.ready}
        </Button>
        <code data-numeric>ready</code>
      </div>

      <div className="ds-specimen">
        <Button variant="outline" size="sm" onClick={() => openMode('updated')}>
          {labels.updated}
        </Button>
        <code data-numeric>updated</code>
      </div>

      <ComplianceAckDialog
        locale={locale}
        open={mode !== 'closed'}
        updatedFromVersion={mode === 'updated' ? '0.9' : null}
        termsChecked={termsChecked}
        riskChecked={riskChecked}
        onToggleTerms={setTermsChecked}
        onToggleRisk={setRiskChecked}
        onConfirm={() => setMode('closed')}
        onDismiss={() => setMode('closed')}
      />
    </div>
  )
}
