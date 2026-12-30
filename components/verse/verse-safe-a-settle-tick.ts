'use client'

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'

import type { TxDisplay } from '@/lib/web3/tx-center'

/** Balance-refresh tick: increments on each non-confirmed -> confirmed transition so wallet
 *  balance probes re-read once a write lands. Returns the tick plus its setter for flows that
 *  also bump on their own triggers (timers, row maturity). */
export function useSettleTick(
  display: TxDisplay,
): readonly [number, Dispatch<SetStateAction<number>>] {
  const [settleTick, setSettleTick] = useState(0)
  const prevDisplayRef = useRef<string | null>(null)
  useEffect(() => {
    if (display === 'confirmed' && prevDisplayRef.current !== 'confirmed') {
      setSettleTick((tick) => tick + 1)
    }
    prevDisplayRef.current = display
  }, [display])
  return [settleTick, setSettleTick] as const
}
