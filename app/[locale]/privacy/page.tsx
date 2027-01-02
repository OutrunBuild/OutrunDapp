import type { Metadata } from 'next';

import { LegalDocumentPage } from '@/components/compliance/legal-document-page';
import { getCopy } from '@/components/global/copy';
import { getDisplayLocale } from '@/lib/locale';

import '../legal.css';

export async function generateMetadata(): Promise<Metadata> {
  const copy = getCopy(await getDisplayLocale());
  return { title: copy.common.privacy };
}

export default async function LocalizedPrivacy() {
  const locale = await getDisplayLocale();
  return <LegalDocumentPage locale={locale} kind="privacy" />;
}
