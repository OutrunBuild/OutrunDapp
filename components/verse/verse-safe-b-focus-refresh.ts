'use client'

import { useEffect, useRef } from 'react'

export type FocusRefreshOptions = {
  /** Register the listeners only while enabled (default true). */
  enabled?: boolean
  /** Minimum gap between refreshes; 0 = no throttle (default 0). */
  minIntervalMs?: number
}

/** Re-run a read when the tab becomes visible or regains focus. The latest callback is kept
 *  in a ref so inline closures do not re-subscribe; listeners register once (or when the
 *  enabled/minIntervalMs options change) and are removed on unmount. */
export function useFocusRefresh(
  onRefresh: () => void,
  { enabled = true, minIntervalMs = 0 }: FocusRefreshOptions = {},
): void {
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh
  const lastRunRef = useRef(0)

  useEffect(() => {
    if (!enabled) return
    const onFocus = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (minIntervalMs > 0 && now - lastRunRef.current < minIntervalMs) return
      lastRunRef.current = now
      onRefreshRef.current()
    }
    document.addEventListener('visibilitychange', onFocus)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onFocus)
      window.removeEventListener('focus', onFocus)
    }
  }, [enabled, minIntervalMs])
}
