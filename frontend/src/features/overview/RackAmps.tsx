import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { api } from '@/api/client'
import { QueryState, useSites } from '@/features/inventory/shared'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { ampsText, readText, sortRacksByAmps } from '@/features/power/power'
import { LimitNote } from '@/features/power/LimitNote'

/** Main overview panel: measured input current per rack (ADR-0014). */
export function RackAmps({ siteId }: { siteId?: string }) {
  const sites = useSites()
  const power = useQuery({ queryKey: ['power', 'overview', siteId ?? ''], queryFn: () => api.monitoringPower({ site_id: siteId }), refetchInterval: MONITOR_REFRESH_MS })
  const siteCode = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const racks = sortRacksByAmps(power.data?.racks ?? [])
  return <Section title="Ampere per rack" detail="Arus input terukur dari BMC. Server tanpa data arus tidak dihitung." to="/infrastructure/racks" action="Semua rack">
    <QueryState query={power} what="arus rack" isEmpty={racks.length === 0} emptyText="Belum ada server di rack.">
      <div className="table-scroll"><Table aria-label="Ampere per rack">
        <TableHeader><TableRow><TableHead>Rack</TableHead><TableHead>Arus</TableHead><TableHead>Server terbaca</TableHead><TableHead>Issue</TableHead></TableRow></TableHeader>
        <TableBody>{racks.map(r => <TableRow key={r.id}>
          <TableCell><Link className="device-link" to={`/infrastructure/racks/${r.id}`}><strong className="mono">{r.name}</strong></Link>
            {siteCode.has(r.site_id) && <small className="block muted">{siteCode.get(r.site_id)}</small>}</TableCell>
          <TableCell><span className="mono">{ampsText(r.amps)}</span><LimitNote amps={r.amps} limit={r.rated_current_a} /></TableCell>
          <TableCell>{readText(r)}</TableCell>
          <TableCell>{r.open_alerts > 0 ? <Status tone="critical">{r.open_alerts} issue</Status> : <Status tone="healthy">Tidak ada</Status>}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
    </QueryState>
  </Section>
}
