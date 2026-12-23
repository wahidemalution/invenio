import { Fragment, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { api, type PowerSummary } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Pager } from '@/components/layout/Pager'
import { Section } from '@/components/layout/Section'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { QueryState, useSites } from '@/features/inventory/shared'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { LimitNote } from './LimitNote'
import { ampsText, limitTone } from './power'

type RackRow = PowerSummary['racks'][number]
type Server = NonNullable<PowerSummary['devices']>[number]
const COLUMNS = 6
const PAGE_SIZE = 15

/** Share of the limit; -1 when it is unknown, so such racks go last. */
const share = (r: RackRow) => r.amps === null || r.rated_current_a === null ? -1 : r.amps / r.rated_current_a
const sorts = [
  { value: 'limit', label: 'Closest to limit', order: 'Closest to the limit first.', by: (a: RackRow, b: RackRow) => share(b) - share(a) || (b.amps ?? -1) - (a.amps ?? -1) },
  { value: 'amps', label: 'Current, highest', order: 'Highest current first.', by: (a: RackRow, b: RackRow) => (b.amps ?? -1) - (a.amps ?? -1) },
  { value: 'name', label: 'Name, A to Z', order: 'By site and name.', by: () => 0 }
]

/** Ampere of PSU A, PSU B and both per rack against its limit; a rack opens to its servers (ADR-0021). */
export function RackCurrent({ racks, opened }: { racks: RackRow[]; opened?: string }) {
  const sites = useSites()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set(opened ? [opened] : []))
  const [text, setText] = useState('')
  const [sort, setSort] = useState('limit')
  const [at, setAt] = useState(1)
  const toggle = (id: string) => setOpen(prev => {
    const next = new Set(prev)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const site = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const code = (r: RackRow) => site.get(r.site_id) ?? ''
  const order = sorts.find(s => s.value === sort) ?? sorts[0]!
  const term = text.trim().toLowerCase()
  const found = racks.filter(r => `${code(r)} ${r.name}`.toLowerCase().includes(term))
    .sort((a, b) => order.by(a, b) || code(a).localeCompare(code(b)) || a.name.localeCompare(b.name, 'en', { numeric: true }))
  const page = Math.min(at, Math.max(1, Math.ceil(found.length / PAGE_SIZE)))
  const near = racks.filter(r => limitTone(r.amps, r.rated_current_a)).length
  const summary = near > 0 ? `${near} ${near === 1 ? 'rack at 80% of its' : 'racks at 80% of their'} limit or more.` : 'No rack at 80% of its limit or more.'
  return <Section className="energy-table" title="Current by rack" detail={racks.length > 1 ? `${summary} ${order.order}` : undefined}
    aside={racks.length > 1 && <div className="table-tools" role="search" aria-label="Find racks">
      <Field label="Search racks" type="search" placeholder="Search racks" maxLength={100} value={text} onChange={e => { setText(e.target.value); setAt(1) }} />
      <SelectField label="Sort racks" value={sort} onChange={e => { setSort(e.target.value); setAt(1) }} options={sorts} />
    </div>}>
    {racks.length === 0 ? <p className="empty">No servers in racks yet.</p> : <>
      <div className="table-scroll"><Table aria-label="Current by rack" className="rack-current">
        <TableHeader><TableRow>
          <TableHead>Rack</TableHead><TableHead className="cell-num">PSU A</TableHead><TableHead className="cell-num">PSU B</TableHead><TableHead className="cell-num">A+B</TableHead>
          <TableHead>Limit</TableHead><TableHead className="cell-num">Servers with current</TableHead>
        </TableRow></TableHeader>
        <TableBody>{found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(r => {
          const id = r.id ?? ''
          const shown = open.has(id)
          return <Fragment key={id}>
            <TableRow>
              <TableCell><div className="rack-current-name">
                <Button size="icon-sm" variant="ghost" aria-expanded={shown} aria-label={`Servers in ${r.name}`} onClick={() => toggle(id)}>
                  {shown ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                </Button>
                <span><Link className="device-link" to={`/infrastructure/racks/${id}`}><strong>{r.name}</strong></Link>
                  {code(r) && <small className="block muted">{code(r)}</small>}</span>
              </div></TableCell>
              <TableCell className="mono cell-num">{ampsText(r.amps_a)}</TableCell>
              <TableCell className="mono cell-num">{ampsText(r.amps_b)}</TableCell>
              <TableCell className="mono cell-num"><strong>{ampsText(r.amps)}</strong></TableCell>
              <TableCell><div className="rack-limit">
                <LimitNote amps={r.amps} limit={r.rated_current_a} />
                {share(r) >= 0 && <span className="rack-meter" aria-hidden="true"><i className={limitTone(r.amps, r.rated_current_a) ?? 'normal'} style={{ width: `${Math.min(100, share(r) * 100)}%` }} /></span>}
              </div></TableCell>
              <TableCell className="mono cell-num">{r.amps_fresh} of {r.total}</TableCell>
            </TableRow>
            {shown && <RackServers rack={r} />}
          </Fragment>
        })}</TableBody>
      </Table></div>
      {found.length === 0 && <p className="empty">No racks match your search.</p>}
      <p className="field-hint table-note">PSU 1 counts as A and PSU 2 as B. Switches and servers that report no current are not in the total.</p>
      <Pager label="Pages of racks" noun={['rack', 'racks']} page={page} size={PAGE_SIZE} total={found.length} onPage={setAt} />
    </>}
  </Section>
}

function RackServers({ rack }: { rack: RackRow }) {
  const q = useQuery({
    queryKey: ['power', 'rack-servers', rack.id], refetchInterval: MONITOR_REFRESH_MS,
    queryFn: () => api.monitoringPower({ site_id: rack.site_id, rack_id: rack.id ?? undefined })
  })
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
      <TableCell className="mono cell-num">{ampsText(d.amps_a)}</TableCell>
      <TableCell className="mono cell-num">{ampsText(d.amps_b)}</TableCell>
      <TableCell className="mono cell-num">{ampsText(d.amps)}</TableCell>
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
