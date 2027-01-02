'use client'

// Header page-chain selector: one of the site's two chain-switch entries (the verse
// hero's chain icons are the other). Shows and switches the GLOBAL PAGE CHAIN — the
// chain whose data the page renders and the chain transactions target; the wallet
// silently follows (PageChainProvider). Hidden on surfaces with no page-chain scope:
// info-only pages, plus /portfolio, whose data is all-chain and whose actions pick
// their own chain.
import { useState } from 'react'
import { usePathname } from 'next/navigation'
import { Check, ChevronDown } from 'lucide-react'

import { ChainLogoMark } from './chain-icons'

import type { ChainInfo, Locale } from '@/lib/data/site-data'

import { getCopy } from './copy'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { usePageChain } from './page-chain-provider'
import { stripZhPrefix } from './routes'

// Surfaces with no page-chain scope keep no selector: the marketing home, the discovery
// list (its ?chain= dropdown is that page's own data filter), the referral page, the
// design-system showcase, /portfolio (all-chain data; Bridge and Mint select their own
// chains), /airdrop (its claim chain comes from the Airdrop API config and the lock),
// and the static legal/restricted documents.
// Client URLs carry the /zh locale prefix — strip it first.
const NO_PAGE_CHAIN_PATHS = [
  '/portfolio',
  '/memeverse/explore',
  '/referral',
  '/design-system',
  '/airdrop',
  '/terms',
  '/privacy',
  '/risk',
  '/restricted',
];

function hiddenOn(pathname: string): boolean {
  // The zh home is '/zh' (no trailing slash) — the strip leaves '', which IS the root.
  const path = stripZhPrefix(pathname);
  const normalized = path === '' ? '/' : path;
  return normalized === '/' || NO_PAGE_CHAIN_PATHS.some((p) => normalized === p || normalized.startsWith(`${p}/`));
}

export function ChainSelectorDialog({ locale, chains }: { locale: Locale; chains: ChainInfo[] }) {
  const copy = getCopy(locale)
  const pathname = usePathname()
  const { pageChainId, setPageChain } = usePageChain()
  const [open, setOpen] = useState(false)

  if (hiddenOn(pathname)) return null

  const listed = chains.find((chain) => chain.chainId === pageChainId)
  const activeName = listed ? listed.name : '—'
  // The ≤54rem tier hides the current-chain span, so the trigger needs its own name;
  // without a listed chain the suffix is dropped rather than announced as "—".
  const triggerLabel = listed ? `${copy.common.switchChain} · ${listed.name}` : copy.common.switchChain

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className="chain-dialog__trigger"
        aria-label={triggerLabel}
        render={<button type="button" />}
      >
        <ChainLogoMark chainId={pageChainId} />
        <span className="chain-dialog__trigger-current">{activeName}</span>
        <ChevronDown aria-hidden="true" className="size-3.5" />
      </DialogTrigger>
      <DialogContent className="chain-dialog__panel">
        <DialogTitle className="sr-only">{copy.common.switchChain}</DialogTitle>
        <ul className="chain-dialog__list">
          {chains.map((chain) => (
            <li key={chain.chainId}>
              <button
                type="button"
                className="chain-dialog__option"
                data-active={chain.chainId === pageChainId ? 'true' : undefined}
                onClick={() => {
                  setPageChain(chain.chainId)
                  setOpen(false)
                }}
              >
                <span className="chain-dialog__option-name">
                  <ChainLogoMark chainId={chain.chainId} size={18} />
                  {chain.name}
                </span>
                {chain.chainId === pageChainId ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  )
}
