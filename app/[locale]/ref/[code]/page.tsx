import { redirect } from 'next/navigation';

import { localePath } from '@/components/global/routes';
import { getDisplayLocale } from '@/lib/locale';
import { parseReferrerParam } from '@/lib/web3/referral-storage';

/**
 * Short referral entry route (`/ref/0x...`). Validates the address and redirects to the localized
 * home page carrying `?ref=<checksummed>` so the client shell captures it into localStorage.
 */
export default async function ReferralRedirectPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const [{ code }, locale] = await Promise.all([params, getDisplayLocale()]);
  const base = localePath(locale, '/');
  const valid = parseReferrerParam(code);
  redirect(valid ? `${base}?ref=${valid}` : base);
}
