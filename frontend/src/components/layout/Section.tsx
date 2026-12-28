import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'

interface SectionProps {
  title: string
  detail?: string
  to?: string
  action?: string
  /** Controls at the right of the heading. */
  aside?: ReactNode
  className?: string
  children: ReactNode
}

export function Section({ title, detail, to, action, aside, className, children }: SectionProps) {
  return <Card className={cn('section', className)}>
    <CardHeader className="section-head">
      <div>
        <CardTitle><h2>{title}</h2></CardTitle>
        {detail && <p>{detail}</p>}
      </div>
      {to && action && <Button variant="ghost" size="sm" className="section-link" asChild>
        <Link to={to}>{action}<ArrowRight /></Link>
      </Button>}
      {aside}
    </CardHeader>
    {children}
  </Card>
}

/** Empty state that names the milestone delivering the data. */
export function PendingData({ children }: { children: ReactNode }) {
  return <div className="empty pending-data">{children}</div>
}
