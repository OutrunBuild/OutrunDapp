'use client'

import { useEffect, useRef, useState } from 'react'

/** Shared clipboard copy hook (CopyAddress / VerseShare / ReferralLinkPanel):
 *  success → copied resets 1600ms after the latest copy; optional-chained
 *  clipboard, a failed write is dropped silently (no failure state), and the
 *  reset timer is cleared on reset and unmount */
export function useCopy() {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  const mounted = useRef(true)

  const clearTimer = () => {
    if (timer.current != null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimer()
    }
  }, [])

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        if (!mounted.current) return
        setCopied(true)
        clearTimer()
        timer.current = window.setTimeout(() => {
          timer.current = null
          if (mounted.current) setCopied(false)
        }, 1600)
      },
      () => {},
    )
  }
  const reset = () => {
    clearTimer()
    setCopied(false)
  }
  return { copied, copy, reset }
}
