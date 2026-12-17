import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { api, type PowerGroup } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { MetricHistory } from './MetricHistory'
import { PowerHistory } from './PowerHistory'
import { ampsCoverage, ampsText, coverageText, wattsText } from './power'

export function PowerTable({ label, head, rows, link }: { label: string; head: string; rows: PowerGroup[]; link?: (id: string) => string }) {
  return <div className="table-scroll"><Table aria-label={label}>
    <TableHeader><TableRow><TableHead>{head}</TableHead><TableHead>Reported power</TableHead><TableHead>Input current</TableHead><TableHead>Coverage</TableHead></TableRow></TableHeader>
    <TableBody>{rows.map(g => <TableRow key={g.id}>
      <TableCell>{link && g.id ? <Link className="device-link" to={link(g.id)}>{g.name}</Link> : <strong>{g.name}</strong>}</TableCell>
      <TableCell className="mono">{wattsText(g.watts)}</TableCell>
      <TableCell className="mono">{ampsText(g.amps)}</TableCell>
      <TableCell className="wrap">{coverageText(g)}{g.amps_fresh > 0 && <small className="block muted">{ampsCoverage(g)}</small>}</TableCell>
    </TableRow>)}</TableBody>
  </Table></div>
}

/** Monitoring → Power & Thermal. Totals only add fresh readings; the rest shows up as missing coverage. */
export function PowerPage() {
  const perm = usePermission()
  const sites = useSites()
  const [site, setSite] = useState('')
  const [device, setDevice] = useState('')
  const power = useQuery({ queryKey: ['power', site], queryFn: () => api.monitoringPower({ site_id: site || undefined }), refetchInterval: MONITOR_REFRESH_MS })
  const devices = useQuery({ queryKey: ['monitoring-health', 'options', site], queryFn: () => fetchAll(c => api.monitoringHealth({ site_id: site || undefined }, c)) })
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const p = power.data
  return <>
    <div className="page-header">
      <div><h1>Power &amp; Thermal</h1><p><span>Total fresh BMC readings. Servers without readings reduce coverage; they are not counted as 0 W.</span></p></div>
    </div>
    <div className="stack">
      <div className="filter-bar filter-bar-plain">
        {siteOptions.length > 1 && <SelectField label="Site" value={site} onChange={e => { setSite(e.target.value); setDevice('') }} options={siteOptions} placeholder="All sites" />}
        <SelectField label="Device" value={device} onChange={e => setDevice(e.target.value)} placeholder="Select a device to view its history"
          options={(devices.data ?? []).map(d => ({ value: d.device_id, label: d.device_name }))} />
      </div>
      {device && <MetricHistory key={device} deviceId={device} title={`${devices.data?.find(d => d.device_id === device)?.device_name ?? 'Device'} history`} />}
      <QueryState query={power} what="power" isEmpty={p?.total.total === 0} emptyText="No active servers yet.">
        {p && <>
          <PowerHistory siteId={site || undefined} current={p.total} />
          <div className="hardware-grid">
            <Section title="By site"><PowerTable label="Power by site" head="Site" rows={p.sites} /></Section>
            <Section title="By rack" detail="Servers not installed in racks are excluded from this list.">
              {p.racks.length === 0 ? <p className="empty">No servers in racks yet.</p>
                : <PowerTable label="Power by rack" head="Rack" rows={p.racks} link={id => `/infrastructure/racks/${id}`} />}
            </Section>
          </div>
        </>}
      </QueryState>
    </div>
  </>
}
