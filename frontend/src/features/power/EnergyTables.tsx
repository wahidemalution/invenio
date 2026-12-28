import { useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { EnergyReport, EnergyRow } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Pager } from '@/components/layout/Pager'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { groupName, groups, kwhText, percentText, periods, periodText, placeText, type GroupTotal } from './energy'
import { FULL_COVERAGE } from './EnergyChart'
import { wattsText } from './power'
import { ReportMatrix } from './ReportMatrix'

const PAGE_SIZE = 15
type Named = Pick<EnergyRow, 'id' | 'name' | 'site_id' | 'site_code' | 'room_code'>
type Sorts<T> = { value: string; label: string; order: string; by: (a: T, b: T) => number }[]

/** Highest first; a missing value is unknown, so it goes last. */
const high = (a: number | null, b: number | null) => (b ?? -1) - (a ?? -1)
const byName = (a: Named, b: Named) => groupName(a).localeCompare(groupName(b), 'en', { numeric: true }) || placeText(a).localeCompare(placeText(b))
const idOf = (r: Named) => r.id ?? r.site_id

const totalSorts: Sorts<GroupTotal> = [
  { value: 'energy', label: 'Energy, highest', order: 'highest reported energy first', by: (a, b) => high(a.kwh, b.kwh) },
  { value: 'peak', label: 'Peak, highest', order: 'highest peak first', by: (a, b) => high(a.peak_w, b.peak_w) },
  { value: 'coverage', label: 'Coverage, lowest', order: 'lowest coverage first', by: (a, b) => a.coverage - b.coverage },
  { value: 'name', label: 'Name, A to Z', order: 'by name', by: () => 0 }
]
const detailSorts: Sorts<EnergyRow> = [
  { value: 'newest', label: 'Newest first', order: 'newest first', by: (a, b) => b.period_start.localeCompare(a.period_start) },
  { value: 'oldest', label: 'Oldest first', order: 'oldest first', by: (a, b) => a.period_start.localeCompare(b.period_start) },
  { value: 'energy', label: 'Energy, highest', order: 'highest reported energy first', by: (a, b) => high(a.kwh, b.kwh) || b.period_start.localeCompare(a.period_start) }
]

function Name({ row, group, inventory }: { row: Named; group: EnergyReport['group']; inventory: boolean }) {
  const to = !inventory || row.id === null ? null : group === 'rack' ? `/infrastructure/racks/${row.id}` : group === 'device' ? `/infrastructure/devices/${row.id}` : null
  return to ? <Link className="device-link" to={to}>{groupName(row)}</Link> : <strong>{groupName(row)}</strong>
}

/** One card with its own search, order and page over rows that are already complete. scope names the report; another one starts at page 1. */
function EnergyTable<T extends Named>({ title, label, detail, rows, sorts, scope, noun, what, tools, head, children }: {
  title: string; label: string; detail: string; rows: T[]; sorts: Sorts<T>; scope: string; noun: [string, string]; what: string; tools: boolean; head: ReactNode; children: (row: T) => ReactNode
}) {
  const [text, setText] = useState('')
  const [sort, setSort] = useState('')
  const [at, setAt] = useState({ scope, page: 1 })
  const top = useRef<HTMLDivElement>(null)
  const first = () => setAt({ scope, page: 1 })
  const order = sorts.find(s => s.value === sort) ?? sorts[0]
  const term = text.trim().toLowerCase()
  const found = rows.filter(r => `${groupName(r)} ${placeText(r)}`.toLowerCase().includes(term))
    .sort((a, b) => order?.by(a, b) || byName(a, b) || idOf(a).localeCompare(idOf(b)))
  const page = Math.min(at.scope === scope ? at.page : 1, Math.max(1, Math.ceil(found.length / PAGE_SIZE)))
  return <div ref={top} className="scroll-anchor">
    <Section className="energy-table" title={title} detail={`${detail}, ${order?.order}.`} aside={tools && <div className="table-tools" role="search" aria-label={`Find ${what}`}>
      <Field label={`Search ${what}`} type="search" placeholder={`Search ${noun[1]}`} maxLength={100} value={text} onChange={e => { setText(e.target.value); first() }} />
      <SelectField label={`Sort ${what}`} value={order?.value} onChange={e => { setSort(e.target.value); first() }} options={sorts} />
    </div>}>
      <div className="table-scroll"><Table aria-label={label}>
        <TableHeader><TableRow>{head}</TableRow></TableHeader>
        <TableBody>{found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(children)}</TableBody>
      </Table></div>
      {found.length === 0 && <p className="empty">No {noun[1]} match your search.</p>}
      <Pager label={`Pages of ${what}`} noun={noun} page={page} size={PAGE_SIZE} total={found.length}
        onPage={n => { setAt({ scope, page: n }); if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView?.({ block: 'start' }) }} />
    </Section>
  </div>
}

const kwh = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** kWh with periods down and racks across, one table per site; or sites across. */
function EnergyMatrix({ report, scope, inventory }: { report: EnergyReport; scope: string; inventory: boolean }) {
  const noun = periods.find(p => p.value === report.period)?.noun ?? ''
  const sites = report.group === 'site' ? [''] : [...new Set(report.rows.map(r => r.site_code))].sort()
  return <>{sites.map(code => {
    const rows = report.rows.filter(r => code === '' || r.site_code === code)
    const at = new Map(rows.map(r => [`${idOf(r)}/${r.period_start}`, r]))
    const columns = [...new Map(rows.map(r => [idOf(r), r])).values()].sort(byName).map(r => ({
      id: idOf(r), name: groupName(r), note: r.room_code ?? undefined, to: inventory && report.group === 'rack' && r.id ? `/infrastructure/racks/${r.id}` : undefined }))
    const starts = [...new Map(rows.map(r => [r.period_start, r])).values()].sort((a, b) => b.period_start.localeCompare(a.period_start))
    return <ReportMatrix key={code} title={`Energy per ${noun}${code && `, ${code}`}`} label={`Energy per ${noun}${code && `, ${code}`}`} scope={scope} columns={columns}
      detail="In kWh. A percentage below a value: servers were read for only that share of the time, so actual usage is higher."
      rows={starts.map(r => ({ start: r.period_start, text: periodText(report.period, r), in_progress: r.in_progress }))}
      cell={(c, start) => {
        const r = at.get(`${c}/${start}`)
        if (!r || r.kwh === null) return '—'
        return <>{r.kwh > 0 && r.kwh < 0.01 ? '<0.01' : kwh.format(r.kwh)}{r.coverage < FULL_COVERAGE && <small className="block muted">{percentText(r.coverage)}</small>}</>
      }} />
  })}</>
}

interface Props { report: EnergyReport; byGroup: GroupTotal[]; scope: string; inventory: boolean }

export function EnergyTables({ report, byGroup, scope, inventory }: Props) {
  const tz = useDisplayTimezone()
  const head = groups.find(g => g.value === report.group)?.head ?? ''
  const noun = periods.find(p => p.value === report.period)?.noun ?? ''
  const one = head.toLowerCase(), many = byGroup.length > 1
  return <>
    {many && <EnergyTable title={`Total by ${one}`} label={`Total by ${one}`} detail="Entire date range" rows={byGroup} sorts={totalSorts} scope={scope} noun={[one, `${one}s`]} what="totals" tools
      head={<><TableHead>{head}</TableHead><TableHead>Location</TableHead><TableHead className="cell-num">Energy</TableHead><TableHead className="cell-num">Peak</TableHead><TableHead className="cell-num">Coverage</TableHead></>}>
      {g => <TableRow key={idOf(g)}>
        <TableCell><Name row={g} group={report.group} inventory={inventory} /></TableCell><TableCell className="mono">{placeText(g)}</TableCell>
        <TableCell className="mono cell-num">{kwhText(g.kwh)}</TableCell><TableCell className="mono cell-num">{wattsText(g.peak_w)}</TableCell><TableCell className="mono cell-num">{percentText(g.coverage)}</TableCell>
      </TableRow>}
    </EnergyTable>}
    {many && report.group !== 'device' ? <EnergyMatrix report={report} scope={scope} inventory={inventory} /> : <EnergyTable title="Details" label="Energy details" detail={`One row per ${one} per ${noun}`} rows={report.rows} sorts={detailSorts} scope={scope} noun={['record', 'records']} what="details" tools={many || report.rows.length > PAGE_SIZE}
      head={<><TableHead>Period</TableHead><TableHead>{head}</TableHead><TableHead className="cell-num">Energy</TableHead><TableHead className="cell-num">Peak</TableHead><TableHead className="cell-num">Servers reporting</TableHead><TableHead className="cell-num">Coverage</TableHead></>}>
      {r => <TableRow key={`${r.period_start}/${idOf(r)}`}>
        <TableCell>{periodText(report.period, r)}{r.in_progress && <div className="energy-status"><Status tone="unknown">In progress</Status></div>}</TableCell>
        <TableCell><Name row={r} group={report.group} inventory={inventory} /><small className="block muted mono">{placeText(r)}</small></TableCell>
        <TableCell className="mono cell-num">{kwhText(r.kwh)}</TableCell>
        <TableCell className="mono cell-num">{wattsText(r.peak_w)}{r.peak_at && <small className="block muted">{formatTime(r.peak_at, tz)}</small>}</TableCell>
        <TableCell className="mono cell-num">{r.servers_read} of {r.servers}</TableCell>
        <TableCell className="mono cell-num">{percentText(r.coverage)}</TableCell>
      </TableRow>}
    </EnergyTable>}
  </>
}
