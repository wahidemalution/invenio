import { Fragment, useState, type Ref } from 'react'
import { Link } from 'react-router'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { PowerSummary } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Pager } from '@/components/layout/Pager'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { QueryState, useSites } from '@/features/inventory/shared'
import { LimitCell } from './LimitCell'
import { useRackServers } from './useLivePower'
import { ampsFixed, isLoadStatus, loadShare, loadStatus, loadStatuses, type LoadStatus } from './power'

type RackRow = PowerSummary['racks'][number]
type Server = NonNullable<PowerSummary['devices']>[number]
const COLUMNS = 6
const SIZES = [10, 15, 25]

const share = (r: RackRow) => loadShare(r.amps, r.rated_current_a)
const coverage = (r: RackRow) => r.total > 0 ? r.amps_fresh / r.total : 1
const sorts = [
  { value: 'limit', label: 'Closest to limit', by: (a: RackRow, b: RackRow) => share(b) - share(a) || (b.amps ?? -1) - (a.amps ?? -1) },
  { value: 'amps', label: 'Current, highest', by: (a: RackRow, b: RackRow) => (b.amps ?? -1) - (a.amps ?? -1) },
  { value: 'name', label: 'Name, A to Z', by: () => 0 },
  { value: 'coverage', label: 'Coverage, lowest', by: (a: RackRow, b: RackRow) => coverage(a) - coverage(b) }
]

export interface RackTable { text: string; status: LoadStatus | ''; sort: string; size: number; page: number; open: Record<string, boolean> }

/** Filters of the rack table. The page keeps them, so they survive a look at the other tab. */
export function useRackTable() {
  const [table, setTable] = useState<RackTable>({ text: '', status: '', sort: 'limit', size: 10, page: 1, open: {} })
  /** Another filter starts at page 1. */
  const change = (v: Partial<RackTable>) => setTable(prev => ({ ...prev, page: 1, ...v }))
  return [table, change] as const
}

/** Ampere of PSU A, PSU B and both per rack against its limit; a rack opens to its servers (ADR-0021, ADR-0023). */
export function RackCurrent({ racks, opened, table, change, top }: {
  racks: RackRow[]; opened?: string; table: RackTable; change: (v: Partial<RackTable>) => void; top: Ref<HTMLDivElement>
}) {
  const sites = useSites()
  const site = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const code = (r: RackRow) => site.get(r.site_id) ?? ''
  const many = racks.length > 1
  const order = sorts.find(s => s.value === table.sort) ?? sorts[0]!
  const term = table.text.trim().toLowerCase()
  const status = (r: RackRow) => loadStatus(r.amps, r.rated_current_a)
  const found = (many ? racks.filter(r => `${code(r)} ${r.name}`.toLowerCase().includes(term) && (!table.status || status(r) === table.status)) : [...racks])
    .sort((a, b) => order.by(a, b) || code(a).localeCompare(code(b)) || a.name.localeCompare(b.name, 'en', { numeric: true }))
  const page = Math.min(table.page, Math.max(1, Math.ceil(found.length / table.size)))
  const over = racks.filter(r => status(r) === 'over').length, near = racks.filter(r => status(r) === 'near').length
  const isOpen = (id: string) => table.open[id] ?? id === opened
  return <div ref={top} className="scroll-anchor" tabIndex={-1} role="region" aria-label="Racks">
    <Section title="Current by rack" detail={many ? `${racks.length} racks · ${over + near} at 80% or above` : undefined}
      aside={over > 0 && <Status tone="critical">{over} at or over limit</Status>}>
      {racks.length === 0 ? <p className="empty">No servers in racks yet.</p> : <>
        {many && <div className="rack-filters" role="search" aria-label="Find racks">
          <Field label="Search racks" type="search" placeholder="Search racks" maxLength={100} value={table.text} onChange={e => change({ text: e.target.value })} />
          <SelectField label="Status" value={table.status} placeholder="All statuses" options={loadStatuses} onChange={e => change({ status: isLoadStatus(e.target.value) ? e.target.value : '' })} />
          <SelectField label="Sort racks" value={table.sort} onChange={e => change({ sort: e.target.value })} options={sorts} />
        </div>}
        <div className="table-scroll"><Table aria-label="Current by rack" className="rack-current">
          <TableHeader><TableRow>
            <TableHead>Rack / Site</TableHead><TableHead className="cell-num">PSU A</TableHead><TableHead className="cell-num">PSU B</TableHead><TableHead className="cell-num">Total (A+B)</TableHead>
            <TableHead className="limit-head">Limit utilization</TableHead><TableHead className="cell-num">Reporting</TableHead>
          </TableRow></TableHeader>
          <TableBody>{found.slice((page - 1) * table.size, page * table.size).map(r => {
            const id = r.id ?? ''
            const shown = isOpen(id)
            return <Fragment key={id}>
              <TableRow>
                <TableCell><div className="rack-current-name">
                  <Button size="icon-sm" variant="ghost" aria-expanded={shown} aria-label={`Servers in ${r.name}`} onClick={() => change({ page, open: { ...table.open, [id]: !shown } })}>
                    {shown ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                  </Button>
                  <span><Link className="device-link" to={`/infrastructure/racks/${id}`}><strong>{r.name}</strong></Link>
                    {code(r) && <small className="block muted">{code(r)}</small>}</span>
                </div></TableCell>
                <TableCell className="cell-num">{ampsFixed(r.amps_a)}</TableCell>
                <TableCell className="cell-num">{ampsFixed(r.amps_b)}</TableCell>
                <TableCell className="cell-num"><strong>{ampsFixed(r.amps)}</strong></TableCell>
                <TableCell className="limit-head"><LimitCell amps={r.amps} limit={r.rated_current_a} /></TableCell>
                <TableCell className="cell-num" title={r.total > 0 && r.amps_fresh < r.total ? 'Partial coverage: the rack can draw more than shown' : undefined}>
                  {r.total > 0 ? <span className={r.amps_fresh < r.total ? 'coverage-partial' : undefined}>{r.amps_fresh} / {r.total}</span> : 'N/A'}</TableCell>
              </TableRow>
              {shown && <RackServers rack={r} />}
            </Fragment>
          })}</TableBody>
        </Table></div>
        {found.length === 0 && <div className="empty">No racks match your search and status. <Button variant="link" onClick={() => change({ text: '', status: '' })}>Show all racks</Button></div>}
        <Pager label="Pages of racks" noun={['rack', 'racks']} page={page} size={table.size} total={found.length} onPage={n => change({ page: n })}
          tools={many && <SelectField label="Rows" value={String(table.size)} onChange={e => change({ size: Number(e.target.value) })} options={SIZES.map(n => ({ value: String(n), label: String(n) }))} />} />
      </>}
    </Section>
    <p className="field-hint panel-note">PSU 1 counts as A and PSU 2 as B. Measured by server BMCs: switches and servers that report no current are not in the total, so a rack can draw more than shown.</p>
  </div>
}

function RackServers({ rack }: { rack: RackRow }) {
  const q = useRackServers(rack)
  const servers = (q.data?.devices ?? []).toSorted((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
  if (servers.length === 0) return <TableRow className="rack-current-server"><TableCell colSpan={COLUMNS}>
    <QueryState query={q} what="servers" isEmpty emptyText="No servers in this rack.">{null}</QueryState>
  </TableCell></TableRow>
  const read = servers.filter(d => d.amps !== null || d.amps_a !== null || d.amps_b !== null)
  const rest = servers.filter(d => !read.includes(d))
  const unread = [['Reports power but no current', rest.filter(d => d.watts !== null)], ['No reading', rest.filter(d => d.watts === null)]] as const
  return <>
    {read.map(d => <TableRow key={d.device_id} className="rack-current-server">
      <TableCell><ServerLink server={d} /></TableCell>
      <TableCell className="cell-num">{ampsFixed(d.amps_a)}</TableCell>
      <TableCell className="cell-num">{ampsFixed(d.amps_b)}</TableCell>
      <TableCell className="cell-num">{ampsFixed(d.amps)}</TableCell>
      <TableCell colSpan={2} />
    </TableRow>)}
    {rest.length > 0 && <TableRow className="rack-current-server"><TableCell colSpan={COLUMNS} className="wrap"><div className="rack-current-unread">
      {unread.map(([reason, list]) => list.length > 0 && <p key={reason}>{reason}: {list.map((d, i) => <Fragment key={d.device_id}>{i > 0 && ', '}<ServerLink server={d} /></Fragment>)}</p>)}
    </div></TableCell></TableRow>}
  </>
}

function ServerLink({ server }: { server: Server }) {
  return <Link className="device-link" to={`/infrastructure/devices/${server.device_id}`}>{server.name}</Link>
}
