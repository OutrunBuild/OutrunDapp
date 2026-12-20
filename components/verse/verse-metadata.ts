import { getVerse } from '@/lib/data/site-data';

/**
 * Page title source for /memeverse/<verseId>: `app/**` may not reference the repository
 * (sample boundary keeps app/ as pure route shells), so the detail page's generateMetadata
 * reads the verse name through this component-layer helper. Returns null for an unknown id —
 * the caller then keeps the root default title, matching the page body's own notFound(). A
 * verse unreadable on every chain lands here too: the root default title also suits the page
 * body's error surface, so the miss reason is not asked on this path.
 */
export async function getVerseTitle(verseId: string): Promise<string | null> {
  // Keep the argument shape aligned with the param-less VersePage call (`getVerse(id, undefined)`):
  // React.cache keys on the argument list, so a one-argument call here would be a second slot.
  const verse = await getVerse(verseId, undefined);
  return verse?.name ?? null;
}
