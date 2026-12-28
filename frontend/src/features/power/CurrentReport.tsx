import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { api, type CurrentFilters, type CurrentReport as Report, type CurrentRow } from '@/api/client'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { TableCell, TableHead, TableRow } from '@/components/ui/table'
import { QueryState } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { dayText, periods, periodText } from './energy'
import { LimitCell } from './LimitCell'
import { ampsFixed, ampsText, limitPercent, loadShare, loadStatus, loadStatuses } from './power'
import { natural, racksIn, type ReportFilters, type Value } from './reportFilters'
import { ReportMatrix, type MatrixColumn, type MatrixRow } from './ReportMatrix'
import { RowsTable, type Sorts } from './RowsTable'
import { SiteReports, type SiteReport } from './SiteReports'

const PARTS = ['A', 'B', 'A+B']
const amps = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const number = (v: number | null) => v === null ? '—' : amps.format(v)

export function useCurrentReport(filters: CurrentFilters, enabled: boolean) {
  return useQuery({ queryKey: ['current-report', filters], queryFn: () => api.currentReport(filters), enabled, 
    // One rack's servers never stand under another rack's name.
    placeholderData: (prev, prevQuery) => filters.group === 'rack' || (prevQuery?.queryKey[1] as CurrentFilters | undefined)?.rack_id === filters.rack_id ? keepPreviousData(prev) : undefined, refetchInterval: 300_000 })
}

/** Recorded ampere as a sheet per site: dates down, racks across with A, B and A+B, coloured by the limit; or as rows (ADR-0022, ADR-0023). */
export function CurrentReport({ data, stale, f, scope, inventory }: { data: Report; stale: boolean; f: ReportFilters; scope: string; inventory: boolean }) {
  const { value, rack } = f
  const { rows } = data
  const servers = useCurrentReport({ group: 'device', period: f.period, from: f.from || undefined, to: f.to || undefined, site_id: f.site || undefined, rack_id: rack || undefined }, rack !== '')
  const { noun, plural } = periods.find(p => p.value === data.period) ?? { noun: '', plural: '' }
  const what = value === 'highest' ? `Highest 5 minutes of each ${noun}, in ampere` : `Average of each ${noun}, in ampere`
  const one = rack && rows[0]
  const sites = [...new Set(rows.map(r => r.site_code))].map((code): SiteReport & { over: number } => {
    const list = rows.filter(r => r.site_code === code)
    const racks = new Set(list.map(r => r.id)).size, starts = new Set(list.map(r => r.period_start)).size
    const over = racksIn('over', list, value), near = racksIn('near', list, value)
    // How much of the site the newest period covers: a low total can also mean few servers were read.
    const newest = list.reduce((a, r) => r.period_start > a ? r.period_start : a, '')
    const last = list.filter(r => r.period_start === newest)
    const all = last.every(r => r.servers_total !== null) ? last.reduce((n, r) => n + (r.servers_total ?? 0), 0) : null
    const read = all === null ? '' : ` · ${last.reduce((n, r) => n + r.servers, 0)} of ${all} servers read in these racks`
    return { code, over, urgent: over > 0, detail: `${racks} ${racks === 1 ? 'rack' : 'racks'} · ${starts} ${starts === 1 ? noun : plural}${read}`,
      note: over > 0 ? <Status tone="critical">{over} at or over limit</Status> : near > 0 ? <Status tone="warning">{near} near limit</Status> : <span className="muted">{list.some(r => r.limit_a !== null) ? 'No measured overload' : 'No limit set'}</span>,
      table: <CurrentMatrix report={data} rows={list} value={value} scope={scope} inventory={inventory} label={`Current report, ${code}`} /> }
  }).sort((a, b) => b.over - a.over || natural(a.code, b.code))
  return <div className={stale ? 'stack metric-stale' : 'stack'} aria-busy={stale}>
    <SiteReports title="Site reports" detail={`${what}. ${dayText(data.from)} to ${dayText(data.to)}.`} sites={sites} view={f.view} onView={v => f.set({ view: v === 'rows' ? v : '' })}
      rows={<CurrentRows report={data} value={value} scope={scope} inventory={inventory} />} />
    {one && <>
      <Moments report={data} rows={rows} />
      <QueryState query={servers} what="server records" isEmpty={servers.data?.rows.length === 0} emptyText="No server records in this range.">
        {servers.data && <Section title={`Servers in ${one.name}`} detail={`${what}. Servers peak at different times, so their highest values do not add up to the rack.`}>
          <CurrentMatrix report={servers.data} rows={servers.data.rows} value={value} scope={scope} inventory={inventory} label={`Current report, servers in ${one.name}`} /></Section>}
      </QueryState>
    </>}
    <p className="field-hint report-legend">
      <span><i className="matrix-key warning" aria-hidden="true" />From 80% of the limit</span><span><i className="matrix-key critical" aria-hidden="true" />At or over the limit</span>
      <span>PSU 1 counts as A, PSU 2 as B. Measured by server BMCs: switches and servers that report no current are not included. Racks and days without a reading are not listed.</span>
    </p>
  </div>
}

function CurrentRows({ report, value, scope, inventory }: { report: Report; value: Value; scope: string; inventory: boolean }) {
  const total = (r: CurrentRow) => r[value].total
  const newest = (a: CurrentRow, b: CurrentRow) => b.period_start.localeCompare(a.period_start)
  const sorts: Sorts<CurrentRow> = [
    { value: 'limit', label: 'Closest to limit', order: 'closest to the limit first', by: (a, b) => loadShare(total(b), b.limit_a) - loadShare(total(a), a.limit_a) || total(b) - total(a) },
    { value: 'newest', label: 'Newest first', order: 'newest first', by: newest },
    { value: 'oldest', label: 'Oldest first', order: 'oldest first', by: (a, b) => newest(b, a) },
    { value: 'amps', label: 'Current, highest', order: 'highest current first', by: (a, b) => total(b) - total(a) },
    { value: 'name', label: 'Site and rack', order: 'by site and rack', by: () => 0 }
  ]
  const noun = periods.find(p => p.value === report.period)?.noun ?? ''
  return <RowsTable title="Records" label="Current records" detail={`One row per rack per ${noun}`} rows={report.rows} sorts={sorts} scope={scope} noun={['record', 'records']} what="records" tools
    text={r => `${r.site_code} ${r.name} ${periodText(report.period, r)}`} tie={(a, b) => natural(a.site_code, b.site_code) || natural(a.name, b.name) || newest(a, b) || a.id.localeCompare(b.id)}
    statuses={{ options: loadStatuses.filter(s => s.value !== 'no-reading'), of: r => loadStatus(total(r), r.limit_a) }}
    head={<><TableHead>Period</TableHead><TableHead>Site</TableHead><TableHead>Rack</TableHead><TableHead className="cell-num">A (A)</TableHead><TableHead className="cell-num">B (A)</TableHead><TableHead className="cell-num">A+B (A)</TableHead><TableHead className="limit-head">Limit utilization</TableHead></>}>
    {r => <TableRow key={`${r.period_start}/${r.id}`}>
      <TableCell>{periodText(report.period, r)}{r.in_progress && <div className="energy-status"><Status tone="unknown">In progress</Status></div>}</TableCell>
      <TableCell>{r.site_code}</TableCell>
      <TableCell>{inventory ? <Link className="device-link" to={`/infrastructure/racks/${r.id}`}>{r.name}</Link> : <strong>{r.name}</strong>}</TableCell>
      <TableCell className="cell-num">{number(r[value].a)}</TableCell><TableCell className="cell-num">{number(r[value].b)}</TableCell><TableCell className="cell-num"><strong>{number(total(r))}</strong></TableCell>
      <TableCell className="limit-head"><LimitCell amps={total(r)} limit={r.limit_a} /></TableCell>
    </TableRow>}
  </RowsTable>
}

function CurrentMatrix({ report, rows, value, label, scope, inventory }: { report: Report; rows: CurrentRow[]; value: Value; label: string; scope: string; inventory: boolean }) {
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
    const status = part === 2 ? loadStatus(v, r.limit_a) : 'normal'
    return r.limit_a !== null && (status === 'over' || status === 'near')
      ? <span className={`matrix-alert ${status === 'over' ? 'critical' : 'warning'}`}>{amps.format(v)}<small>{limitPercent(v, r.limit_a)}</small></span> : amps.format(v)
  }
  return <ReportMatrix label={label} scope={scope} columns={columns} parts={PARTS} rows={periodRows}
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
      <div><dt>Highest in this range</dt><dd>{ampsFixed(top.highest.total)}<small className="block muted">{formatTime(top.highest_at, tz)}</small></dd></div>
      <div><dt>Servers with current</dt><dd>{last.servers}{last.servers_total !== null && ` of ${last.servers_total}`}<small className="block muted">{periodText(report.period, last)}</small></dd></div>
    </dl></div>
  </Section>
}
