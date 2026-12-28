import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { api, type Device, type DeviceMonitoring } from '@/api/client'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { connectivityView } from '@/features/bmc/bmc'
import { freshnessView, healthView, NONE } from '@/features/monitoring/monitoring'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { categoryLabel, faceLabel, unitRange } from './elevation'
import { RackMiniMap } from './RackMiniMap'
import { orNone, QueryState } from './shared'

/** Site, room, rack and units of a placed device, beside its position in the rack. */
export function PlacementFacts({ device: d }: { device: Device }) {
  const p = d.placement
  if (!p) return <p className="muted">{d.type_height_u > 0 ? 'Not installed in a rack.' : '0U and non-rack devices do not occupy rack units.'} Mounting notes: {orNone(d.mounting_note)}</p>
  return <div className="placement">
    <Facts label="Device location">
      <Fact label="Site and room">{d.site_code} / {p.room_code}</Fact>
      <Fact label="Rack"><Link className="device-link" to={`/infrastructure/racks/${p.rack_id}`}>{p.rack_code}</Link> ({p.rack_name})</Fact>
      <Fact label="Position">{unitRange(p.start_u, p.height_u)}</Fact>
      <Fact label="Face">{faceLabel[p.face]}</Fact>
    </Facts>
    <RackMiniMap placement={p} />
  </div>
}

function MonitoringPanel({ mon }: { mon: UseQueryResult<DeviceMonitoring> }) {
  const tz = useDisplayTimezone()
  const m = mon.data
  const health = healthView(m?.host.health)
  const conn = connectivityView(m?.connectivity)
  return <Section title="Monitoring" to="?tab=health" action="View health">
    <div className="section-body">
      <QueryState query={mon} what="monitoring status" isEmpty={!m?.endpoint_id} emptyText="This device has no BMC yet, so its health has not been read.">
        {m && <>
          <ul className="state-rows" aria-label="Monitoring summary">
            <li>Periodic polling<Status tone={m.monitoring_enabled ? 'healthy' : 'unknown'}>{m.monitoring_enabled ? 'Enabled' : 'Disabled'}</Status></li>
            <li>Data freshness<Status tone={freshnessView(m.host.freshness).tone}>{freshnessView(m.host.freshness).label}</Status></li>
            <li>Host health{m.host.health ? <Status tone={health.tone}>{health.label}</Status> : NONE}</li>
            <li>BMC connection{m.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</li>
          </ul>
          <p className="field-hint">Observed {formatTime(m.host.observed_at, tz)} via Redfish.</p>
        </>}
      </QueryState>
    </div>
  </Section>
}

function InterfacePanel({ deviceId }: { deviceId: string }) {
  const list = useQuery({ queryKey: ['interfaces', deviceId], queryFn: () => api.interfaces(deviceId) })
  const items = list.data?.items ?? []
  return <Section title="Network interfaces" to="?tab=interfaces" action="Manage interfaces">
    <div className="section-body">
      <QueryState query={list} what="interfaces" isEmpty={items.length === 0} emptyText="No ports recorded in inventory yet.">
        <Facts label="Interface summary">
          <Fact label="Recorded ports">{items.length}</Fact>
          <Fact label="Cabled">{items.filter(i => i.cable).length}</Fact>
          <Fact label="Enabled in inventory">{items.filter(i => i.enabled).length}</Fact>
          <Fact label="With IP addresses">{items.filter(i => i.addresses.length > 0).length}</Fact>
        </Facts>
      </QueryState>
    </div>
  </Section>
}

/** IPs recorded for the device, with or without an interface (ADR-0014). */
function AddressPanel({ deviceId }: { deviceId: string }) {
  const list = useQuery({ queryKey: ['addresses', { device_id: deviceId }], queryFn: () => api.addresses({ device_id: deviceId }) })
  const items = list.data?.items ?? []
  return <Section title="IP addresses" to={`/ipam/addresses?device_id=${deviceId}`} action="All addresses">
    <QueryState query={list} what="IP addresses" isEmpty={items.length === 0} emptyText="No IP addresses recorded for this device yet.">
      <div className="table-scroll"><Table aria-label="Device IP addresses">
        <TableHeader><TableRow><TableHead>IP</TableHead><TableHead>Network</TableHead><TableHead>Interface</TableHead></TableRow></TableHeader>
        <TableBody>{items.map(a => <TableRow key={a.id}>
          <TableCell className="mono">{a.address}{a.description && <small className="block muted">{a.description}</small>}</TableCell>
          <TableCell className="mono">{a.prefix}</TableCell>
          <TableCell>{orNone(a.interface_name)}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
    </QueryState>
  </Section>
}

export function DeviceOverview({ device: d, mon, monitored, statusPanel }: { device: Device; mon: UseQueryResult<DeviceMonitoring>; monitored: boolean; statusPanel?: ReactNode }) {
  const tz = useDisplayTimezone()
  return <div className="device-grid">
    <Section title="Device information">
      <div className="section-body">
        <Facts label="Device details">
          <Fact label="Name">{d.name}</Fact>
          <Fact label="Hostname">{d.hostname ? <span className="mono">{d.hostname}</span> : orNone(null)}</Fact>
          <Fact label="Type">{d.manufacturer_name} {d.type_model}</Fact>
          <Fact label="Serial number">{orNone(d.serial_number)}{d.serial_number && ` (${d.serial_verified ? 'verified' : 'not verified'})`}</Fact>
          <Fact label="Asset tag">{orNone(d.asset_tag)}</Fact>
          <Fact label="Category">{categoryLabel[d.category] ?? d.category}</Fact>
          <Fact label="Size">{d.type_height_u === 0 ? '0U (does not occupy rack units)' : `${d.type_height_u} U`}, {d.type_depth === 'full' ? 'full' : 'half'} depth</Fact>
          <Fact label="Owner">{orNone(d.owner_label)}</Fact>
          <Fact label="Site">{d.site_code}</Fact>
        </Facts>
        <div className="fact-divider"><Facts label="Device notes">
          <Fact label="Mounting notes" wide>{orNone(d.mounting_note)}</Fact>
          <Fact label="Notes" wide>{orNone(d.notes)}</Fact>
        </Facts></div>
        <div className="fact-divider"><Facts label="Record timestamps">
          <Fact label="Created">{formatTime(d.created_at, tz)}</Fact>
          <Fact label="Updated">{formatTime(d.updated_at, tz)}</Fact>
          {d.archived_at && <Fact label="Archived">{formatTime(d.archived_at, tz)}</Fact>}
        </Facts></div>
      </div>
    </Section>
    <div className="device-stack">
      {statusPanel}
      <Section title="Physical location" to="?tab=location" action="View history"><div className="section-body"><PlacementFacts device={d} /></div></Section>
      {monitored && <MonitoringPanel mon={mon} />}
      <AddressPanel deviceId={d.id} />
      <InterfacePanel deviceId={d.id} />
    </div>
  </div>
}
