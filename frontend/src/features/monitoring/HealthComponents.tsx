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
  { head: 'Kapasitas', has: c => c.capacity_mib !== null, cell: c => formatCapacity(c.capacity_mib) },
  { head: 'Model', has: c => !!c.model, cell: c => orNone(c.model) },
  { head: 'Nomor part', has: c => !!c.part_number, cell: c => orNone(c.part_number), mono: true },
  { head: 'Nomor seri', has: c => !!c.serial, cell: c => orNone(c.serial), mono: true }
]

function Presence({ c }: { c: HardwareComponent }) {
  return c.suspected_missing ? <Status tone="warning">Diduga hilang</Status> : <>{presenceLabel[c.presence] ?? c.presence}</>
}

function DetailDialog({ c, onClose }: { c: HardwareComponent; onClose: () => void }) {
  const tz = useDisplayTimezone()
  const h = healthView(c.health)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader><DialogTitle>{c.slot_key}</DialogTitle><DialogDescription>{name(c.category)}, seperti dilaporkan BMC.</DialogDescription></DialogHeader>
      <Facts label={`Detail ${c.slot_key}`}>
        <Fact label="Kesehatan"><Status tone={h.tone}>{h.label}</Status></Fact>
        <Fact label="Keberadaan"><Presence c={c} /></Fact>
        <Fact label="Model">{orNone(c.model)}</Fact>
        <Fact label="Kapasitas">{formatCapacity(c.capacity_mib)}</Fact>
        <Fact label="Nomor seri"><span className="mono">{orNone(c.serial)}</span></Fact>
        <Fact label="Nomor part"><span className="mono">{orNone(c.part_number)}</span></Fact>
        <Fact label="Status dari BMC">{orNone(c.state_raw)}</Fact>
        <Fact label="Tidak terbaca berturut-turut">{c.missing_count} kali</Fact>
        <Fact label="Pertama terlihat">{formatTime(c.first_seen_at, tz)}</Fact>
        <Fact label="Terakhir terlihat">{formatTime(c.last_seen_at, tz)}</Fact>
        <Fact label="Alamat Redfish" wide><span className="mono">{c.resource_uri}</span></Fact>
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
    <form className="rack-tools panel-tools" role="search" aria-label={`Saring ${label}`} onSubmit={e => e.preventDefault()}>
      <Field label="Cari komponen" type="search" placeholder="Slot, model, atau nomor seri" value={search} maxLength={100} onChange={e => setSearch(e.target.value)} />
      <SelectField label="Kesehatan" value={health} onChange={e => setHealth(e.target.value)} placeholder="Semua kondisi"
        options={(['critical', 'warning', 'ok', 'unknown'] as const).filter(v => group.items.some(c => c.health === v)).map(v => ({ value: v, label: healthView(v).label }))} />
    </form>
    <div className="table-scroll"><Table aria-label={label} className="dense">
      <TableHeader><TableRow><TableHead>Komponen</TableHead>{columns.map(c => <TableHead key={c.head}>{c.head}</TableHead>)}<TableHead>Kesehatan</TableHead><TableHead>Keberadaan</TableHead><TableHead className="cell-action">Aksi</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map(c => {
        const h = healthView(c.health)
        return <TableRow key={c.id}>
          <TableCell className="wrap"><span className="mono">{c.slot_key}</span></TableCell>
          {columns.map(o => <TableCell key={o.head} className="wrap">{o.mono ? <span className="mono">{o.cell(c)}</span> : o.cell(c)}</TableCell>)}
          <TableCell><Status tone={h.tone}>{h.label}</Status></TableCell>
          <TableCell><Presence c={c} /></TableCell>
          <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Detail ${c.slot_key}`} onClick={() => setOpen(c.id)}>Detail</Button></TableCell>
        </TableRow>
      })}</TableBody>
    </Table></div>
    {rows.length === 0 && <p className="empty">Tidak ada komponen yang cocok dengan pencarian atau filter ini.</p>}
    <p className="rack-foot">{rows.length} dari {group.items.length} komponen ditampilkan</p>
    {detail && <DetailDialog c={detail} onClose={() => setOpen(null)} />}
  </Section>
}

const emptyText = (data?: ComponentGroups) => data?.completeness === 'failed' ? 'Pembacaan komponen terakhir gagal, jadi isi server belum diketahui. Lihat penyebabnya di Ikhtisar, bagian Cakupan pembacaan.'
  : data?.completeness === 'unsupported' ? 'BMC perangkat ini tidak menyediakan data komponen.' : 'Belum ada inventaris komponen dari BMC.'

/** Hardware inventory: groups on the left, one group's parts on the right. */
export function HealthComponents({ comps }: { comps: UseQueryResult<ComponentGroups> }) {
  const tz = useDisplayTimezone()
  const [params] = useSearchParams()
  const data = comps.data
  const groups = data?.groups ?? []
  const current = groups.find(g => g.category === params.get('category')) ?? groups.find(g => g.worst_health === 'critical' || g.worst_health === 'warning') ?? groups[0]
  return <QueryState query={comps} what="komponen" isEmpty={!current} emptyText={emptyText(data)}>
    {data?.completeness === 'partial' && <p className="device-notice" role="status">Inventaris terakhir hanya terbaca sebagian. Komponen yang tidak terbaca tetap ditampilkan dengan nilai terakhirnya dan tidak dianggap hilang.</p>}
    {data?.completeness === 'failed' && <p className="device-notice" role="status">Pembacaan komponen terakhir gagal. Daftar ini dari pembacaan sebelumnya.</p>}
    <div className="master-detail">
      <div>
        <nav className="master-nav" aria-label="Kategori komponen">{groups.map(g => {
          const h = healthView(g.worst_health)
          return <Link key={g.category} to={componentsLink(g.category)} replace aria-current={g === current ? 'true' : undefined}>
            <i className={h.tone} aria-hidden="true" /><span>{name(g.category)}</span><small>{g.items.length}</small><span className="sr-only">, {h.label}</span></Link>
        })}</nav>
        <p className="field-hint">Diamati {formatTime(data?.observed_at, tz)}</p>
      </div>
      {current && <GroupTable key={current.category} group={current} />}
    </div>
  </QueryState>
}
