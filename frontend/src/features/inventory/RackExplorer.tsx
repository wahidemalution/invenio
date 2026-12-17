import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Maximize2, Minimize2, X } from 'lucide-react'
import { api, type ElevationPlacement, type HealthRow, type RackElevation } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Status } from '@/components/status/Status'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { freshnessView, healthView, MONITOR_REFRESH_MS, NONE } from '@/features/monitoring/monitoring'
import { ampsText, wattsText } from '@/features/power/power'
import { useRackPower } from '@/features/power/useRackPower'
import { useWidth } from '@/lib/useWidth'
import { categoryLabel, faceLabel, lifecycleLabel, onLane, ROW_COMPACT, ROW_EXPANDED, unitRange, type Lane } from './elevation'
import { MoveLoader } from './PlaceDeviceDialog'
import { RackElevationSvg } from './RackElevationSvg'
import { fetchAll, LifecycleStatus, orNone, usePermission } from './shared'

type View = 'front' | 'rear' | 'both'
const viewLabel: Record<View, string> = { front: 'Front', rear: 'Rear', both: 'Both' }

function Face({ data, lane, caption, rowHeight, selectedId, onSelect }: {
  data: RackElevation; lane: Lane; caption: boolean; rowHeight: number; selectedId: string | null; onSelect: (p: ElevationPlacement) => void
}) {
  const { wrap, width } = useWidth()
  return <figure className="elev-figure" ref={wrap}>
    {caption && <figcaption>{viewLabel[lane]}</figcaption>}
    <RackElevationSvg rack={data.rack} placements={data.placements} reservations={data.reservations} lane={lane} onSelect={onSelect} selectedId={selectedId} width={width} rowHeight={rowHeight} />
  </figure>
}

/** Health as the BMC reported it. A stale or missing reading says so instead of showing an old colour. */
function Health({ row }: { row: HealthRow | undefined }) {
  if (!row) return <span className="muted">Not monitored</span>
  const v = row.freshness === 'fresh' ? healthView(row.worst_component_health ?? row.health) : freshnessView(row.freshness)
  return <Status tone={v.tone}>{v.label}</Status>
}

/** Measured current above, power below. One dash when the server reports neither. */
function Load({ power }: { power: { watts: number | null; amps: number | null } | undefined }) {
  if (!power || (power.amps === null && power.watts === null)) return NONE
  return <>{ampsText(power.amps)}<small className="block muted">{wattsText(power.watts)}</small></>
}

function DetailPanel({ item, health, monitored, canWrite, onMove, onClose }: {
  item: ElevationPlacement; health: HealthRow | undefined; monitored: boolean; canWrite: boolean; onMove: () => void; onClose: () => void
}) {
  return <section className="rack-panel" aria-labelledby="rack-selected">
    <div className="rack-panel-head">
      <h2 id="rack-selected">{item.device_name}</h2>
      <Button variant="ghost" size="icon" className="icon-small" aria-label="Close summary" title="Close summary" onClick={onClose}><X /></Button>
    </div>
    <dl className="facts rack-facts">
      <div><dt>Type</dt><dd>{item.manufacturer_name} {item.type_model}</dd></div>
      <div><dt>Position</dt><dd>{unitRange(item.start_u, item.height_u)}</dd></div>
      <div><dt>Face</dt><dd>{faceLabel[item.face]}</dd></div>
      <div><dt>Asset tag</dt><dd>{orNone(item.asset_tag)}</dd></div>
      {monitored && <div><dt>Health</dt><dd><Health row={health} /></dd></div>}
    </dl>
    <div className="form-actions rack-panel-actions">
      <Button size="sm" asChild><Link to={`/infrastructure/devices/${item.device_id}`}>View device details</Link></Button>
      {canWrite && <Button size="sm" variant="outline" onClick={onMove}>Move device</Button>}
    </div>
  </section>
}

/** Elevation and device list side by side, sharing one selection. */
export function RackExplorer({ data, canWrite }: { data: RackElevation; canWrite: boolean }) {
  const { rack, placements, non_rack_devices: nonRack } = data
  const [view, setView] = useState<View>('front')
  const [expanded, setExpanded] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [lifecycle, setLifecycle] = useState('')
  const [notice, setNotice] = useState('')
  const [moving, setMoving] = useState<string | null>(null)
  const rows = useRef<HTMLTableSectionElement>(null)
  const monitored = usePermission().can('monitoring.read', rack.site_id)
  const health = useQuery({ queryKey: ['monitoring-health', 'all', rack.site_id], queryFn: () => fetchAll(c => api.monitoringHealth({ site_id: rack.site_id }, c)), enabled: monitored, refetchInterval: MONITOR_REFRESH_MS })
  const power = useRackPower(rack, monitored)
  const powerOf = (id: string) => power.data?.devices.find(d => d.device_id === id)
  const healthOf = (id: string) => health.data?.find(h => h.device_id === id)

  // Top of the rack first, whichever way its units are numbered.
  const sorted = placements.toSorted((a, b) => (rack.numbering === 'bottom_up' ? b.start_u - a.start_u : a.start_u - b.start_u) || a.device_name.localeCompare(b.device_name))
  const term = search.trim().toLowerCase()
  const matches = (p: ElevationPlacement) => (!lifecycle || p.lifecycle === lifecycle)
    && [p.device_name, p.manufacturer_name, p.type_model, categoryLabel[p.category] ?? p.category, p.asset_tag ?? '', unitRange(p.start_u, p.height_u)].join(' ').toLowerCase().includes(term)
  const visible = sorted.filter(matches)
  const selected = placements.find(p => p.device_id === selectedId)
  const states = [...new Set(placements.map(p => p.lifecycle))]

  useEffect(() => {
    if (selectedId) rows.current?.querySelector('[data-selected]')?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedId])

  function pickBlock(p: ElevationPlacement) {
    setSelectedId(p.device_id)
    const hidden = !matches(p)
    if (hidden) { setSearch(''); setLifecycle('') }
    setNotice(hidden ? `Search and filters cleared to show ${p.device_name}.` : '')
  }
  function pickRow(p: ElevationPlacement) {
    setSelectedId(p.device_id)
    const hidden = view !== 'both' && !onLane(p.face, view)
    if (hidden) setView(p.face as Lane)
    setNotice(hidden ? `Switched to the ${viewLabel[p.face as Lane].toLowerCase()} elevation where ${p.device_name} is installed.` : '')
  }

  return <div className={view === 'both' ? 'rack-split rack-split-both' : 'rack-split'}>
    <Card className="section">
      <div className="rack-panel-head">
        <h2>Rack elevation</h2>
        <Button variant="ghost" size="icon" className="icon-small" aria-label={expanded ? 'Shrink elevation' : 'Enlarge elevation'} title={expanded ? 'Shrink elevation' : 'Enlarge elevation'}
          onClick={() => setExpanded(e => !e)}>{expanded ? <Minimize2 /> : <Maximize2 />}</Button>
      </div>
      <div className="rack-panel-body">
        <div role="group" aria-label="Rack face" className="segmented">
          {(Object.keys(viewLabel) as View[]).map(v => <button type="button" key={v} aria-pressed={view === v} onClick={() => { setView(v); setNotice('') }}>{viewLabel[v]}</button>)}
        </div>
        <div className={view === 'both' ? 'elev-grid elev-grid-both' : 'elev-grid'}>
          {(view === 'both' ? ['front', 'rear'] as const : [view] as const).map(lane => <Face key={lane} data={data} lane={lane} caption={view === 'both'}
            rowHeight={expanded ? ROW_EXPANDED : ROW_COMPACT} selectedId={selectedId} onSelect={pickBlock} />)}
        </div>
        <ul className="elev-legend" aria-label="Elevation legend">
          <li><i className="sw sw-device" />Occupied</li><li><i className="sw sw-free" />Free</li><li><i className="sw sw-reserved" />Reserved</li><li><i className="sw sw-ghost" />Occupied on opposite face</li>
        </ul>
        <p className="field-hint">Rack units are numbered from the {rack.numbering === 'bottom_up' ? 'bottom' : 'top'}.</p>
      </div>
    </Card>
    <div className="rack-side">
      <p className="rack-notice" role="status" hidden={!notice}>{notice}</p>
      <Card className="section">
        <div className="rack-panel-head"><h2>Devices <small>{placements.length}</small></h2></div>
        {placements.length === 0 ? <p className="empty">No devices in this rack yet.</p> : <>
          <form className="rack-tools" role="search" aria-label="Search devices in rack" onSubmit={e => e.preventDefault()}>
            <Field label="Search devices" type="search" placeholder="Name, type, asset tag, or position" value={search} maxLength={100} onChange={e => { setSearch(e.target.value); setNotice('') }} />
            <SelectField label="Status" value={lifecycle} onChange={e => { setLifecycle(e.target.value); setNotice('') }} placeholder="All statuses"
              options={Object.entries(lifecycleLabel).filter(([v]) => states.includes(v as ElevationPlacement['lifecycle'])).map(([value, label]) => ({ value, label }))} />
          </form>
          <div className="table-scroll"><Table aria-label="Devices in rack" className="rack-devices">
            <TableHeader><TableRow><TableHead>Device</TableHead><TableHead>Position</TableHead><TableHead>Status</TableHead>{monitored && <><TableHead>Load</TableHead><TableHead>Health</TableHead></>}</TableRow></TableHeader>
            <TableBody ref={rows}>{visible.map(p => <TableRow key={p.placement_id} data-selected={p.device_id === selectedId ? true : undefined} onClick={() => pickRow(p)}>
              <TableCell><Link className="device-link" to={`/infrastructure/devices/${p.device_id}`} onClick={e => e.stopPropagation()}>{p.device_name}</Link>
                <small className="block muted">{categoryLabel[p.category] ?? p.category} · {p.manufacturer_name} {p.type_model}</small></TableCell>
              <TableCell><button type="button" className="unit-button" aria-pressed={p.device_id === selectedId} aria-label={`Highlight ${p.device_name} in elevation, ${unitRange(p.start_u, p.height_u)}`}
                onClick={e => { e.stopPropagation(); pickRow(p) }}>{unitRange(p.start_u, p.height_u)}</button>
                {p.face !== 'full' && <small className="block muted">{faceLabel[p.face]}</small>}</TableCell>
              <TableCell><LifecycleStatus value={p.lifecycle} /></TableCell>
              {monitored && <TableCell className="nowrap"><Load power={powerOf(p.device_id)} /></TableCell>}
              {monitored && <TableCell>{health.isPending ? <span className="muted">Loading…</span> : health.isError ? <span className="muted">Could not be loaded</span> : <Health row={healthOf(p.device_id)} />}</TableCell>}
            </TableRow>)}</TableBody>
          </Table></div>
          {visible.length === 0 && <p className="empty">No devices match your search or filters.</p>}
        </>}
        <p className="rack-foot"><span>{visible.length} of {placements.length} {placements.length === 1 ? 'device' : 'devices'} shown</span><span>{nonRack.length} non-rack {nonRack.length === 1 ? 'device' : 'devices'}</span></p>
      </Card>
      {selected && <Card className="section rack-selected"><DetailPanel item={selected} health={healthOf(selected.device_id)} monitored={monitored && health.isSuccess} canWrite={canWrite}
        onMove={() => setMoving(selected.device_id)} onClose={() => { setSelectedId(null); setNotice('') }} /></Card>}
      {nonRack.length > 0 && <Card className="section">
        <div className="rack-panel-head"><h2>Non-rack and 0U <small>{nonRack.length}</small></h2></div>
        <p className="field-hint rack-panel-note">Devices at this site that do not occupy rack units and have mounting notes.</p>
        <ul className="plain-list section-body" aria-label="Non-rack devices">{nonRack.map(d => <li key={d.device_id}>
          <Link className="row-link" to={`/infrastructure/devices/${d.device_id}`}><strong>{d.device_name}</strong>
            <small>{d.manufacturer_name} {d.type_model} · {lifecycleLabel[d.lifecycle] ?? d.lifecycle}</small></Link>
          <span className="muted">{orNone(d.mounting_note)}</span>
        </li>)}</ul>
      </Card>}
    </div>
    {moving && <MoveLoader deviceId={moving} onClose={() => setMoving(null)} />}
  </div>
}
