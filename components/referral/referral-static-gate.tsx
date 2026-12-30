'use client'

import type { ReactNode } from 'react'

import { useAccountCenter } from '../global/use-account-center'

import { isLiveReferralAccount } from './referral-account-predicate'

/** Hides static SSR referral slots when ReferralAccountPanel is active for a real connected wallet,
 *  preventing duplicate stats/link/pending cards while preserving SSR fallback and null-slot tests. */
export function ReferralStaticGate({ children }: { children: ReactNode }) {
  const center = useAccountCenter()
  if (isLiveReferralAccount(center)) return null
  return <>{children}</>
}
