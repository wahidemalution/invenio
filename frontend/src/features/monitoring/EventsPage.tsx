import { useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { healthView, MONITOR_REFRESH_MS } from './monitoring'

const severities = [
  { value: 'critical', label: 'Kritis' }, { value: 'warning', label: 'Peringatan' }, { value: 'ok', label: 'Sehat' }, { value: 'unknown', label: 'Tidak diketahui' }
]

/** Monitoring → Event Log: hardware event-log entries from every BMC the user may monitor. */
export function EventsPage() {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const sites = useSites()
  const [site, setSite] = useState('')
  const [severity, setSeverity] = useState('')
  const events = useInfiniteQuery({
    queryKey: ['monitoring-events', site, severity],
    queryFn: ({ pageParam }) => api.monitoringEvents({ site_id: site || undefined, severity: severity || undefined }, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
    refetchInterval: MONITOR_REFRESH_MS
  })
  const items = events.data?.pages.flatMap(p => p.items) ?? []
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  return <>
    <div className="page-header">
      <div><h1>Event Log</h1><p><span>Entri log sistem dari BMC, terbaru di atas. Entri yang sama tidak dicatat dua kali.</span></p></div>
    </div>
    <div className="stack">
      <Section title="Event perangkat keras">
        <div className="section-body">
          <div className="filters">
            {siteOptions.length > 1 && <SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={siteOptions} placeholder="Semua site" />}
            <SelectField label="Tingkat" value={severity} onChange={e => setSeverity(e.target.value)} options={severities} placeholder="Semua tingkat" />
          </div>
          <QueryState query={events} what="event" isEmpty={items.length === 0}
            emptyText={severity ? 'Tidak ada event dengan tingkat ini.' : 'Belum ada event dari BMC yang dipantau.'}>
            <div className="table-scroll"><Table aria-label="Event perangkat keras">
              <TableHeader><TableRow><TableHead>Waktu kejadian</TableHead><TableHead>Perangkat</TableHead><TableHead>Tingkat</TableHead><TableHead>Pesan</TableHead><TableHead>Diterima</TableHead></TableRow></TableHeader>
              <TableBody>{items.map(e => {
                const s = healthView(e.severity)
                return <TableRow key={e.id}>
                  <TableCell>{formatTime(e.occurred_at, tz)}</TableCell>
                  <TableCell><Link className="device-link" to={`/infrastructure/devices/${e.device_id}`}>{e.device_name}</Link></TableCell>
                  <TableCell><Status tone={s.tone}>{s.label}</Status></TableCell>
                  <TableCell className="wrap">{e.message}{e.message_id && <small className="block muted mono">{e.message_id}</small>}</TableCell>
                  <TableCell>{formatTime(e.received_at, tz)}</TableCell>
                </TableRow>
              })}</TableBody>
            </Table></div>
            {events.hasNextPage && <div className="form-actions"><Button variant="outline" disabled={events.isFetchingNextPage} onClick={() => void events.fetchNextPage()}>
              {events.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak'}</Button></div>}
          </QueryState>
        </div>
      </Section>
    </div>
  </>
}
