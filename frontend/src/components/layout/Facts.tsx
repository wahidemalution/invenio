import type { ReactNode } from 'react'

/** Label above value, in columns, so a value never sits far from its label. */
export function Facts({ label, children }: { label: string; children: ReactNode }) {
  return <dl className="fact-grid" aria-label={label} role="list">{children}</dl>
}

export function Fact({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <div role="listitem" className={wide ? 'fact-wide' : undefined}><dt>{label}</dt><dd>{children}</dd></div>
}
