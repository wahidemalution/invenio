import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { View } from './reportFilters'
import { Segmented } from './Segmented'

const views = [{ value: 'matrix', label: 'Matrix' }, { value: 'rows', label: 'Rows' }] as const

export interface SiteReport { code: string; detail: string; note?: ReactNode; /** Needs a look: open from the start. */ urgent?: boolean; table: ReactNode }

/** One foldable table per site, or the same records as rows. Closed tables are not drawn. */
export function SiteReports({ title, detail, sites, view, onView, rows }: { title: string; detail: string; sites: SiteReport[]; view: View; onView: (v: View) => void; rows: ReactNode }) {
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const urgent = sites.some(s => s.urgent)
  const isOpen = (s: SiteReport, i: number) => chosen[s.code] ?? (urgent ? !!s.urgent : i === 0)
  const all = sites.every(isOpen)
  return <section className="site-reports" aria-label={title}>
    <div className="site-reports-head">
      <div><h2>{title}</h2><p>{detail}</p></div>
      <div className="form-actions">
        {view === 'matrix' && sites.length > 1 && <Button variant="outline" onClick={() => setChosen(prev => ({ ...prev, ...Object.fromEntries(sites.map(s => [s.code, !all])) }))}>{all ? 'Collapse all' : 'Expand all'}</Button>}
        <Segmented bare label="Report layout" value={view} options={views} onChange={onView} />
      </div>
    </div>
    {view === 'rows' ? rows : sites.map((s, i) => <Collapsible key={s.code} open={isOpen(s, i)} onOpenChange={open => setChosen(prev => ({ ...prev, [s.code]: open }))} asChild>
      <Card className="section site-report">
        <h3><CollapsibleTrigger className="site-report-head"><ChevronRight aria-hidden="true" /><strong>{s.code}</strong> <span className="muted">{s.detail}</span>{s.note && <span className="site-report-note">{s.note}</span>}</CollapsibleTrigger></h3>
        <CollapsibleContent>{s.table}</CollapsibleContent>
      </Card>
    </Collapsible>)}
  </section>
}
