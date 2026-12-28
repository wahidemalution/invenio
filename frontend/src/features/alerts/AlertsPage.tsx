import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { Button } from '@/components/ui/button'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { AlertDialog } from './AlertDialog'
import { AlertTable } from './AlertTable'
import { EvaluatorNotice } from './EvaluatorNotice'

const statuses = [{ value: 'active', label: 'Active' }, { value: 'resolved', label: 'Resolved' }, { value: 'all', label: 'All' }]
const severities = [{ value: 'critical', label: 'Critical' }, { value: 'warning', label: 'Warning' }]

/** Monitoring → Alerts. `?alert=<id>` opens one alert, so it can be linked. */
export function AlertsPage() {
  const perm = usePermission()
  const sites = useSites()
  const [params, setParams] = useSearchParams()
  const [status, setStatus] = useState('active')
  const [severity, setSeverity] = useState('')
  const [site, setSite] = useState('')
  const open = params.get('alert')
  const alerts = useInfiniteQuery({
    queryKey: ['alerts', status, severity, site],
    queryFn: ({ pageParam }) => api.alerts({ status, severity: severity || undefined, site_id: site || undefined }, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
    refetchInterval: MONITOR_REFRESH_MS
  })
  const items = alerts.data?.pages.flatMap(p => p.items) ?? []
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const filtered = !!severity || !!site || status !== 'active'
  return <>
    <div className="page-header">
      <div><h1>Alerts</h1><p><span>Alerts open and resolve automatically from monitoring data every 30 seconds. Missing data never resolves an alert.</span></p></div>
    </div>
    <EvaluatorNotice />
    <Section title="Alert queue">
      <div>
        <div className="filter-bar">
          <SelectField label="Status" value={status} onChange={e => setStatus(e.target.value)} options={statuses} />
          <SelectField label="Severity" value={severity} onChange={e => setSeverity(e.target.value)} options={severities} placeholder="All severities" />
          {siteOptions.length > 1 && <SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={siteOptions} placeholder="All sites" />}
        </div>
        <QueryState query={alerts} what="alerts" isEmpty={items.length === 0}
          emptyText={filtered ? 'No alerts match these filters.' : 'No active alerts.'}>
          <AlertTable items={items} onOpen={id => setParams({ alert: id })} />
          {alerts.hasNextPage && <div className="form-actions"><Button variant="outline" disabled={alerts.isFetchingNextPage} onClick={() => void alerts.fetchNextPage()}>
            {alerts.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button></div>}
        </QueryState>
      </div>
    </Section>
    {open && <AlertDialog key={open} id={open} onClose={() => setParams({}, { replace: true })} />}
  </>
}
