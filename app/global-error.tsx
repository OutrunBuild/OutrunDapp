'use client';

import { productFontClassName } from '@/components/design-system/fonts';
import { RouteErrorFallback } from '@/components/global/route-error-fallback';
import { localeFromPathname } from '@/components/global/routes';

import './globals.css';

// Root-layout crash boundary: replaces the whole document, so it must be
// self-contained (own globals import, own html/body, font class). The paint film and
// scanlines from the root layout are absent here by design — this surface only needs
// to stay legible and offer Retry (Next 16 `retry` prop).
export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const locale = localeFromPathname(typeof window === 'undefined' ? '/' : window.location.pathname);

  return (
    <html lang={locale === 'zh' ? 'zh-CN' : 'en'}>
      <body className={productFontClassName}>
        <RouteErrorFallback error={error} retry={retry} locale={locale} />
      </body>
    </html>
  );
}
