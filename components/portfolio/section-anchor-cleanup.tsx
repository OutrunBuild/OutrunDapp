'use client'
// Portfolio-only: an old `#pf-…` hash in the address bar is navigation residue. Clear it once the
// page is hydrated; the browser has already scrolled to the anchor if there is one.
import { useEffect } from 'react'

import { clearPortfolioHash } from './section-anchor'

export function PortfolioSectionAnchorCleanup() {
  useEffect(() => {
    clearPortfolioHash()
  }, [])
  return null
}
