import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { api, type EnergyFilters } from '@/api/client'
import { Field } from '@/components/form/Field'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { useListParams } from '@/lib/listParams'
import { dayText, fillPeriods, finishedAverage, groups, kwhText, percentText, periods, periodText, total, totalsByGroup, totalsByPeriod } from './energy'
import { EnergyChart, isPartial, type EnergyMetric } from './EnergyChart'
import { EnergyTables } from './EnergyTables'

/** Recorded energy with chart, totals, detail per period and the Excel file. With rack set it covers that rack only. */
export function EnergyUsage({ rack }: { rack?: { id: string; site_id: string } }) {
  const perm = usePermission()
  const inventory = perm.can('inventory.read')
  const sites = useSites()
  // In the address, so a tab change or the Back button keeps them; the rack page has parameters of its own.
  const { get, set } = useListParams(rack ? 'energy_' : '')
  const day = (key: string) => /^\d{4}-\d\d-\d\d$/.test(get(key)) ? get(key) : ''
  const group = groups.find(g => g.value === get('group'))?.value ?? 'rack', period = periods.find(p => p.value === get('period'))?.value ?? 'day'
  const site = rack ? '' : get('site'), rackId = rack || group === 'site' ? '' : get('rack'), from = day('from'), to = day('to')
  const [metric, setMetric] = useState<EnergyMetric>('energy')
  const racks = useQuery({ queryKey: ['racks', 'energy', site], queryFn: () => fetchAll(c => api.racks({ site_id: site || undefined, include_archived: true }, c)), enabled: inventory && !rack })
  const filters: EnergyFilters = { group, period, from: from || undefined, to: to || undefined, site_id: site || undefined, rack_id: rack?.id ?? (rackId || undefined) }
  const badRange = from !== '' && to !== '' && to < from
  const q = useQuery({ queryKey: ['energy', filters], queryFn: () => api.energyReport(filters), enabled: !badRange, placeholderData: keepPreviousData, refetchInterval: 300_000 })
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const data = q.data
  const rows = data?.rows ?? []
  const sum = total(rows)
  const byPeriod = totalsByPeriod(rows)
  const byGroup = totalsByGroup(rows)
  const read = byPeriod.filter(p => p.kwh !== null)
  const top = read.reduce<typeof read[number] | undefined>((a, b) => !a || (b.kwh ?? 0) > (a.kwh ?? 0) ? b : a, undefined)
  const noun = periods.find(p => p.value === data?.period)?.noun ?? ''
  const nouns = periods.find(p => p.value === data?.period)?.plural ?? ''
  const series = data ? fillPeriods(data.period, data.from, data.to, byPeriod) : []
  const filtered = group !== 'rack' || period !== 'day' || !!(site || rackId || from || to)
  const reset = () => set({ group: '', period: '', site: '', rack: '', from: '', to: '' })
  const file = data && rows.length > 0 && !badRange && !q.isError && !q.isPlaceholderData && <Button variant="outline" asChild><a href={api.energyReportFile(filters)} download><Download />Download Excel</a></Button>

  return <div className="stack">
    <div className="energy-controls">
      <Tabs value={period} onValueChange={v => { if (v !== period) set({ period: v === 'day' ? '' : v, from: '', to: '' }) }}>
        <TabsList className="tabs-touch" aria-label="Report period">{periods.map(p => <TabsTrigger key={p.value} value={p.value}>{p.label}</TabsTrigger>)}</TabsList>
      </Tabs>
      <div className="form-actions">{filtered && <Button variant="ghost" onClick={reset}>Reset filters</Button>}{file}</div>
    </div>
    <div className="filter-bar filter-bar-plain energy-filters">
      <SelectField label="Group by" value={group} onChange={e => set({ group: e.target.value === 'rack' ? '' : e.target.value, ...(e.target.value === 'site' ? { rack: '' } : {}) })}
        options={rack ? [{ value: 'rack', label: 'Whole rack' }, { value: 'device', label: 'By server' }] : groups} />
      {!rack && siteOptions.length > 1 && <SelectField label="Site" value={site} onChange={e => set({ site: e.target.value, rack: '', device: '' })} options={siteOptions} placeholder="All sites" />}
      {!rack && inventory && <SelectField label="Rack" value={rackId} onChange={e => set({ rack: e.target.value, ...(e.target.value && group === 'site' ? { group: '' } : {}) })} placeholder="All racks"
        options={(racks.data ?? []).map(r => ({ value: r.id, label: `${r.code} · ${r.room_code} · ${r.name}` }))} />}
      <Field label="From" type="date" value={from || (data?.from ?? '')} onChange={e => set({ from: e.target.value })} />
      <Field label="To" type="date" value={to || (data?.to ?? '')} onChange={e => set({ to: e.target.value })} error={badRange ? 'End date is before the start date.' : undefined} />
    </div>
    <QueryState query={q} what="energy records" isEmpty={rows.length === 0}
      emptyText="No energy records in this range yet. Records start when servers enter inventory and are updated every 5 minutes.">
      {data && <div className={q.isPlaceholderData ? 'stack metric-stale' : 'stack'} aria-busy={q.isPlaceholderData}>
        <Section className="energy-usage" title="Energy usage" detail={`${dayText(data.from)} to ${dayText(data.to)}`} aside={<div className="energy-metrics" role="group" aria-label="Chart shows">
          {([['energy', 'Reported energy', kwhText(sum.kwh)], ['coverage', 'Time coverage', percentText(sum.coverage)]] as const).map(([key, label, value]) =>
            <button key={key} type="button" className="energy-metric" aria-pressed={metric === key} onClick={() => setMetric(key)}><span>{label}</span>{' '}<strong>{value}</strong></button>)}
        </div>}>
          <div className="section-body">
            <dl className="metric-summary energy-summary">
              <div><dt>Average per {noun}</dt><dd>{kwhText(finishedAverage(byPeriod))}<small className="block muted">Completed {nouns} only</small></dd></div>
              <div><dt>Highest reported</dt><dd>{kwhText(top?.kwh ?? null)}{top && <small className="block muted">{periodText(data.period, top)}</small>}</dd></div>
            </dl>
            {read.length > 0 ? <EnergyChart data={series} period={data.period} metric={metric} /> : <p className="empty">No energy readings in this range.</p>}
            {read.length > 0 && <p className="field-hint energy-legend">
              {series.some(isPartial) && <span><i className="energy-key" aria-hidden="true" />Partial coverage: servers reported for less than 95% of the time, so actual usage is higher.</span>}
              {series.some(p => p.kwh === null) && <span>A gap in the line means no readings.</span>}</p>}
            <p className="field-hint">Estimated from server BMC readings, not utility meter readings. Switches, storage, PDUs, and cooling are excluded.</p>
          </div>
        </Section>
        <EnergyTables report={data} byGroup={byGroup} scope={JSON.stringify(filters)} inventory={inventory} />
      </div>}
    </QueryState>
  </div>
}
