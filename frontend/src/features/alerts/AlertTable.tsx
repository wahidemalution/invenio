import { ChevronRight } from 'lucide-react'
import type { Alert } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Status } from '@/components/status/Status'
import { useSites } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { severityView, statusLabel } from './alerts'

export function AlertTable({ items, onOpen }: { items: Alert[]; onOpen: (id: string) => void }) {
  const tz = useDisplayTimezone()
  const sites = useSites()
  const code = (id: string | null) => id === null ? 'Semua site' : sites.data?.find(s => s.id === id)?.code ?? '—'
  return <div className="table-scroll"><Table aria-label="Daftar alert">
    <TableHeader><TableRow><TableHead>Alert</TableHead><TableHead>Tingkat</TableHead><TableHead>Status</TableHead><TableHead>Site</TableHead><TableHead>Dibuka</TableHead><TableHead><span className="sr-only">Detail</span></TableHead></TableRow></TableHeader>
    <TableBody>{items.map(a => {
      const s = severityView[a.severity]
      return <TableRow key={a.id}>
        <TableCell className="wrap">
          <button type="button" className="text-link row-title" onClick={() => onOpen(a.id)}>{a.title}</button>
          {a.suppressed_by && <span className="row-note">Ditekan pemeliharaan</span>}
          <span className="row-note mobile-alert-meta">{statusLabel[a.status]} · {code(a.site_id)} · {formatTime(a.opened_at, tz)}</span>
        </TableCell>
        <TableCell><Status tone={s.tone}>{s.label}</Status></TableCell>
        <TableCell>{statusLabel[a.status]}</TableCell>
        <TableCell className="mono">{code(a.site_id)}</TableCell>
        <TableCell>{formatTime(a.opened_at, tz)}</TableCell>
        <TableCell><Button variant="ghost" size="icon-sm" aria-label={`Buka detail ${a.title}`} onClick={() => onOpen(a.id)}><ChevronRight /></Button></TableCell>
      </TableRow>
    })}</TableBody>
  </Table></div>
}
