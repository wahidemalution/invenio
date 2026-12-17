import { useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { api, type Rack } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { LimitNote } from '@/features/power/LimitNote'
import { ampsText, readText } from '@/features/power/power'
import { utilization } from './elevation'
import { RackDialog } from './RackDialog'
import { usePermission, useRooms, useSites } from './shared'

/** Exact numbers beside a stacked bar; the bar is decoration for sighted users and hidden from assistive tech. */
export function RackUsage({ rack }: { rack: Pick<Rack, 'height_u' | 'used_u' | 'reserved_u'> }) {
  const u = utilization(rack)
  const pct = (n: number) => `${Math.min(100, (n / rack.height_u) * 100)}%`
  return <div className="rack-usage-cell">
    <span className="usage-bar" aria-hidden="true"><i className="used" style={{ width: pct(u.used) }} /><i className="reserved" style={{ width: pct(u.reserved) }} /></span>
    <span className="usage-text">Terpakai {u.used} U · Dipesan {u.reserved} U · Bebas {u.free} U <small>dari {rack.height_u} U</small></span>
  </div>
}

export function RacksPage() {
  const perm = usePermission()
  const sites = useSites()
  const [siteId, setSiteId] = useState('')
  const [roomId, setRoomId] = useState('')
  const [archived, setArchived] = useState(false)
  const [creating, setCreating] = useState(false)
  const rooms = useRooms(siteId || undefined)
  const filters = { site_id: siteId || undefined, room_id: roomId || undefined, include_archived: archived }
  const racks = useInfiniteQuery({
    queryKey: ['racks', filters],
    queryFn: ({ pageParam }) => api.racks(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const rows = racks.data?.pages.flatMap(p => p.items) ?? []
  // Measured current per rack, from the same readings as the overview (ADR-0014).
  const monitor = perm.can('monitoring.read')
  const power = useQuery({ queryKey: ['power', 'racks-page', siteId], queryFn: () => api.monitoringPower({ site_id: siteId || undefined }),
    enabled: monitor, refetchInterval: MONITOR_REFRESH_MS })
  const siteCode = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const usage = new Map((power.data?.racks ?? []).map(g => [g.id, g]))

  let body
  if (racks.isPending) body = <p className="empty" role="status">Memuat rack…</p>
  else if (racks.isError) body = <div className="empty" role="alert">{errorText(racks.error)} <Button variant="link" onClick={() => void racks.refetch()}>Coba lagi</Button></div>
  else if (!rows.length) body = <p className="empty">Tidak ada rack yang cocok dengan filter ini.</p>
  else body = <>
    <Table aria-label="Daftar rack">
      <TableHeader><TableRow>
        <TableHead>Rack</TableHead><TableHead>Ruangan</TableHead><TableHead>Okupansi</TableHead><TableHead>Perangkat</TableHead><TableHead>Arus</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(r => <TableRow key={r.id}>
        <TableCell><Link className="row-link" to={`/infrastructure/racks/${r.id}`}><strong>{r.code}</strong><small>{r.name}</small></Link>
          {r.status === 'archived' && <Status tone="unknown">Diarsipkan</Status>}</TableCell>
        <TableCell>{siteCode.has(r.site_id) ? `${siteCode.get(r.site_id)} · ${r.room_code}` : r.room_code}<small className="block muted">{r.room_name}</small></TableCell>
        <TableCell><RackUsage rack={r} /></TableCell>
        <TableCell>{r.device_count}</TableCell>
        <TableCell className="nowrap">{(() => {
          const g = usage.get(r.id)
          return <>
            {monitor && <span className="mono">{ampsText(g?.amps)}</span>}
            <LimitNote amps={monitor ? g?.amps : null} limit={r.rated_current_a} />
            {g && <small className="block muted">{readText(g)}</small>}
          </>
        })()}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {racks.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void racks.fetchNextPage()} disabled={racks.isFetchingNextPage}>
      {racks.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak rack'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>Rack</h1><p><span>Elevasi rack depan/belakang, okupansi U, dan riwayat perpindahan.</span></p></div>
      {perm.can('inventory.write') && <Button onClick={() => setCreating(true)}>Tambah rack</Button>}
    </div>
    <Section title="Semua rack">
      <form className="filter-bar" aria-label="Filter rack" onSubmit={e => e.preventDefault()}>
        <SelectField label="Site" value={siteId} onChange={e => { setSiteId(e.target.value); setRoomId('') }}
          placeholder="Semua site" options={(sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} />
        <SelectField label="Ruangan" value={roomId} onChange={e => setRoomId(e.target.value)}
          placeholder="Semua ruangan" options={(rooms.data ?? []).map(r => ({ value: r.id, label: `${r.code} · ${r.name}` }))} />
        <div className="filter-toggles">
          <CheckField label="Tampilkan rack terarsip" checked={archived} onChange={e => setArchived(e.target.checked)} />
        </div>
      </form>
      {body}
    </Section>
    {creating && <RackDialog onClose={() => setCreating(false)} />}
  </>
}
