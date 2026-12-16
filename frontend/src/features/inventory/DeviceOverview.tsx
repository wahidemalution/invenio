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
  if (!p) return <p className="muted">{d.type_height_u > 0 ? 'Belum terpasang di rack.' : 'Perangkat 0U atau non-rack tidak memakai unit rack.'} Catatan pemasangan: {orNone(d.mounting_note)}</p>
  return <div className="placement">
    <Facts label="Lokasi perangkat">
      <Fact label="Site dan ruangan">{d.site_code} / {p.room_code}</Fact>
      <Fact label="Rack"><Link className="device-link" to={`/infrastructure/racks/${p.rack_id}`}>{p.rack_code}</Link> ({p.rack_name})</Fact>
      <Fact label="Posisi">{unitRange(p.start_u, p.height_u)}</Fact>
      <Fact label="Sisi">{faceLabel[p.face]}</Fact>
    </Facts>
    <RackMiniMap placement={p} />
  </div>
}

function MonitoringPanel({ mon }: { mon: UseQueryResult<DeviceMonitoring> }) {
  const tz = useDisplayTimezone()
  const m = mon.data
  const health = healthView(m?.host.health)
  const conn = connectivityView(m?.connectivity)
  return <Section title="Pemantauan" to="?tab=health" action="Lihat kesehatan">
    <div className="section-body">
      <QueryState query={mon} what="status pemantauan" isEmpty={!m?.endpoint_id} emptyText="Perangkat ini belum punya BMC, jadi kesehatannya belum dibaca.">
        {m && <>
          <ul className="state-rows" aria-label="Ringkasan pemantauan">
            <li>Pembacaan berkala<Status tone={m.monitoring_enabled ? 'healthy' : 'unknown'}>{m.monitoring_enabled ? 'Berjalan' : 'Mati'}</Status></li>
            <li>Kesegaran data<Status tone={freshnessView(m.host.freshness).tone}>{freshnessView(m.host.freshness).label}</Status></li>
            <li>Kesehatan host{m.host.health ? <Status tone={health.tone}>{health.label}</Status> : NONE}</li>
            <li>Koneksi BMC{m.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</li>
          </ul>
          <p className="field-hint">Diamati {formatTime(m.host.observed_at, tz)} lewat Redfish.</p>
        </>}
      </QueryState>
    </div>
  </Section>
}

function InterfacePanel({ deviceId }: { deviceId: string }) {
  const list = useQuery({ queryKey: ['interfaces', deviceId], queryFn: () => api.interfaces(deviceId) })
  const items = list.data?.items ?? []
  return <Section title="Antarmuka jaringan" to="?tab=interfaces" action="Kelola antarmuka">
    <div className="section-body">
      <QueryState query={list} what="antarmuka" isEmpty={items.length === 0} emptyText="Belum ada port yang dicatat di inventaris.">
        <Facts label="Ringkasan antarmuka">
          <Fact label="Port tercatat">{items.length}</Fact>
          <Fact label="Terpasang kabel">{items.filter(i => i.cable).length}</Fact>
          <Fact label="Aktif di inventaris">{items.filter(i => i.enabled).length}</Fact>
          <Fact label="Punya alamat IP">{items.filter(i => i.addresses.length > 0).length}</Fact>
        </Facts>
      </QueryState>
    </div>
  </Section>
}

/** IPs recorded for the device, with or without an interface (ADR-0014). */
function AddressPanel({ deviceId }: { deviceId: string }) {
  const list = useQuery({ queryKey: ['addresses', { device_id: deviceId }], queryFn: () => api.addresses({ device_id: deviceId }) })
  const items = list.data?.items ?? []
  return <Section title="Alamat IP" to={`/ipam/addresses?device_id=${deviceId}`} action="Semua alamat">
    <QueryState query={list} what="alamat IP" isEmpty={items.length === 0} emptyText="Belum ada IP yang dicatat untuk perangkat ini.">
      <div className="table-scroll"><Table aria-label="Alamat IP perangkat">
        <TableHeader><TableRow><TableHead>IP</TableHead><TableHead>Jaringan</TableHead><TableHead>Antarmuka</TableHead></TableRow></TableHeader>
        <TableBody>{items.map(a => <TableRow key={a.id}>
          <TableCell className="mono">{a.address}{a.description && <small className="block muted">{a.description}</small>}</TableCell>
          <TableCell className="mono">{a.prefix}</TableCell>
          <TableCell>{orNone(a.interface_name)}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
    </QueryState>
  </Section>
}

export function DeviceOverview({ device: d, mon, monitored }: { device: Device; mon: UseQueryResult<DeviceMonitoring>; monitored: boolean }) {
  const tz = useDisplayTimezone()
  return <div className="device-grid">
    <Section title="Informasi perangkat">
      <div className="section-body">
        <Facts label="Data perangkat">
          <Fact label="Nama">{d.name}</Fact>
          <Fact label="Tipe">{d.manufacturer_name} {d.type_model}</Fact>
          <Fact label="Nomor seri">{orNone(d.serial_number)}{d.serial_number && ` (${d.serial_verified ? 'terverifikasi' : 'belum diverifikasi'})`}</Fact>
          <Fact label="Asset tag">{orNone(d.asset_tag)}</Fact>
          <Fact label="Kategori">{categoryLabel[d.category] ?? d.category}</Fact>
          <Fact label="Ukuran">{d.type_height_u === 0 ? '0U (tidak memakai unit rack)' : `${d.type_height_u} U`}, kedalaman {d.type_depth === 'full' ? 'penuh' : 'setengah'}</Fact>
          <Fact label="Pemilik">{orNone(d.owner_label)}</Fact>
          <Fact label="Site">{d.site_code}</Fact>
        </Facts>
        <div className="fact-divider"><Facts label="Catatan perangkat">
          <Fact label="Catatan pemasangan" wide>{orNone(d.mounting_note)}</Fact>
          <Fact label="Catatan" wide>{orNone(d.notes)}</Fact>
        </Facts></div>
        <div className="fact-divider"><Facts label="Waktu pencatatan">
          <Fact label="Dibuat">{formatTime(d.created_at, tz)}</Fact>
          <Fact label="Diubah">{formatTime(d.updated_at, tz)}</Fact>
          {d.archived_at && <Fact label="Diarsipkan">{formatTime(d.archived_at, tz)}</Fact>}
        </Facts></div>
      </div>
    </Section>
    <div className="device-stack">
      <Section title="Lokasi fisik" to="?tab=location" action="Lihat riwayat"><div className="section-body"><PlacementFacts device={d} /></div></Section>
      {monitored && <MonitoringPanel mon={mon} />}
      <AddressPanel deviceId={d.id} />
      <InterfacePanel deviceId={d.id} />
    </div>
  </div>
}
