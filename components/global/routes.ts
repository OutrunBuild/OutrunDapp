// URL scheme: language state lives in the URL — en has no prefix (the proxy
// internally rewrites to /en/**), zh carries the /zh prefix; the memeverse detail page
// uses a numeric segment (= the on-chain uint256 verseId convention), sample row ids
// (verse-021) stay in the data layer. The create and discovery pages live under the
// /memeverse/* domain — /memeverse/launch and /memeverse/explore.
// Zero-side-effect language switching: /zh/** is likewise rewritten to /en/** inside
// the proxy; cross-language navigation shares one route tree (soft navigation does not
// remount, component state fully preserved);
// the display language is written by the proxy into the x-locale request header and
// read by pages via lib/locale.ts getDisplayLocale().
import type { Locale } from '@/lib/data/site-data'

/** Build a path per locale: en has no prefix (home='/'), zh adds the /zh prefix
 * (home='/zh') */
export function localePath(locale: Locale, path: string): string {
  if (locale === 'zh') return path === '' || path === '/' ? '/zh' : `/zh${path}`
  return path === '' || path === '/' ? '/' : path
}

/** Client-side display language for shell-less fallback surfaces
 * (app/error.tsx / app/global-error.tsx): the URL prefix is the sole language
 * source of truth, and client fallbacks cannot read the x-locale request header,
 * so derive it from the visible pathname (/zh/** → zh, anything else → en — same
 * branch semantics as the proxy's zh rewrite). Lives here, not lib/locale.ts,
 * because that module imports next/headers (server-only) */
export function localeFromPathname(pathname: string): Locale {
  return pathname === '/zh' || pathname.startsWith('/zh/') ? 'zh' : 'en'
}

/** Strip the /zh locale prefix from a client-URL pathname ('/zh' → '', '/zh/x' → '/x'). */
export function stripZhPrefix(pathname: string): string {
  return pathname.replace(/^\/zh(?=\/|$)/, '')
}

/** verse-NNN row id (verse-021) → numeric URL segment (21); returns the input unchanged
 * if parsing fails */
export function versePathSegment(verseId: string): string {
  const match = /^verse-0*(\d+)$/i.exec(verseId)
  return match ? match[1] : verseId
}

/** Route verseId segment → exact decimal string, or null when absent/non-numeric.
 * The value is an on-chain uint256 (up to 78 digits) and must stay a string end to
 * end: Number() silently destroys precision (5.28e76), so downstream BigInt(verseId)
 * would target a wrong/nonexistent verse id on-chain. */
export { parseVerseIdParam } from '@/lib/web3/verse-id'

/** The trading desk's five tab keys (?tab= deep-link whitelist — matches VerseTabs'
 * ToggleGroupItem value) */
export const VERSE_TAB_KEYS = ['liquidity', 'pol', 'vault', 'dao', 'claim'] as const

/** URL ?tab=/?action=/?chain= raw values → whitelist narrowing (unknown values and case
 * variants are dropped; action only accepts withdraw — same convention as the VersePage
 * consumer; chain accepts a decimal chain id string, the landed-set check stays with the
 * VersePage consumer which owns the deployed set) */
export function narrowVerseQuery(
  search: { tab?: string; action?: string; chain?: string },
): { tab?: (typeof VERSE_TAB_KEYS)[number]; action?: 'withdraw'; chain?: string } {
  const tab = VERSE_TAB_KEYS.find((key) => key === search.tab)
  const action = search.action === 'withdraw' ? 'withdraw' : undefined
  const chain = typeof search.chain === 'string' && /^\d+$/.test(search.chain) ? search.chain : undefined
  return { tab, action, chain }
}

export function verseHref(
  locale: Locale,
  verseId: string,
  /** Trading desk tab deep link (?tab=; liquidity = default, no query — validated by
   * VersePage's whitelist) */
  tab?: (typeof VERSE_TAB_KEYS)[number],
  /** In-tab view deep link (?action=; only the vault tab accepts withdraw —
   * validated by VersePage's whitelist) */
  action?: 'withdraw',
  /** View-chain selector (?chain=; decimal chain id — validated by VersePage against the
   * landed set, unknown chains fall back to the governance chain) */
  chain?: string,
): string {
  const params = new URLSearchParams()
  if (tab && tab !== 'liquidity') params.set('tab', tab)
  if (action) params.set('action', action)
  if (chain) params.set('chain', chain)
  const query = params.size > 0 ? `?${params.toString()}` : ''
  return localePath(locale, `/memeverse/${versePathSegment(verseId)}${query}`)
}
