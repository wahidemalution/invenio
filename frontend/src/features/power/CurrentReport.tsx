import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { api, type CurrentFilters, type CurrentReport as Report, type CurrentRow } from '@/api/client'
import { Field } from '@/components/form/Field'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { useListParams } from '@/lib/listParams'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { dayText, periods, periodText } from './energy'
import { ampsText, limitTone } from './power'
import { ReportMatrix, type MatrixColumn, type MatrixRow } from './ReportMatrix'

type Value = 'highest' | 'average'
const PARTS = ['A', 'B', 'A+B']
const amps = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

/** Recorded ampere as a sheet: dates down, racks across with A, B and A+B, coloured by the limit (ADR-0022). */
export function CurrentReport() {
  const perm = usePermission()
  const inventory = perm.can('inventory.read')
  const sites = useSites()
  const { get, set } = useListParams()
  const day = (key: string) => /^\d{4}-\d\d-\d\d$/.test(get(key)) ? get(key) : ''
  const period = periods.find(p => p.value === get('period'))?.value ?? 'day'
  const value: Value = get('value') === 'average' ? 'average' : 'highest'
  const site = get('site'), rack = get('rack'), from = day('from'), to = day('to')
  const filters: CurrentFilters = { group: 'rack', period, from: from || undefined, to: to || undefined, site_id: site || undefined, rack_id: rack || undefined }
  const badRange = from !== '' && to !== '' && to < from
  const options = { enabled: !badRange, placeholderData: keepPreviousData, refetchInterval: 300_000 }
  const racks = useQuery({ queryKey: ['racks', 'energy', site], queryFn: () => fetchAll(c => api.racks({ site_id: site || undefined, include_archived: true }, c)), enabled: inventory })
  const q = useQuery({ queryKey: ['current-report', filters], queryFn: () => api.currentReport(filters), ...options })
  const servers = useQuery({ queryKey: ['current-report', 'servers', filters], queryFn: () => api.currentReport({ ...filters, group: 'device' }), ...options, enabled: !badRange && rack !== '' })
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const data = q.data
  const rows = data?.rows ?? []
  const bySite = [...new Set(rows.map(r => r.site_code))].sort(natural).map(code => [code, rows.filter(r => r.site_code === code)] as const)
  const filtered = period !== 'day' || value !== 'highest' || !!(site || rack || from || to)
  const reset = () => set({ period: '', value: '', site: '', rack: '', from: '', to: '' })
  const noun = periods.find(p => p.value === data?.period)?.noun ?? ''
  const what = value === 'highest' ? `Highest 5 minutes of each ${noun}, in ampere` : `Average of each ${noun}, in ampere`
  const scope = JSON.stringify(filters)
  const file = rows.length > 0 && !badRange && !q.isError && !q.isPlaceholderData
  const one = rack && rows[0]
  return <div className="stack">
    <div className="energy-controls">
      <div className="report-tabs">
        <Tabs value={period} onValueChange={v => { if (v !== period) set({ period: v === 'day' ? '' : v, from: '', to: '' }) }}>
          <TabsList className="tabs-touch" aria-label="Report period">{periods.map(p => <TabsTrigger key={p.value} value={p.value}>{p.label}</TabsTrigger>)}</TabsList>
        </Tabs>
        <Tabs value={value} onValueChange={v => set({ value: v === 'highest' ? '' : v })}>
          <TabsList className="tabs-touch" aria-label="Value shown"><TabsTrigger value="highest">Highest</TabsTrigger><TabsTrigger value="average">Average</TabsTrigger></TabsList>
        </Tabs>
      </div>
      <div className="form-actions">
        {filtered && <Button variant="ghost" onClick={reset}>Reset filters</Button>}
        {file && <Button variant="outline" asChild><a href={api.currentReportFile({ ...filters, value })} download><Download />Download Excel</a></Button>}
      </div>
    </div>
    <div className="filter-bar filter-bar-plain energy-filters">
      {siteOptions.length > 1 && <SelectField label="Site" value={site} onChange={e => set({ site: e.target.value, rack: '', device: '' })} options={siteOptions} placeholder="All sites" />}
      {inventory && <SelectField label="Rack" value={rack} onChange={e => set({ rack: e.target.value, device: '' })} placeholder="All racks"
        options={(racks.data ?? []).map(r => ({ value: r.id, label: `${r.name} · ${r.room_code}` })).sort((a, b) => natural(a.label, b.label))} />}
      <Field label="From" type="date" value={from || (data?.from ?? '')} onChange={e => set({ from: e.target.value })} />
      <Field label="To" type="date" value={to || (data?.to ?? '')} onChange={e => set({ to: e.target.value })} error={badRange ? 'End date is before the start date.' : undefined} />
    </div>
    <QueryState query={q} what="current records" isEmpty={rows.length === 0}
      emptyText="No current records in this range. Only servers whose BMC reports ampere are recorded; the record is updated every 5 minutes.">
      {data && <div className={q.isPlaceholderData ? 'stack metric-stale' : 'stack'} aria-busy={q.isPlaceholderData}>
        {bySite.map(([code, list]) => <CurrentMatrix key={code} report={data} rows={list} value={value} scope={scope} inventory={inventory}
          title={one ? one.name : code} label={`Current report, ${code}`} detail={`${what}. ${dayText(data.from)} to ${dayText(data.to)}.`} />)}
        {one && <>
          <Moments report={data} rows={rows} />
          <QueryState query={servers} what="server records" isEmpty={servers.data?.rows.length === 0} emptyText="No server records in this range.">
            {servers.data && <CurrentMatrix report={servers.data} rows={servers.data.rows} value={value} scope={scope} inventory={inventory}
              title={`Servers in ${one.name}`} label={`Current report, servers in ${one.name}`} detail={`${what}. Servers peak at different times, so their highest values do not add up to the rack.`} />}
          </QueryState>
        </>}
        <p className="field-hint report-legend">
          <span><i className="matrix-key warning" aria-hidden="true" />From 80% of the limit</span><span><i className="matrix-key critical" aria-hidden="true" />At or over the limit</span>
          <span>PSU 1 counts as A, PSU 2 as B. Measured by server BMCs: switches and servers that report no current are not included. Racks and days without a reading are not listed.</span>
        </p>
      </div>}
    </QueryState>
  </div>
}

function CurrentMatrix({ report, rows, value, title, label, detail, scope, inventory }: {
  report: Report; rows: CurrentRow[]; value: Value; title: string; label: string; detail: string; scope: string; inventory: boolean
}) {
  const at = new Map(rows.map(r => [`${r.id}/${r.period_start}`, r]))
  const top = new Map<string, CurrentRow>()
  for (const r of rows) if ((top.get(r.id)?.[value].total ?? -1) < r[value].total) top.set(r.id, r)
  const columns: MatrixColumn[] = [...top.values()].sort((a, b) => natural(a.name, b.name) || natural(a.room_code, b.room_code)).map(r => ({
    id: r.id, name: r.name, to: inventory ? `/infrastructure/${report.group === 'rack' ? 'racks' : 'devices'}/${r.id}` : undefined,
    note: report.group === 'device' ? undefined : r.limit_a === null ? 'No limit set' : `Limit ${ampsText(r.limit_a)}` }))
  const periodRows: MatrixRow[] = [...new Map(rows.map(r => [r.period_start, r])).values()].sort((a, b) => b.period_start.localeCompare(a.period_start))
    .map(r => ({ start: r.period_start, text: periodText(report.period, r), in_progress: r.in_progress }))
  const show = (r: CurrentRow | undefined, part: number) => {
    const v = r && [r[value].a, r[value].b, r[value].total][part]
    if (r === undefined || v === null || v === undefined) return '—'
    const tone = part === 2 ? limitTone(v, r.limit_a) : undefined
    return tone ? <span className={`matrix-alert ${tone}`}>{amps.format(v)}<small>{Math.floor(v / (r.limit_a as number) * 100 + 1e-9)}%</small></span> : amps.format(v)
  }
  return <ReportMatrix title={title} label={label} detail={detail} scope={scope} columns={columns} parts={PARTS} rows={periodRows}
    lead={periodRows.length > 1 ? { text: 'Highest shown', cell: (c, part) => show(top.get(c), part) } : undefined}
    cell={(c, start, part) => show(at.get(`${c}/${start}`), part)} />
}

/** When one rack was at its highest, and how much of it was read. */
function Moments({ report, rows }: { report: Report; rows: CurrentRow[] }) {
  const tz = useDisplayTimezone()
  const top = rows.reduce((a, b) => b.highest.total > a.highest.total ? b : a)
  const last = rows.reduce((a, b) => b.period_start > a.period_start ? b : a)
  return <Section title="Readings behind this report">
    <div className="section-body"><dl className="metric-summary energy-summary">
      <div><dt>Highest in this range</dt><dd>{ampsText(top.highest.total)}<small className="block muted">{formatTime(top.highest_at, tz)}</small></dd></div>
      <div><dt>Servers with current</dt><dd>{last.servers}{last.servers_total !== null && ` of ${last.servers_total}`}<small className="block muted">{periodText(report.period, last)}</small></dd></div>
    </dl></div>
  </Section>
}
