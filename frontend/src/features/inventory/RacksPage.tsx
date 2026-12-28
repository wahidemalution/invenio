import { useState } from 'react'
import { Link } from 'react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, type PowerSummary, type Rack } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Status } from '@/components/status/Status'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { ampsFixed, ampsText, limitPercent, limitTone, loadStatus, loadStatuses, readText } from '@/features/power/power'
import { utilization } from './elevation'
import { countText, ListPage, ListTable, ListToolbar } from './ListPage'
import { RackDialog } from './RackDialog'
import { fetchAll, usePermission, useRooms, useSites } from './shared'

/** Exact numbers around a stacked bar; the bar repeats them for sighted users. Counters that do not fit the rack get no bar and no free space. */
export function RackUsage({ rack }: { rack: Pick<Rack, 'height_u' | 'used_u' | 'reserved_u'> }) {
  const u = utilization(rack)
  const sound = rack.height_u > 0 && u.used + u.reserved <= rack.height_u
  const pct = (n: number) => `${(n / rack.height_u) * 100}%`
  return <div className="occupancy">
    <div className="occupancy-line"><span><strong>{u.used} U used</strong> / {rack.height_u} U</span>{sound && <span className="muted">{u.free} U free</span>}</div>
    {sound && <span className="occupancy-bar" aria-hidden="true">{u.used > 0 && <i className="used" style={{ width: pct(u.used) }} />}{u.reserved > 0 && <i className="reserved" style={{ width: pct(u.reserved) }} />}</span>}
    <small className="muted">{u.reserved} U reserved</small>
  </div>
}

type Readings = 'hidden' | 'loading' | 'failed' | 'ready'

/** Measured ampere against the limit entered for the rack, and how many servers the value covers. */
function RackCurrentCell({ group, limit, readings }: { group?: PowerSummary['racks'][number]; limit: number | null; readings: Readings }) {
  const amps = readings === 'ready' ? group?.amps ?? null : null
  if (amps === null) return <div className="current-cell">
    {readings !== 'hidden' && <span className="muted">{readings === 'loading' ? 'Loading…' : readings === 'failed' ? 'Readings unavailable' : 'No reading'}</span>}
    <small>{limit === null ? 'No limit set' : `Limit ${ampsText(limit)}`}</small>
    {readings === 'ready' && group && <small>{readText(group)}</small>}
  </div>
  const status = loadStatus(amps, limit), tone = limitTone(amps, limit)
  return <div className="current-cell">
    <span><strong>{ampsFixed(amps)}</strong><span className="muted">{limit === null ? ' · No limit set' : ` / ${ampsText(limit)}`}</span></span>
    {limit !== null && status !== 'no-limit' && (tone
      ? <span><Status tone={tone}>{`${limitPercent(amps, limit)} · ${loadStatuses.find(s => s.value === status)?.label}`}</Status></span>
      : <small>{limitPercent(amps, limit)}</small>)}
    {group && <small>{readText(group)}</small>}
  </div>
}

export function RacksPage() {
  const perm = usePermission()
  const sites = useSites()
  const [search, setSearch] = useState('')
  const [siteId, setSiteId] = useState('')
  const [roomId, setRoomId] = useState('')
  const [archived, setArchived] = useState(false)
  const [creating, setCreating] = useState(false)
  const rooms = useRooms(siteId || undefined)
  const filters = { site_id: siteId || undefined, room_id: roomId || undefined, include_archived: archived }
  // Every rack in scope, because the API has no rack search: this page searches the complete list.
  const racks = useQuery({ queryKey: ['racks', 'list', filters], queryFn: () => fetchAll(c => api.racks(filters, c)), placeholderData: keepPreviousData })
  const all = racks.data ?? []
  const text = search.trim().toLowerCase()
  const rows = text ? all.filter(r => r.code.toLowerCase().includes(text) || r.name.toLowerCase().includes(text)) : all
  const filtered = !!(text || siteId || roomId || archived)
  const clear = () => { setSearch(''); setSiteId(''); setRoomId(''); setArchived(false) }
  // Measured current per rack, from the same readings as the overview (ADR-0014).
  const monitor = perm.can('monitoring.read')
  const power = useQuery({ queryKey: ['power', 'racks-page', siteId], queryFn: () => api.monitoringPower({ site_id: siteId || undefined }),
    enabled: monitor, refetchInterval: MONITOR_REFRESH_MS })
  const readings: Readings = !monitor ? 'hidden' : power.isPending ? 'loading' : power.isError ? 'failed' : 'ready'
  const siteCode = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const usage = new Map((power.data?.racks ?? []).map(g => [g.id, g]))
  const columns = [{ label: 'Rack' }, { label: 'Site / room' }, { label: 'Occupancy' }, { label: 'Devices', className: 'cell-num' }, { label: monitor ? 'Current / limit' : 'Current limit' }]

  return <ListPage dialogOpen={creating}>
    <div className="page-header">
      <div><h1>Racks</h1><p>Track rack space, devices, and electrical current.</p></div>
      {perm.can('inventory.write') && <Button onClick={() => setCreating(true)}>Add rack</Button>}
    </div>
    <Card className="section">
      <ListToolbar label="Search and filter racks" filtered={filtered} onClear={clear} count={racks.isSuccess && !(racks.isPlaceholderData && !rows.length) ? countText(rows.length, all.length, 'rack', 'racks') : ''}>
        <Field label="Search racks" placeholder="Search rack code or name" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
        <SelectField label="Site" value={siteId} onChange={e => { setSiteId(e.target.value); setRoomId('') }}
          placeholder="All sites" options={(sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} />
        <SelectField label="Room" value={roomId} onChange={e => setRoomId(e.target.value)}
          placeholder="All rooms" options={(rooms.data ?? []).map(r => ({ value: r.id, label: siteId ? `${r.code} · ${r.name}` : `${siteCode.has(r.site_id) ? `${siteCode.get(r.site_id)} · ` : ''}${r.code} · ${r.name}` }))} />
        <CheckField label="Show archived racks" checked={archived} onChange={e => setArchived(e.target.checked)} />
      </ListToolbar>
      <ListTable label="Racks" what="racks" className="racks-table" columns={columns} query={racks} busy={racks.isPlaceholderData} isEmpty={!rows.length} filtered={filtered} onClear={clear}
        emptyText="No racks yet." noMatchText="No racks match your filters.">
        <TableBody>{rows.map(r => <TableRow key={r.id}>
          <TableCell><Link className="row-link" to={`/infrastructure/racks/${r.id}`}><strong>{r.code}</strong>{r.name !== r.code && <small>{r.name}</small>}</Link>
            {r.status === 'archived' && <Status tone="unknown">Archived</Status>}</TableCell>
          <TableCell><div className="identity"><strong>{siteCode.has(r.site_id) ? `${siteCode.get(r.site_id)} · ${r.room_code}` : r.room_code}</strong><small>{r.room_name}</small></div></TableCell>
          <TableCell><RackUsage rack={r} /></TableCell>
          <TableCell className="cell-num">{r.device_count}</TableCell>
          <TableCell><RackCurrentCell group={usage.get(r.id)} limit={r.rated_current_a ?? null} readings={readings} /></TableCell>
        </TableRow>)}</TableBody>
      </ListTable>
    </Card>
    {creating && <RackDialog onClose={() => setCreating(false)} />}
  </ListPage>
}
