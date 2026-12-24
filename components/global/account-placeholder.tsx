'use client'

import { CircleUserRound } from 'lucide-react'

import { Button } from '@/components/ui/button'

/** Hydrating placeholder: same footprint as the connected button, structure-
 * faithful skeleton (state-matrix state.data.loading) with the accent chrome dropped while the
 * wallet island restores — `data-restoring` pins border/content to the gray degrade
 * family (a yellow action light on a control that cannot act yet is false
 * signaling); icon + word-scale label-slot bar breathe as one cluster, so the
 * restore window reads as loading, not a broken render. The bar is decorative
 * (aria-hidden); the accessible name stays on the button's aria-label. */
export function AccountPlaceholder({ label }: { label: string }) {
  return (
    <Button
      type="button"
      size="default"
      className="wallet-control ax-ghost-cta"
      data-restoring
      aria-busy="true"
      disabled
      aria-label={label}
    >
      <CircleUserRound data-icon="inline-start" aria-hidden="true" />
      <span className="wallet-control__placeholder-bar" aria-hidden="true" />
    </Button>
  )
}
