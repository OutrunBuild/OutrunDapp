# Vendored Latin faces

Byte-identical copies of the woff2 artifacts Google Fonts served to the previous
`next/font/google` setup (next@16.4.3 compile, vendored 2026-11-16). `fonts.ts`
consumes them via `next/font/local`, so builds never contact Google. Visitors always
fetched fonts from this site's own origin — this directory removes the build machine's
network dependency (an offline dev machine used to silently lock every face onto the
system fallback; a build machine failed the build outright).

| file | family | weights | sha256 (first 12) |
| --- | --- | --- | --- |
| `saira-condensed-latin-600.woff2` | Saira Condensed | 600 | `6cc20b70e1ec` |
| `saira-condensed-latin-700.woff2` | Saira Condensed | 700 | `4773efcf48db` |
| `ibm-plex-sans-latin-variable.woff2` | IBM Plex Sans | 400–700 (single variable file) | `056e4e2459f5` |
| `ibm-plex-mono-latin-400.woff2` | IBM Plex Mono | 400 | `52de70091213` |
| `ibm-plex-mono-latin-500.woff2` | IBM Plex Mono | 500 | `f17f51948d10` |
| `ibm-plex-mono-latin-600.woff2` | IBM Plex Mono | 600 | `5b7716398b82` |

Scope: latin subset only (the site's own copy is en/zh and the CJK side self-hosts its
own subset). latin-ext / cyrillic / greek / vietnamese faces are intentionally absent;
glyphs outside the latin unicode-range fall through the stack exactly as they did under
Google's unicode-range'd faces.

Licenses: SIL Open Font License 1.1 — `OFL.saira-condensed.txt`,
`OFL.ibm-plex-sans.txt`, `OFL.ibm-plex-mono.txt` (redistribution permitted with the
license text, kept here verbatim).

Refresh after a deliberate family upgrade: re-download the families from the Google
css2 API (needs network/proxy), serve one `next/font/google` compile so the artifacts
land in `.next/static/media` with a dev CSS snapshot, then run
`node scripts/vendor-latin-fonts.mjs <dev-css-snapshot> .next/static/media` and paste
the emitted src-array snippet into `fonts.ts`.
