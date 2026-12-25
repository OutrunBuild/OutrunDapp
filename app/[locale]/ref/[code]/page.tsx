import { redirect } from 'next/navigation';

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
  const base = locale === 'zh' ? '/zh' : '/';
  const valid = parseReferrerParam(code);
  redirect(valid ? `${base}?ref=${valid}` : base);
}
