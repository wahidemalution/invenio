import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

export type Tone = 'healthy' | 'warning' | 'critical' | 'unknown'

/** Status always pairs colour with text, never colour alone (plan section 3). */
export function Status({ tone = 'unknown', children }: { tone?: Tone; children: ReactNode }) {
  return <Badge variant="outline" className={cn('status', tone !== 'unknown' && 'status-' + tone)}>
    <span className="status-dot" aria-hidden="true" />{children}
  </Badge>
}
