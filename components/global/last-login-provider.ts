import type { LoginProvider, OAuthUser } from '@/lib/web3/login-identity';

/** Provider badge for a landed OAuth session, written once the embedded wallet is linked. */
export function lastLoginProviderForUser(user: OAuthUser): LoginProvider {
  if (user?.google) return 'google';
  if (user?.twitter) return 'x';
  return 'metamask';
}
