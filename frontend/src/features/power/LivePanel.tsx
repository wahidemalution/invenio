import { useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { useListParams } from '@/lib/listParams'
import { LoadChart } from './LoadChart'
import { MetricHistory } from './MetricHistory'
import { ranges } from './power'
import { RackCurrent } from './RackCurrent'

/** Power & Energy → Live: one set of filters, one chart, one rack table (ADR-0021). */
export function LivePanel() {
  const perm = usePermission()
  const sites = useSites()
  const { get, set } = useListParams()
  const site = get('site'), rackId = get('rack'), device = get('device'), range = ranges.find(r => r.value === get('range'))?.value ?? '24h'
  const power = useQuery({ queryKey: ['power', 'overview', site], queryFn: () => api.monitoringPower({ site_id: site || undefined }), refetchInterval: MONITOR_REFRESH_MS })
  const devices = useQuery({ queryKey: ['monitoring-health', 'options', site], queryFn: () => fetchAll(c => api.monitoringHealth({ site_id: site || undefined }, c)) })
  const code = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const p = power.data
  const label = (r: { name: string; site_id: string }) => code.has(r.site_id) && !site ? `${code.get(r.site_id)} · ${r.name}` : r.name
  const rackOptions = (p?.racks ?? []).map(r => ({ value: r.id ?? '', label: label(r) })).sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }))
  const rack = p?.racks.find(r => r.id === rackId)
  const chosenSite = siteOptions.find(s => s.value === site)
  return <div className="stack">
    <div className="energy-controls">
      {device ? <span /> : <Tabs value={range} onValueChange={v => set({ range: v === '24h' ? '' : v })}>
        <TabsList className="tabs-touch" aria-label="Chart range">{ranges.map(r => <TabsTrigger key={r.value} value={r.value} aria-label={r.label} title={r.label}>{r.short}</TabsTrigger>)}</TabsList>
      </Tabs>}
      <div className="form-actions">{(site || rackId || device || range !== '24h') && <Button variant="ghost" onClick={() => set({ site: '', rack: '', device: '', range: '' })}>Reset filters</Button>}</div>
    </div>
    <div className="filter-bar filter-bar-plain energy-filters">
      {siteOptions.length > 1 && <SelectField label="Site" value={site} onChange={e => set({ site: e.target.value, rack: '', device: '' })} options={siteOptions} placeholder="All sites" />}
      <SelectField label="Rack" value={rack ? rackId : ''} onChange={e => set({ rack: e.target.value, device: '' })} options={rackOptions} placeholder="All racks" />
      <SelectField label="Device" value={device} onChange={e => set({ device: e.target.value })} placeholder="All devices"
        options={(devices.data ?? []).map(d => ({ value: d.device_id, label: d.device_name }))} />
    </div>
    {device && <MetricHistory key={device} deviceId={device} prefer="current_a" title={`${devices.data?.find(d => d.device_id === device)?.device_name ?? 'Device'} history`} />}
    <QueryState query={power} what="power" isEmpty={p?.total.total === 0} emptyText="No active servers yet.">
      {p && !device && <>
        <LoadChart siteId={site || undefined} rackId={rack ? rackId : undefined} range={range} group={rack ?? p.total}
          limit={rack ? rack.rated_current_a : undefined} scope={rack ? label(rack) : chosenSite?.label ?? 'all sites'} />
        <RackCurrent key={`${site}/${rack ? rackId : ''}`} racks={rack ? [rack] : p.racks} opened={rack ? rackId : undefined} />
      </>}
    </QueryState>
  </div>
}
