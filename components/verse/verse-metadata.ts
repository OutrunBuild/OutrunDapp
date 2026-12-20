import { readVerseTitle } from '@/lib/data/verse-reads';

/**
 * Page title source for /memeverse/<verseId>: `app/**` may not reference the repository
 * (sample boundary keeps app/ as pure route shells), so the detail page's generateMetadata
 * reads the verse name through this component-layer helper. Returns null for an unknown id —
 * the caller then keeps the root default title, matching the page body's own notFound(). A
 * verse unreadable on every chain lands here too: the root default title also suits the page
 * body's error surface, so the miss reason is not asked on this path.
 */
export async function getVerseTitle(verseId: string): Promise<string | null> {
  // Lightweight canonical-name read through the same per-chain Graph detail cache the page's
  // getVerse uses, avoiding a second full loadVerse mapping for the metadata pass.
  return readVerseTitle(verseId);
}
