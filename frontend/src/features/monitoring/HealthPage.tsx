import { useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { connectivityView } from '@/features/bmc/bmc'
import { QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { freshnessView, healthView, MONITOR_REFRESH_MS, NONE, powerView } from './monitoring'

function CollectorLine() {
  const st = useQuery({ queryKey: ['collector-status'], queryFn: () => api.collectorStatus(), refetchInterval: MONITOR_REFRESH_MS })
  if (st.isPending) return null
  if (st.isError) return <p className="field-hint">Collector status could not be loaded.</p>
  const alive = st.data.heartbeats.filter(h => h.role === 'collector' && h.alive).length
  const lag = Math.round(st.data.lag_seconds)
  return <p className="field-hint" role="status">
    {alive === 0 ? <Status tone="critical">Collector offline</Status> : <Status tone="healthy">{alive} active {alive === 1 ? 'collector' : 'collectors'}</Status>}
    {' '}{st.data.overdue === 0 ? 'No overdue polls.' : `${st.data.overdue} overdue ${st.data.overdue === 1 ? 'poll' : 'polls'}, maximum delay ${lag} ${lag === 1 ? 'second' : 'seconds'}.`}
  </p>
}

/** Monitoring → Health: one row per monitored device. Stale data is labelled, never shown as current. */
export function HealthPage() {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const sites = useSites()
  const [site, setSite] = useState('')
  const rows = useInfiniteQuery({
    queryKey: ['monitoring-health', site],
    queryFn: ({ pageParam }) => api.monitoringHealth({ site_id: site || undefined }, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
    refetchInterval: MONITOR_REFRESH_MS
  })
  const items = rows.data?.pages.flatMap(p => p.items) ?? []
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  return <>
    <div className="page-header">
      <div><h1>Health</h1><p><span>Host power, host health, and BMC connectivity for each monitored device, with observation times.</span></p></div>
    </div>
    <div className="stack">
      <Section title="Monitored devices" detail="Refreshes every 15 seconds while the page is open.">
        <div className="section-body">
          <CollectorLine />
          {siteOptions.length > 1 && <div className="filters"><SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={siteOptions} placeholder="All sites" /></div>}
          <QueryState query={rows} what="device health" isEmpty={items.length === 0}
            emptyText="No monitored devices yet. Enable monitoring from the BMC tab on a device page.">
            <div className="table-scroll"><Table aria-label="Device health">
              <TableHeader><TableRow><TableHead>Device</TableHead><TableHead>Site</TableHead><TableHead>Host power</TableHead><TableHead>Host health</TableHead><TableHead>Worst component health</TableHead><TableHead>BMC connection</TableHead><TableHead>Freshness</TableHead><TableHead>Observed</TableHead></TableRow></TableHeader>
              <TableBody>{items.map(r => {
                const pw = powerView(r.power), hl = healthView(r.health), wc = healthView(r.worst_component_health)
                const conn = connectivityView(r.connectivity), fr = freshnessView(r.freshness)
                return <TableRow key={r.endpoint_id}>
                  <TableCell><Link className="device-link" to={`/infrastructure/devices/${r.device_id}`}>{r.device_name}</Link></TableCell>
                  <TableCell>{r.site_code}</TableCell>
                  <TableCell>{r.power ? <Status tone={pw.tone}>{pw.label}</Status> : NONE}</TableCell>
                  <TableCell>{r.health ? <Status tone={hl.tone}>{hl.label}</Status> : NONE}</TableCell>
                  <TableCell>{r.worst_component_health ? <Status tone={wc.tone}>{wc.label}</Status> : NONE}</TableCell>
                  <TableCell>{r.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</TableCell>
                  <TableCell><Status tone={fr.tone}>{fr.label}</Status></TableCell>
                  <TableCell>{formatTime(r.observed_at, tz)}</TableCell>
                </TableRow>
              })}</TableBody>
            </Table></div>
            {rows.hasNextPage && <div className="form-actions"><Button variant="outline" disabled={rows.isFetchingNextPage} onClick={() => void rows.fetchNextPage()}>
              {rows.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button></div>}
          </QueryState>
        </div>
      </Section>
    </div>
  </>
}
