'use client'
// Portfolio section anchors (`#pf-actions`, `#pf-assets`, …) are navigation, not page identity.
// Keep the in-page scroll, but do not leave the hash in the address bar after the jump.

const SECTION_HASH = /^#pf-/

/** Drop a portfolio section hash from the URL without adding a history entry. */
export function clearPortfolioHash(): void {
  if (typeof window === 'undefined') return
  if (!SECTION_HASH.test(window.location.hash)) return
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
}

/** Scroll to a section anchor and clean the URL. False when the target does not exist. */
export function scrollToPortfolioSection(href: string): boolean {
  if (typeof document === 'undefined') return false
  const target = document.getElementById(href.replace(/^#/, ''))
  // A chip can point at a section that is structurally absent (zero to-do rows). The URL still
  // gets cleaned; there is simply nothing to scroll to.
  if (target == null) {
    clearPortfolioHash()
    return false
  }
  target.scrollIntoView({ block: 'start' })
  // Keyboard users continue from the section they navigated to, not from the chip they left.
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
  target.focus({ preventScroll: true })
  clearPortfolioHash()
  return true
}
