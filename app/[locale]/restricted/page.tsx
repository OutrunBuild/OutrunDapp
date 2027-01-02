import type { Metadata } from 'next';

import { RestrictedPage } from '@/components/compliance/restricted-page';
import { getRestrictedNotice } from '@/lib/compliance/legal-documents';
import { getDisplayLocale } from '@/lib/locale';

import '../legal.css';

export async function generateMetadata(): Promise<Metadata> {
  const notice = getRestrictedNotice(await getDisplayLocale());
  return { title: notice.title };
}

export default async function LocalizedRestricted() {
  const locale = await getDisplayLocale();
  return <RestrictedPage locale={locale} />;
}
