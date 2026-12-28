import { useQuery } from '@tanstack/react-query'
import { Info, RotateCcw } from 'lucide-react'
import { api, type CurrentReport as CurrentData, type EnergyFilters, type EnergyReport } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { isoToZoned, useDisplayTimezone } from '@/lib/time'
import { CurrentReport, useCurrentReport } from './CurrentReport'
import { DownloadButton } from './DownloadButton'
import { groups, periods, periodText, totalsByPeriod } from './energy'
import { isPartial } from './EnergyChart'
import { EnergyResults, NO_ENERGY, useEnergyReport } from './EnergyUsage'
import { Figure, Figures, LoadingFigures } from './Figures'
import { natural, racksIn, startedPeriods, useReportFilters, type ReportFilters, type Value } from './reportFilters'
import { Segmented } from './Segmented'

const measurements = [{ value: 'current', label: 'Current (A)' }, { value: 'energy', label: 'Energy (kWh)' }] as const
const values = [{ value: 'highest', label: 'Highest' }, { value: 'average', label: 'Average' }] as const

/** Power & Energy → Reports: permanent records in ampere and in kWh (ADR-0022, ADR-0023). */
export function ReportsPanel() {
  const f = useReportFilters()
  const { report, site, set } = f
  const perm = usePermission()
  const inventory = perm.can('inventory.read')
  const allowed = (useSites().data ?? []).filter(s => perm.can('monitoring.read', s.id))
  const code = new Map(allowed.map(s => [s.id, s.code]))
  const racks = useQuery({ queryKey: ['racks', 'energy', site], queryFn: () => fetchAll(c => api.racks({ site_id: site || undefined, include_archived: true }, c)), enabled: inventory })
  const scope = { period: f.period, from: f.from || undefined, to: f.to || undefined, site_id: site || undefined, rack_id: f.rack || undefined }
  const energyFilters: EnergyFilters = { group: f.group, ...scope }
  const current = useCurrentReport({ group: 'rack', ...scope }, report === 'current' && !f.badRange)
  const energy = useEnergyReport(energyFilters, report === 'energy' && !f.badRange)
  const q = report === 'current' ? current : energy
  const ready = !!q.data && q.data.rows.length > 0 && !f.badRange && !q.isError && !q.isPlaceholderData
  const file = !ready ? undefined : report === 'current' ? api.currentReportFile({ group: 'rack', ...scope, value: f.value }) : api.energyReportFile(energyFilters)
  const rackOptions = (racks.data ?? []).filter(r => code.has(r.site_id))
    .map(r => ({ value: r.id, label: [!site && code.get(r.site_id), r.name, r.room_code].filter(Boolean).join(' · ') })).sort((a, b) => natural(a.label, b.label))
  const stale = q.isPlaceholderData
  // Archived racks count when they have records in the range; old figures get no total of the new filters.
  const racksInScope = !racks.data || stale ? undefined
    : new Set([...(f.rack ? [f.rack] : racks.data.filter(r => code.has(r.site_id) && r.status === 'active').map(r => r.id)), ...(q.data?.rows ?? []).flatMap(r => q.data?.group === 'rack' && r.id ? [r.id] : [])]).size
  const sitesInScope = stale ? undefined : site || f.rack ? 1 : allowed.length
  const key = JSON.stringify(scope)
  return <div className="stack power-page">
    <Card className="section report-panel">
      <div className="report-choices">
        <Segmented label="Measurement" value={report} options={measurements} onChange={v => set({ report: v === 'energy' ? v : '' })} />
        <Segmented label="Period" value={f.period} options={periods} onChange={v => set({ period: v === 'day' ? '' : v, from: '', to: '' })} />
        {report === 'current' ? <Segmented label="Value" value={f.value} options={values} onChange={v => set({ value: v === 'highest' ? '' : v })} />
          : <SelectField label="Group by" value={f.group} onChange={e => set({ group: e.target.value === 'rack' ? '' : e.target.value, ...(e.target.value === 'site' ? { rack: '' } : {}) })} options={groups} />}
        <DownloadButton href={file} />
      </div>
      <div className="power-filters">
        {allowed.length > 1 && <SelectField label="Site" value={site} onChange={e => set({ site: e.target.value, rack: '', device: '' })} options={allowed.map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} placeholder="All sites" />}
        {inventory && <SelectField label="Rack" value={f.rack} onChange={e => set({ rack: e.target.value, device: '', ...(e.target.value && f.group === 'site' ? { group: '' } : {}) })} placeholder="All racks" options={rackOptions} />}
        <Field label="From" type="date" value={f.from || (q.data?.from ?? '')} onChange={e => set({ from: e.target.value })} />
        <Field label="To" type="date" value={f.to || (q.data?.to ?? '')} onChange={e => set({ to: e.target.value })} error={f.badRange ? 'End date is before the start date.' : undefined} />
        <Button variant="outline" aria-label="Reset filters" disabled={!f.changed} onClick={f.reset}><RotateCcw />Reset</Button>
      </div>
    </Card>
    {f.badRange ? <p className="empty report-empty">Choose an end date on or after the start date to see the report.</p>
      : q.isPending ? <LoadingFigures what="the report" height={320} />
      : <QueryState query={q} what="records" isEmpty={q.data?.rows.length === 0}
          emptyText={report === 'energy' ? NO_ENERGY : 'No current records in this range. Only servers whose BMC reports ampere are recorded; the record is updated every 5 minutes.'}>
          {report === 'current' && current.data && <><Overview data={current.data} f={f} stale={stale} sites={sitesInScope} racks={racksInScope} />
            <CurrentReport data={current.data} stale={current.isPlaceholderData} f={f} scope={key} inventory={inventory} /></>}
          {report === 'energy' && energy.data && <><Overview data={energy.data} f={f} stale={stale} sites={sitesInScope} racks={racksInScope} />
            <EnergyResults data={energy.data} stale={energy.isPlaceholderData} scope={JSON.stringify(energyFilters)} inventory={inventory} view={f.view} onView={v => set({ view: v === 'rows' ? v : '' })} /></>}
        </QueryState>}
  </div>
}

const isCurrent = (d: CurrentData | EnergyReport, f: ReportFilters): d is CurrentData => f.report === 'current' && 'rows' in d

/** What the report covers: sites, racks and periods with readings, and what stands out. */
function Overview({ data, f, stale, sites, racks }: { data: CurrentData | EnergyReport; f: ReportFilters; stale: boolean; sites?: number; racks?: number }) {
  const today = isoToZoned(new Date(), useDisplayTimezone()).slice(0, 10)
  const current = isCurrent(data, f) ? data.rows : null
  const read = current ?? (data as EnergyReport).rows.filter(r => r.kwh !== null)
  const { noun, plural } = periods.find(p => p.value === data.period) ?? { noun: '', plural: '' }
  const starts = new Set(read.map(r => r.period_start)).size
  const expected = Math.max(starts, startedPeriods(data.period, data.from, data.to, today))
  const running = read.find(r => r.in_progress)
  const count = (n: number, of: number | undefined, one: string, many: string) => ({ value: String(n), unit: of === undefined ? n === 1 ? one : many : `/ ${of} ${of === 1 ? one : many}` })
  const readIds = new Set(read.map(r => r.id ?? r.site_id)).size
  const what = data.group === 'device' ? ['server', 'servers', 'Servers'] as const : ['rack', 'racks', 'Racks'] as const
  const byPeriod = current ? [] : totalsByPeriod((data as EnergyReport).rows)
  return <div className={stale ? 'stack metric-stale' : 'stack'} aria-busy={stale}>
    <Figures label="Report coverage">
      <Figure label="Sites with readings" {...count(new Set(read.map(r => r.site_id)).size, sites, 'site', 'sites')} />
      {data.group === 'site' ? <Figure label="Racks in scope" value={racks === undefined ? '—' : String(racks)} />
        : <Figure label={`${what[2]} with readings`} {...count(data.group === 'device' ? readIds : new Set(read.filter(r => r.id !== null).map(r => r.id)).size, data.group === 'device' ? undefined : racks, what[0], what[1])} />}
      <Figure label={`${plural.charAt(0).toUpperCase()}${plural.slice(1)} with readings`} {...count(starts, expected, noun, plural)} />
      {current ? <OverLimit rows={current} value={f.value} />
        : <Figure label={`${plural.charAt(0).toUpperCase()}${plural.slice(1)} read in part`} {...count(byPeriod.filter(p => p.kwh !== null && isPartial(p)).length, starts, noun, plural)}><dd className="stat-foot">Servers read for less than 95% of the time</dd></Figure>}
    </Figures>
    {(running || starts < expected) && <p className="report-notice" role="note"><Info aria-hidden="true" /><span>
      {running && <><strong>{periodText(data.period, running)} is in progress.</strong>{' '}</>}
      {starts < expected && <>Only {starts} of {expected} {plural} {starts === 1 ? 'has' : 'have'} readings. The others are left out, not counted as zero.</>}
    </span></p>}
  </div>
}

function OverLimit({ rows, value }: { rows: CurrentData['rows']; value: Value }) {
  const over = racksIn('over', rows, value), near = racksIn('near', rows, value)
  const known = rows.some(r => r.limit_a !== null)
  const unset = new Set(rows.filter(r => r.limit_a === null).map(r => r.id)).size
  return <Figure label="Racks at or over limit" value={known ? String(over) : '—'} tone={over > 0 ? 'critical' : undefined}>
    <dd className="stat-foot">{[near > 0 && `${near} near limit`, known && over + near === 0 && 'No measured overload', unset > 0 && `${unset} without a limit`].filter(Boolean).join(' · ') || 'By the value shown'}</dd>
  </Figure>
}
