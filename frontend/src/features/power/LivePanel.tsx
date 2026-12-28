import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import { api } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Button } from '@/components/ui/button'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { useListParams } from '@/lib/listParams'
import { LoadingFigures } from './Figures'
import { LiveSummary } from './LiveSummary'
import { LoadChart } from './LoadChart'
import { MetricHistory } from './MetricHistory'
import { ranges } from './power'
import { RackCurrent, type useRackTable } from './RackCurrent'
import { Segmented } from './Segmented'
import { useLivePower, useRackServers } from './useLivePower'

const rangeOptions = ranges.map(r => ({ value: r.value, label: r.short, name: r.label }))

/** Power & Energy → Live: filters, the latest load, its history and the racks (ADR-0023). */
export function LivePanel({ racks: [table, change] }: { racks: ReturnType<typeof useRackTable> }) {
  const perm = usePermission()
  const sites = useSites()
  const { get, set } = useListParams()
  const list = useRef<HTMLDivElement>(null)
  const site = get('site'), rackId = get('rack'), device = get('device'), range = ranges.find(r => r.value === get('range'))?.value ?? '24h'
  const load = get('load') === 'power' ? 'power' : 'current'
  const power = useLivePower(site)
  const devices = useQuery({ queryKey: ['monitoring-health', 'options', site], queryFn: () => fetchAll(c => api.monitoringHealth({ site_id: site || undefined }, c)) })
  const code = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const p = power.data
  const label = (r: { name: string; site_id: string }) => code.has(r.site_id) && !site ? `${code.get(r.site_id)} · ${r.name}` : r.name
  const rackOptions = (p?.racks ?? []).map(r => ({ value: r.id ?? '', label: label(r) })).sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }))
  const rack = p?.racks.find(r => r.id === rackId)
  const inRack = useRackServers(rack).data?.devices
  const deviceOptions = (devices.data ?? []).filter(d => !rack || inRack?.some(s => s.device_id === d.device_id)).map(d => ({ value: d.device_id, label: d.device_name }))
  const chosenSite = siteOptions.find(s => s.value === site)
  /** Another scope is another list of racks; order and page size stay. */
  const scope = (v: Record<string, string>) => { set(v); change({ text: '', status: '', open: {} }) }
  const inspect = () => {
    change({ text: '', status: 'over' })
    list.current?.scrollIntoView?.({ block: 'start' })
    list.current?.focus({ preventScroll: true })
  }
  const changed = !!(site || rackId || device || range !== '24h' || load !== 'current' || table.text || table.status)
  return <div className="stack power-page">
    <div className="power-filters">
      {siteOptions.length > 1 && <SelectField label="Site" value={site} onChange={e => scope({ site: e.target.value, rack: '', device: '' })} options={siteOptions} placeholder="All sites" />}
      <SelectField label="Rack" value={rack ? rackId : ''} onChange={e => scope({ rack: e.target.value, device: '' })} options={rackOptions} placeholder="All racks" />
      <SelectField label="Device" value={device} onChange={e => set({ device: e.target.value })} placeholder="All devices" options={deviceOptions} />
      <Segmented label="History range" value={range} options={rangeOptions} onChange={v => set({ range: v === '24h' ? '' : v })} />
      <Button variant="outline" aria-label="Reset filters" disabled={!changed} onClick={() => scope({ site: '', rack: '', device: '', range: '', load: '' })}><RotateCcw />Reset</Button>
    </div>
    {device ? <MetricHistory key={device} deviceId={device} prefer="current_a" range={range} title={`${devices.data?.find(d => d.device_id === device)?.device_name ?? 'Device'} history`} />
      : power.isPending ? <LoadingFigures what="the latest load" height={280} />
      // A failed refresh keeps the last values; the page header says how old they are.
      : !p ? <QueryState query={power} what="power" isEmpty={false} emptyText="">{null}</QueryState>
      : p.total.total === 0 ? <p className="empty report-empty">No active servers yet.</p>
      : <>
        <LiveSummary group={rack ?? p.total} racks={p.racks} rack={rack} onInspect={inspect} />
        <LoadChart siteId={site || undefined} rackId={rack ? rackId : undefined} range={range} load={load} onLoad={v => set({ load: v === 'power' ? v : '' })}
          scope={rack ? label(rack) : chosenSite?.label ?? 'All sites'} />
        <RackCurrent top={list} racks={rack ? [rack] : p.racks} opened={rack ? rackId : undefined} table={table} change={change} />
      </>}
  </div>
}
