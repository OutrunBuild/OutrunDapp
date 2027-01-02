import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

const SUPPORTED_LOCALE_SEGMENTS = new Set(['en', 'zh']);

/**
 * Paths excluded from proxy.ts (static assets and API routes) can otherwise resolve their first
 * segment as `[locale]` (e.g. `/fonts/portfolio`, `/api/airdrop`). Only the real locale segments
 * may render the shared locale page tree; the proxy rewrites both languages onto `/en/**`.
 */
export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!SUPPORTED_LOCALE_SEGMENTS.has(locale)) notFound();
  return children;
}
