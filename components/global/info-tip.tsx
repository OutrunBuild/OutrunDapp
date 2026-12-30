'use client'

import { Info } from 'lucide-react'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** ⊙ info icon beside a label: shows the explanation on hover, takes no layout space.
    By default renders a focusable button (keyboard accessible, valid aria-label); hoverOnly is for
    hosts embedded inside another button — nested interactive elements are illegal, so the host's
    sr-only text provides the explanation */
export function InfoTip({ text, hoverOnly }: { text: string; hoverOnly?: boolean }) {
  if (hoverOnly) {
    return (
      <Tooltip>
        <TooltipTrigger render={<span className="create-info" aria-hidden="true" />}>
          <Info aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent>{text}</TooltipContent>
      </Tooltip>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger className="create-info" aria-label={text}>
        <Info aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  )
}
