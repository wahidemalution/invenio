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
    <TableHeader><TableRow><TableHead>{head}</TableHead><TableHead>Daya terbaca</TableHead><TableHead>Arus input</TableHead><TableHead>Cakupan</TableHead></TableRow></TableHeader>
    <TableBody>{rows.map(g => <TableRow key={g.id}>
      <TableCell>{link && g.id ? <Link className="device-link" to={link(g.id)}>{g.name}</Link> : <strong>{g.name}</strong>}</TableCell>
      <TableCell className="mono">{wattsText(g.watts)}</TableCell>
      <TableCell className="mono">{ampsText(g.amps)}</TableCell>
      <TableCell className="wrap">{coverageText(g)}{g.amps_fresh > 0 && <small className="block muted">{ampsCoverage(g)}</small>}</TableCell>
    </TableRow>)}</TableBody>
  </Table></div>
}

/** Monitoring → Daya & Termal. Totals only add fresh readings; the rest shows up as missing coverage. */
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
      <div><h1>Daya & Termal</h1><p><span>Jumlah pembacaan BMC yang masih terbaru. Server tanpa pembacaan mengurangi cakupan, bukan dihitung 0 W.</span></p></div>
    </div>
    <div className="stack">
      <div className="filter-bar filter-bar-plain">
        {siteOptions.length > 1 && <SelectField label="Site" value={site} onChange={e => { setSite(e.target.value); setDevice('') }} options={siteOptions} placeholder="Semua site" />}
        <SelectField label="Perangkat" value={device} onChange={e => setDevice(e.target.value)} placeholder="Pilih perangkat untuk melihat riwayat"
          options={(devices.data ?? []).map(d => ({ value: d.device_id, label: d.device_name }))} />
      </div>
      {device && <MetricHistory key={device} deviceId={device} title={`Riwayat ${devices.data?.find(d => d.device_id === device)?.device_name ?? 'perangkat'}`} />}
      <QueryState query={power} what="daya" isEmpty={p?.total.total === 0} emptyText="Belum ada server aktif.">
        {p && <>
          <PowerHistory siteId={site || undefined} current={p.total} />
          <div className="hardware-grid">
            <Section title="Per site"><PowerTable label="Daya per site" head="Site" rows={p.sites} /></Section>
            <Section title="Per rack" detail="Server yang belum ditempatkan di rack tidak masuk daftar ini.">
              {p.racks.length === 0 ? <p className="empty">Belum ada server di rack.</p>
                : <PowerTable label="Daya per rack" head="Rack" rows={p.racks} link={id => `/infrastructure/racks/${id}`} />}
            </Section>
          </div>
        </>}
      </QueryState>
    </div>
  </>
}
