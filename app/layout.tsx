import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';

import { productFontClassName } from '@/components/design-system/fonts';
import { FontPreloadLinks } from '@/components/design-system/font-preload';
import { getCopy } from '@/components/global/copy';
import { Web3Providers } from '@/components/global/web3-providers';
import { COMPLIANCE_RESTRICTED_HEADER } from '@/lib/compliance/geo-policy';
import { getDisplayLocale } from '@/lib/locale';
import { hasServerSessionHint, SESSION_MARKER_COOKIE } from '@/lib/web3/session-hint';

import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const copy = getCopy(await getDisplayLocale());

  return {
    title: {
      default: copy.meta.rootTitle,
      template: copy.meta.titleTemplate,
    },
    description: copy.meta.homeDescription,
    icons: {
      icon: [
        { url: '/brand/favicon.svg', type: 'image/svg+xml' },
        { url: '/brand/favicon.ico', type: 'image/x-icon' },
      ],
    },
  };
}

export const viewport: Viewport = {
  colorScheme: 'dark',
  themeColor: '#0A0A10',
  width: 'device-width',
  initialScale: 1,
  userScalable: true,
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Document-level language: zh traffic is internally rewritten onto the /en tree, so the [locale]
  // segment is always 'en' and x-locale is the only display-language source. Body-level portals
  // (dialogs mount on document.body), app/not-found.tsx and the route-level app/error.tsx have no
  // closer declaration and inherit this value (global-error replaces the whole document and
  // declares its own); the .outrun-site subtree re-declares it for the language-specific CSS hooks.
  const [locale, cookieStore, headerList] = await Promise.all([
    getDisplayLocale(),
    cookies(),
    headers(),
  ]);
  const restrictedSurface = headerList.get(COMPLIANCE_RESTRICTED_HEADER) === '1';
  const initialSessionHint = restrictedSurface
    ? false
    : hasServerSessionHint({
        session: cookieStore.get(SESSION_MARKER_COOKIE)?.value,
        account: cookieStore.get('outrun_account')?.value,
      });

  return (
    <html
      lang={locale === 'zh' ? 'zh-CN' : 'en'}
      data-scroll-behavior="smooth"
      suppressHydrationWarning
    >
      <body className={productFontClassName}>
        <FontPreloadLinks />
        {/* Turbulence filters for the title signal distortion (referenced by .ax-fault-title glitch burst frames, globals.css):
              x frequency ≈ 0 → each scanline shifts horizontally as a whole = signal-tear texture; baseFrequency x
              staying 0 is the shape signature */}
        <svg aria-hidden="true" focusable="false" className="ax-fault-defs">
          <defs>
            <filter id="fault-turb-a" x="-20%" y="-20%" width="140%" height="140%">
              <feTurbulence type="fractalNoise" baseFrequency="0 0.55" numOctaves="1" seed="7" />
              <feDisplacementMap
                in="SourceGraphic"
                scale="7"
                xChannelSelector="R"
                yChannelSelector="R"
              />
            </filter>
            <filter id="fault-turb-b" x="-20%" y="-20%" width="140%" height="140%">
              <feTurbulence type="fractalNoise" baseFrequency="0 0.8" numOctaves="1" seed="2" />
              <feDisplacementMap
                in="SourceGraphic"
                scale="3.5"
                xChannelSelector="R"
                yChannelSelector="R"
              />
            </filter>
          </defs>
        </svg>
        {restrictedSurface ? (
          children
        ) : (
          <Web3Providers locale={locale} initialSessionHint={initialSessionHint}>
            {children}
          </Web3Providers>
        )}
        {/* Site-wide CRT scanlines, mounted at body level: a single horizontal-stripe component — when it
            hung at the end of the shell, dialog portals (mounted on body, z-50) painted above it and missed the film; at body level
            z-overlay covers all content including dialogs, so pages and dialogs share one film */}
        <div className="ax-scanlines" aria-hidden="true" />
      </body>
    </html>
  );
}
