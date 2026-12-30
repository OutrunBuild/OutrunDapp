export const ACCOUNT_COOKIE = 'outrun_account'

export function readAccountCookie(): string | null {
  try {
    if (typeof document === 'undefined') return null
    const entry = document.cookie
      .split(/;\s*/)
      .find((part) => part.startsWith(`${ACCOUNT_COOKIE}=`))
    return entry != null ? entry.slice(ACCOUNT_COOKIE.length + 1) : null
  } catch {
    return null
  }
}

export function writeAccountCookie(address: string): boolean {
  try {
    if (typeof document === 'undefined') return false
    document.cookie = `${ACCOUNT_COOKIE}=${address}; path=/; samesite=lax; secure`
  } catch {
    return false
  }
  return readAccountCookie() === address
}

export function clearAccountCookie(): boolean {
  try {
    if (typeof document === 'undefined') return false
    document.cookie = `${ACCOUNT_COOKIE}=; path=/; max-age=0; samesite=lax; secure`
  } catch {
    return false
  }
  return readAccountCookie() === null
}
