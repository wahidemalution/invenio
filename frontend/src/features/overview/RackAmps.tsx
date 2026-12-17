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

/** Racks shown on the overview; the full list lives on the racks page. */
const SHOWN = 8

/** Main overview panel: measured input current per rack (ADR-0014). */
export function RackAmps({ siteId }: { siteId?: string }) {
  const sites = useSites()
  const power = useQuery({ queryKey: ['power', 'overview', siteId ?? ''], queryFn: () => api.monitoringPower({ site_id: siteId }), refetchInterval: MONITOR_REFRESH_MS })
  const siteCode = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const racks = sortRacksByAmps(power.data?.racks ?? [])
  const shown = racks.slice(0, SHOWN)
  return <Section title="Current by rack" detail="Measured BMC input current. Servers without current readings are excluded." to="/infrastructure/racks" action="All racks">
    <QueryState query={power} what="rack current" isEmpty={racks.length === 0} emptyText="No servers in racks yet.">
      <div className="table-scroll"><Table aria-label="Current by rack">
        <TableHeader><TableRow><TableHead>Rack</TableHead><TableHead>Current</TableHead><TableHead>Servers reporting</TableHead><TableHead>Issues</TableHead></TableRow></TableHeader>
        <TableBody>{shown.map(r => <TableRow key={r.id}>
          <TableCell><Link className="device-link" to={`/infrastructure/racks/${r.id}`}><strong className="mono">{r.name}</strong></Link>
            {siteCode.has(r.site_id) && <small className="block muted">{siteCode.get(r.site_id)}</small>}</TableCell>
          <TableCell><span className="mono">{ampsText(r.amps)}</span><LimitNote amps={r.amps} limit={r.rated_current_a} /></TableCell>
          <TableCell>{readText(r)}</TableCell>
          <TableCell>{r.open_alerts > 0 ? <Status tone="critical">{r.open_alerts} {r.open_alerts === 1 ? 'issue' : 'issues'}</Status> : <Status tone="healthy">None</Status>}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
      {racks.length > SHOWN && <div className="table-foot">
        <span>Top {SHOWN} of {racks.length} racks by current</span>
        <Link className="device-link" to="/infrastructure/racks">View all {racks.length} racks</Link>
      </div>}
    </QueryState>
  </Section>
}
