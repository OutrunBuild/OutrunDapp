import type { ImgHTMLAttributes } from 'react'

// Token asset identity icons (sUSDS/aUSDC serve the /faucet claim rows):
// - uAsset family (UUSD/UETH/UBNB; prefix matching also matches the Credit-variant
//   symbols, e.g. UETH(Credit)) = dark-neon mint: near-black amber
//   disc #221E08 + brand-yellow rim ring #FCEE0A + neon magenta #FF06B5 glyph (glow
//   is baked into the asset — token icons are brand-identity chrome, so the
//   data-layer zero-glow rule does not apply); glyph scales retuned per mark so the
//   ink height sits at ~71% of the disc ($ 1.12 / ETH diamond 0.72 / BNB kites 1.07)
// - Reserve/native/yield-bearing tokens (BNB/ETH/USDC/USDT/sUSDS/aUSDC) = official
//   token icons: USDC/USDT/ETH/BNB from the CoinGecko/Trust Wallet token asset
//   sources; sUSDS = Sky's official CoinGecko-listed asset (assets.coingecko.com
//   coins/52721, green coin with a white S); aUSDC = the combined mark embedded in
//   Aave's official aave-ui-kit (USDC + Aave badge, 256 SVG) — third-party assets do
//   not wear the brand emblem; official marks are used
const TOKEN_ICON: Record<string, string> = {
  UUSD: '/tokens/uusd.svg',
  UETH: '/tokens/ueth.svg',
  UBNB: '/tokens/ubnb.svg',
  BNB: '/tokens/bnb.png',
  ETH: '/tokens/eth.png',
  USDC: '/tokens/usdc.png',
  USDT: '/tokens/usdt.png',
  sUSDS: '/tokens/susds.png',
  aUSDC: '/tokens/ausdc.svg',
}

/** Whether a known token icon exists (uAsset brand emblem + reserve/native official
 * icons, prefix matching) */
export function hasTokenIcon(symbol: string): boolean {
  return Object.keys(TOKEN_ICON).some((prefix) => symbol.startsWith(prefix))
}

// Yield-source protocol marks (the positions Source column): the source names the protocol
// paying the yield, so mapped sources render the protocol's icon+wordmark logo INSTEAD of any
// symbol text — sUSDS = Sky Savings Rate → Sky's official logo lockup (sky.money
// Logo-Monochrome, white pinwheel + wordmark built for dark surfaces). The colored pinwheel
// alone was rejected (icon-only reads too small to name), as was icon+ticker text (no
// token symbol in the Source slot). Unmapped sources keep the symbol text
const SOURCE_ICON: Record<string, string> = {
  sUSDS: '/tokens/sky-logo.svg',
}

/** Whether a protocol brand mark exists for the source (Source column renders the logo
 * lockup for mapped sources, symbol text otherwise) */
export function hasSourceIcon(symbol: string): boolean {
  return SOURCE_ICON[symbol] != null
}

export function SourceIconMark({
  symbol,
  size = 20,
  alt,
  style,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & { symbol: string; size?: number; alt?: string }) {
  const src = SOURCE_ICON[symbol]
  if (!src) return <TokenIconMark symbol={symbol} size={size} alt={alt} style={style} {...props} />
  // Block size only: logo lockups are wider than tall, the img keeps its own aspect ratio
  const mergedStyle = { blockSize: size, ...style }
  return <img {...props} src={src} alt={alt ?? ''} style={mergedStyle} />
}

/** Token icon with a direct-child 2-char fallback badge when no known mark exists */
export function TokenGlyph({
  symbol,
  size = 28,
  fallback,
  fallbackClassName = 'token-select__badge',
}: {
  symbol: string
  size?: number
  fallback?: string
  fallbackClassName?: string
}) {
  if (hasTokenIcon(symbol)) {
    return <TokenIconMark symbol={symbol} size={size} aria-hidden="true" />
  }
  return (
    <span className={fallbackClassName} aria-hidden="true">
      {fallback ?? symbol.slice(0, 2)}
    </span>
  )
}

export function TokenIconMark({
  symbol,
  size = 20,
  alt,
  style,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & { symbol: string; size?: number; alt?: string }) {
  const hit = Object.entries(TOKEN_ICON).find(([prefix]) => symbol.startsWith(prefix))
  if (!hit) return null
  const mergedStyle = { inlineSize: size, blockSize: size, ...style }
  return <img {...props} src={hit[1]} alt={alt ?? ''} style={mergedStyle} />
}
