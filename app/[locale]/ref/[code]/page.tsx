import { redirect } from 'next/navigation';

import { localePath } from '@/components/global/routes';
import { getDisplayLocale } from '@/lib/locale';
import { lookupReferralCode } from '@/lib/referral/server';
import { parseReferralShortCode, parseReferrerParam } from '@/lib/web3/referral-storage';

/**
 * Referral entry route (`/ref/<CODE>` or `/ref/0x...`):
 * - Valid 8-char Crockford Base32 short code: verify existence via OutrunBackend and redirect to
 *   the localized home carrying `?ref=<CODE>` (keeping raw wallet addresses out of the URL bar).
 * - Valid EVM address: preserve existing `?ref=<checksummed>` redirect for backward compatibility.
 * - Unknown / invalid code or unconfigured backend: redirect cleanly to the localized home page.
 */
export default async function ReferralRedirectPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const [{ code }, locale] = await Promise.all([params, getDisplayLocale()]);
  const base = localePath(locale, '/');

  const validAddress = parseReferrerParam(code);
  if (validAddress) {
    redirect(`${base}?ref=${validAddress}`);
  }

  const shortCode = parseReferralShortCode(code);
  if (shortCode) {
    // redirect() throws a control-flow signal, so it must stay outside the try/catch.
    const resolved = await lookupReferralCode(shortCode).catch(() => null);
    if (resolved) {
      redirect(`${base}?ref=${resolved.code}`);
    }
  }

  redirect(base);
}
