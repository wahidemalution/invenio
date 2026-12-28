import type { ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

/** Four figures on one surface, two by two on a small screen. */
export function Figures({ label, children }: { label: string; children: ReactNode }) {
  return <Card className="stats figures" role="group" aria-label={label}>{children}</Card>
}

export function Figure({ label, value, unit, tone, children }: { label: string; value: string; unit?: string; tone?: 'critical'; children?: ReactNode }) {
  return <dl className="stat">
    <dt className="stat-label">{label}</dt>
    <dd><strong className={tone && `figure-${tone}`}>{value}{unit && <small> {unit}</small>}</strong></dd>
    {children}
  </dl>
}

/** The shape of the page while its first data is on the way. */
export function LoadingFigures({ what, height }: { what: string; height: number }) {
  return <div className="stack" role="status"><span className="sr-only">Loading {what}…</span><Skeleton className="h-28" /><Skeleton style={{ height }} /></div>
}
