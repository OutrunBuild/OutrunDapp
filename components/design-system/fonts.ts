import localFont from 'next/font/local'

// Production font source — vendored latin faces, zero build-time network dependency.
// tokens.css composes these variables into --font-display / --font-body / --font-data.
// Declare each family exactly once.
//
// The files under fonts/latin/ are byte-identical to the woff2 artifacts Google served
// the previous next/font/google setup (decision-log 2026-11-16; refresh via
// scripts/vendor-latin-fonts.mjs after a deliberate family upgrade). next/font/local
// still self-hosts: visitors fetch fonts from this site's own origin, never from
// Google — the removed dependency is the build machine's, whose offline state used to
// lock every face onto the system fallback silently (dev) or fail the build (prod).
//
// unicode-range on every face pins each file to Google's latin-subset range, so glyphs
// outside it (≈ / CJK / exotic scripts) fall through the stack exactly as the ranged
// Google faces did: 'Noto Sans SC' first, then system-ui. preload (default on) covers
// only these latin faces — mirroring the previous subsets: ['latin'] behavior.
// Top-level `declarations` are emitted into every face of the family, and all faces
// share this one latin range. The array is written out inline per family: next/font's
// SWC transform rejects loader options that are not explicitly written literals.
//
// display stays swap: with optional, in development (dev server static assets are uncached,
// every refresh loads cold) and under any cache-bypassing refresh, a font that misses the 100ms
// block period locks the whole page onto the fallback forever, never re-dressing — users actually
// saw the system sans impersonating Noto. The real cause of refresh flicker = Next not emitting
// next/font preload for dynamic route segments; font-preload.tsx fixes the Latin side by
// re-emitting preloads.
//
// IBM Plex Sans ships as one variable file: Google serves wght 400-700 as a single
// artifact, so the per-weight entries below share it (one file, four @font-face rows).
//
// Chinese Noto Sans SC is not declared here: next/font's form =
// 4 weights × 113 shards = 452 non-preloadable faces, the main refresh-flicker source; replaced
// with a self-hosted single-file variant subsetting all site copy (artifact of
// scripts/build-cjk-font.mjs; @font-face and preload in font-preload.tsx, coverage audit via
// pnpm check:cjk-font).

export const sairaCondensed = localFont({
  src: [
    { path: './fonts/latin/saira-condensed-latin-600.woff2', weight: '600' },
    { path: './fonts/latin/saira-condensed-latin-700.woff2', weight: '700' },
  ],
  display: 'swap',
  variable: '--font-d1-display',
  declarations: [
    // localFont derives the @font-face family name from the export identifier
    // ('sairaCondensed') — override it to the real name that tokens.css stacks,
    // DOM queries and user-facing fallbacks match on.
    { prop: 'font-family', value: "'Saira Condensed'" },
    {
      prop: 'unicode-range',
      value:
        'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
    },
  ],
})

export const ibmPlexSans = localFont({
  src: [
    { path: './fonts/latin/ibm-plex-sans-latin-variable.woff2', weight: '400' },
    { path: './fonts/latin/ibm-plex-sans-latin-variable.woff2', weight: '500' },
    { path: './fonts/latin/ibm-plex-sans-latin-variable.woff2', weight: '600' },
    { path: './fonts/latin/ibm-plex-sans-latin-variable.woff2', weight: '700' },
  ],
  display: 'swap',
  variable: '--font-d1-body',
  declarations: [
    { prop: 'font-family', value: "'IBM Plex Sans'" },
    {
      prop: 'unicode-range',
      value:
        'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
    },
  ],
})

export const ibmPlexMono = localFont({
  src: [
    { path: './fonts/latin/ibm-plex-mono-latin-400.woff2', weight: '400' },
    { path: './fonts/latin/ibm-plex-mono-latin-500.woff2', weight: '500' },
    { path: './fonts/latin/ibm-plex-mono-latin-600.woff2', weight: '600' },
  ],
  display: 'swap',
  variable: '--font-plex-mono',
  declarations: [
    { prop: 'font-family', value: "'IBM Plex Mono'" },
    {
      prop: 'unicode-range',
      value:
        'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
    },
  ],
})

export const productFontClassName = [
  sairaCondensed.variable,
  ibmPlexSans.variable,
  ibmPlexMono.variable,
].join(' ')
