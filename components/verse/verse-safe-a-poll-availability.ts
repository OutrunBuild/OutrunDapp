/** Browser poll/retry availability: hidden tabs and offline browsers pause polling; becoming
 *  visible or online resumes. Shared by live polling and shared retry backoff. */
export function canPollLive(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  return true
}
