import { redirect } from 'next/navigation';

import { localePath } from '@/components/global/routes';
import { getDisplayLocale } from '@/lib/locale';
import { lookupReferralCode } from '@/lib/referral/server';
import { parseReferralShortCode } from '@/lib/web3/referral-storage';

/**
 * Referral entry route (`/ref/<CODE>`): a valid 8-char Crockford Base32 short code that exists in
 * OutrunBackend redirects to the localized home carrying `?ref=<CODE>`. Anything else (unknown or
 * malformed code, wallet address, unconfigured backend) redirects to the localized home page.
 */
export default async function ReferralRedirectPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const [{ code }, locale] = await Promise.all([params, getDisplayLocale()]);
  const base = localePath(locale, '/');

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
