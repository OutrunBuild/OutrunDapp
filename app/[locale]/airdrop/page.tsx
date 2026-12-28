import type { Metadata } from 'next';

import { AirdropClient } from '@/components/airdrop/airdrop-client';
import { OutrunShell } from '@/components/global/app-shell';
import { getCopy } from '@/components/global/copy';
import { getDisplayAccount } from '@/lib/data/site-data';
import { getDisplayLocale } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  const copy = getCopy(await getDisplayLocale());
  return { title: copy.airdrop.title };
}

export default async function LocalizedAirdrop() {
  const locale = await getDisplayLocale();
  const displayAccount = await getDisplayAccount();
  return (
    <OutrunShell locale={locale} current="airdrop" accountAddress={displayAccount.address}>
      <AirdropClient locale={locale} />
    </OutrunShell>
  );
}
