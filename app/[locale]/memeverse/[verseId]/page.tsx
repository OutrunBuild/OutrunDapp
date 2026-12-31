import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { narrowVerseQuery, verseHref } from '@/components/global/routes';
import { VersePage } from '@/components/verse/verse-page';
import { getDisplayLocale } from '@/lib/locale';
import { readVerseTitle } from '@/lib/data/verse-reads';

import './verse.css';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; verseId: string }>;
}): Promise<Metadata> {
  const { verseId } = await params;
  const title = await readVerseTitle(verseId);
  // Unknown id keeps the root default: the page body owns the notFound() surface
  if (!title) return {};

  return { title };
}

export default async function LocalizedVerse({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; verseId: string }>;
  searchParams: Promise<{ tab?: string; action?: string; chain?: string }>;
}) {
  const [{ verseId }, search, locale] = await Promise.all([
    params,
    searchParams,
    getDisplayLocale(),
  ]);
  // verse-NNN shape converges to the numeric segment (canonical = /memeverse/<numeric verseId>; 307 so browsers do not cache the redirect while these paths resolve)
  const legacy = /^verse-(\d+)$/i.exec(verseId);
  if (legacy) {
    const { tab, action, chain } = narrowVerseQuery(search);
    redirect(verseHref(locale, verseId, tab, action, chain));
  }
  return (
    <VersePage
      locale={locale}
      verseId={verseId}
      tab={search.tab}
      action={search.action}
      chain={search.chain}
    />
  );
}
