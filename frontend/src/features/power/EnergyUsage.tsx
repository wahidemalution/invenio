import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { api, type EnergyFilters, type EnergyReport } from '@/api/client'
import { Field } from '@/components/form/Field'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { QueryState, usePermission } from '@/features/inventory/shared'
import { useListParams } from '@/lib/listParams'
import { dayText, fillPeriods, finishedAverage, kwhText, percentText, periods, periodText, total, totalsByGroup, totalsByPeriod } from './energy'
import { EnergyChart, isPartial, type EnergyMetric } from './EnergyChart'
import { EnergyTables } from './EnergyTables'
import type { View } from './reportFilters'

export const NO_ENERGY = 'No energy records in this range yet. Records start when servers enter inventory and are updated every 5 minutes.'

export function useEnergyReport(filters: EnergyFilters, enabled: boolean) {
  return useQuery({ queryKey: ['energy', filters], queryFn: () => api.energyReport(filters), enabled, placeholderData: keepPreviousData, refetchInterval: 300_000 })
}

/** Recorded energy of one rack, with its own filters and Excel file. */
export function EnergyUsage({ rack }: { rack: { id: string } }) {
  const inventory = usePermission().can('inventory.read')
  // In the address, so a tab change or the Back button keeps them; the prefix keeps them apart from the rack page's own.
  const { get, set } = useListParams('energy_')
  const day = (key: string) => /^\d{4}-\d\d-\d\d$/.test(get(key)) ? get(key) : ''
  const group = get('group') === 'device' ? 'device' : 'rack', period = periods.find(p => p.value === get('period'))?.value ?? 'day', from = day('from'), to = day('to')
  const filters: EnergyFilters = { group, period, from: from || undefined, to: to || undefined, rack_id: rack.id }
  const badRange = from !== '' && to !== '' && to < from
  const q = useEnergyReport(filters, !badRange)
  const data = q.data
  const none = data?.rows.length === 0
  return <div className="stack">
    <div className="energy-controls">
      <Tabs value={period} onValueChange={v => { if (v !== period) set({ period: v === 'day' ? '' : v, from: '', to: '' }) }}>
        <TabsList className="tabs-touch" aria-label="Report period">{periods.map(p => <TabsTrigger key={p.value} value={p.value}>{p.label}</TabsTrigger>)}</TabsList>
      </Tabs>
      <div className="form-actions">
        {(group !== 'rack' || period !== 'day' || !!(from || to)) && <Button variant="ghost" onClick={() => set({ group: '', period: '', from: '', to: '' })}>Reset filters</Button>}
        {data && !none && !badRange && !q.isError && !q.isPlaceholderData && <Button variant="outline" asChild><a href={api.energyReportFile(filters)} download><Download />Download Excel</a></Button>}
      </div>
    </div>
    <div className="filter-bar filter-bar-plain energy-filters">
      <SelectField label="Group by" value={group} onChange={e => set({ group: e.target.value === 'rack' ? '' : e.target.value })} options={[{ value: 'rack', label: 'Whole rack' }, { value: 'device', label: 'By server' }]} />
      <Field label="From" type="date" value={from || (data?.from ?? '')} onChange={e => set({ from: e.target.value })} />
      <Field label="To" type="date" value={to || (data?.to ?? '')} onChange={e => set({ to: e.target.value })} error={badRange ? 'End date is before the start date.' : undefined} />
    </div>
    <QueryState query={q} what="energy records" isEmpty={!!none} emptyText={NO_ENERGY}>
      {data && <EnergyResults data={data} stale={q.isPlaceholderData} scope={JSON.stringify(filters)} inventory={inventory} />}
    </QueryState>
  </div>
}

/** Chart, totals and records of an energy report. */
export function EnergyResults({ data, stale, scope, inventory, view, onView }: { data: EnergyReport; stale: boolean; scope: string; inventory: boolean; view?: View; onView?: (v: View) => void }) {
  const [metric, setMetric] = useState<EnergyMetric>('energy')
  const sum = total(data.rows)
  const byPeriod = totalsByPeriod(data.rows)
  const read = byPeriod.filter(p => p.kwh !== null)
  const top = read.reduce<typeof read[number] | undefined>((a, b) => !a || (b.kwh ?? 0) > (a.kwh ?? 0) ? b : a, undefined)
  const { noun, plural: nouns } = periods.find(p => p.value === data.period) ?? { noun: '', plural: '' }
  const series = fillPeriods(data.period, data.from, data.to, byPeriod)
  return <div className={stale ? 'stack metric-stale' : 'stack'} aria-busy={stale}>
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
    <EnergyTables report={data} byGroup={totalsByGroup(data.rows)} scope={scope} inventory={inventory} view={view} onView={onView} />
  </div>
}
