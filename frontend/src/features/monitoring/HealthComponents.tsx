import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import type { ComponentGroups, HardwareComponent } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { orNone, QueryState } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { componentsLink } from './HealthSummary'
import { categoryLabel, formatCapacity, healthView, presenceLabel } from './monitoring'

const name = (category: string) => categoryLabel[category] ?? category

/** Columns a group can have. One is shown only when the BMC reports it for at least one part of the group. */
const optional: { head: string; has: (c: HardwareComponent) => boolean; cell: (c: HardwareComponent) => string; mono?: boolean }[] = [
  { head: 'Capacity', has: c => c.capacity_mib !== null, cell: c => formatCapacity(c.capacity_mib) },
  { head: 'Model', has: c => !!c.model, cell: c => orNone(c.model) },
  { head: 'Part number', has: c => !!c.part_number, cell: c => orNone(c.part_number), mono: true },
  { head: 'Serial number', has: c => !!c.serial, cell: c => orNone(c.serial), mono: true }
]

function Presence({ c }: { c: HardwareComponent }) {
  return c.suspected_missing ? <Status tone="warning">Suspected missing</Status> : <>{presenceLabel[c.presence] ?? c.presence}</>
}

function DetailDialog({ c, onClose }: { c: HardwareComponent; onClose: () => void }) {
  const tz = useDisplayTimezone()
  const h = healthView(c.health)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader><DialogTitle>{c.slot_key}</DialogTitle><DialogDescription>{name(c.category)}, as reported by the BMC.</DialogDescription></DialogHeader>
      <Facts label={`Details for ${c.slot_key}`}>
        <Fact label="Health"><Status tone={h.tone}>{h.label}</Status></Fact>
        <Fact label="Presence"><Presence c={c} /></Fact>
        <Fact label="Model">{orNone(c.model)}</Fact>
        <Fact label="Capacity">{formatCapacity(c.capacity_mib)}</Fact>
        <Fact label="Serial number"><span className="mono">{orNone(c.serial)}</span></Fact>
        <Fact label="Part number"><span className="mono">{orNone(c.part_number)}</span></Fact>
        <Fact label="BMC-reported status">{orNone(c.state_raw)}</Fact>
        <Fact label="Consecutive missed readings">{c.missing_count} {c.missing_count === 1 ? 'time' : 'times'}</Fact>
        <Fact label="First seen">{formatTime(c.first_seen_at, tz)}</Fact>
        <Fact label="Last seen">{formatTime(c.last_seen_at, tz)}</Fact>
        <Fact label="Redfish URI" wide><span className="mono">{c.resource_uri}</span></Fact>
      </Facts>
    </DialogContent>
  </Dialog>
}

function GroupTable({ group }: { group: ComponentGroups['groups'][number] }) {
  const [search, setSearch] = useState('')
  const [health, setHealth] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const label = name(group.category)
  const columns = optional.filter(o => group.items.some(o.has))
  const term = search.trim().toLowerCase()
  const rows = group.items.filter(c => (!health || c.health === health) && [c.slot_key, c.model, c.serial, c.part_number].filter(Boolean).join(' ').toLowerCase().includes(term))
  const detail = group.items.find(c => c.id === open)
  return <Section title={label}>
    <form className="rack-tools panel-tools" role="search" aria-label={`Filter ${label}`} onSubmit={e => e.preventDefault()}>
      <Field label="Search components" type="search" placeholder="Slot, model, or serial number" value={search} maxLength={100} onChange={e => setSearch(e.target.value)} />
      <SelectField label="Health" value={health} onChange={e => setHealth(e.target.value)} placeholder="All health states"
        options={(['critical', 'warning', 'ok', 'unknown'] as const).filter(v => group.items.some(c => c.health === v)).map(v => ({ value: v, label: healthView(v).label }))} />
    </form>
    <div className="table-scroll"><Table aria-label={label} className="dense">
      <TableHeader><TableRow><TableHead>Component</TableHead>{columns.map(c => <TableHead key={c.head}>{c.head}</TableHead>)}<TableHead>Health</TableHead><TableHead>Presence</TableHead><TableHead className="cell-action">Actions</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map(c => {
        const h = healthView(c.health)
        return <TableRow key={c.id}>
          <TableCell className="wrap"><span className="mono">{c.slot_key}</span></TableCell>
          {columns.map(o => <TableCell key={o.head} className="wrap">{o.mono ? <span className="mono">{o.cell(c)}</span> : o.cell(c)}</TableCell>)}
          <TableCell><Status tone={h.tone}>{h.label}</Status></TableCell>
          <TableCell><Presence c={c} /></TableCell>
          <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Details for ${c.slot_key}`} onClick={() => setOpen(c.id)}>Details</Button></TableCell>
        </TableRow>
      })}</TableBody>
    </Table></div>
    {rows.length === 0 && <p className="empty">No components match this search or filter.</p>}
    <p className="rack-foot">{rows.length} of {group.items.length} {group.items.length === 1 ? 'component' : 'components'} shown</p>
    {detail && <DetailDialog c={detail} onClose={() => setOpen(null)} />}
  </Section>
}

const emptyText = (data?: ComponentGroups) => data?.completeness === 'failed' ? 'The last component read failed, so hardware inventory is unknown. See Reading coverage in Overview for the cause.'
  : data?.completeness === 'unsupported' ? 'This device\'s BMC does not provide component data.' : 'No component inventory from the BMC yet.'

/** Hardware inventory: groups on the left, one group's parts on the right. */
export function HealthComponents({ comps }: { comps: UseQueryResult<ComponentGroups> }) {
  const tz = useDisplayTimezone()
  const [params] = useSearchParams()
  const data = comps.data
  const groups = data?.groups ?? []
  const current = groups.find(g => g.category === params.get('category')) ?? groups.find(g => g.worst_health === 'critical' || g.worst_health === 'warning') ?? groups[0]
  return <QueryState query={comps} what="components" isEmpty={!current} emptyText={emptyText(data)}>
    {data?.completeness === 'partial' && <p className="device-notice" role="status">The latest inventory read was partial. Unread components remain visible with their last known values and are not treated as missing.</p>}
    {data?.completeness === 'failed' && <p className="device-notice" role="status">The last component read failed. This list is from an earlier reading.</p>}
    <div className="master-detail">
      <div>
        <nav className="master-nav" aria-label="Component categories">{groups.map(g => {
          const h = healthView(g.worst_health)
          return <Link key={g.category} to={componentsLink(g.category)} replace aria-current={g === current ? 'true' : undefined}>
            <i className={h.tone} aria-hidden="true" /><span>{name(g.category)}</span><small>{g.items.length}</small><span className="sr-only">, {h.label}</span></Link>
        })}</nav>
        <p className="field-hint">Observed {formatTime(data?.observed_at, tz)}</p>
      </div>
      {current && <GroupTable key={current.category} group={current} />}
    </div>
  </QueryState>
}
