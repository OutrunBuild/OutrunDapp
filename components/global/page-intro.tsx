import type { ReactNode } from 'react'

/** Glitch heading shared by every page header: `.ax-fault-title` renders its chroma/rip
 *  layers from `content: attr(data-dup)`, so both empty spans repeat the title text. */
export function FaultTitle({ dup, children }: { dup: string; children: ReactNode }) {
  return (
    <h1 className="ax-fault-title">
      {children}
      <span className="ax-fault-title__chroma" data-dup={dup} aria-hidden="true" />
      <span className="ax-fault-title__rip" data-dup={dup} aria-hidden="true" />
    </h1>
  )
}

/** Shared page header (header > div > FaultTitle + optional sub/children, optional aside).
 *  Stays a direct child of `.product-main` so the `.product-main:has(> .page-intro)` CSS
 *  trim still matches. Pure/server-safe: no hooks or client imports. */
export function PageIntro({
  title,
  dup,
  sub,
  className = 'page-intro',
  children,
  aside,
}: {
  title: ReactNode
  dup: string
  sub?: ReactNode
  className?: string
  children?: ReactNode
  aside?: ReactNode
}) {
  return (
    <header className={className}>
      <div>
        <FaultTitle dup={dup}>{title}</FaultTitle>
        {sub != null ? <p>{sub}</p> : null}
        {children}
      </div>
      {aside}
    </header>
  )
}
