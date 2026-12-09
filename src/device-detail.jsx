import { Button } from '@/components/ui/button'
import { DataTable, Section, Status } from './dashboard'
import { deviceState, redfishDemo, redfishHealth } from './devices'

export function HardwareStatus({ health }) {
  const [tone, label] = health
  return <Status tone={tone}>{label}</Status>
}

const hardware = [
  ['RAM', 'memory', item => `${item.CapacityMiB / 1024} GiB · ${item.MemoryDeviceType}`],
  ['Power Supply (PSU)', 'powerSupplies', item => `${item.PowerCapacityWatts} W (kapasitas)`],
  ['Prosesor', 'processors', item => `${item.Model} · ${item.TotalCores} core`],
  ['Penyimpanan', 'storage', item => `${item.MediaType} · ${item.CapacityBytes / 1e9} GB`],
  ['Kipas', 'fans', item => `${item.SpeedRPM.toLocaleString('id-ID')} RPM`],
  ['Antarmuka jaringan', 'network', item => `${item.LinkStatus === 'LinkUp' ? 'Link aktif' : item.LinkStatus} · ${item.CurrentLinkSpeedMbps.toLocaleString('id-ID')} Mbps`],
]

export function DeviceDetail({ device, returnToRack }) {
  const snapshot = redfishDemo(device)
  const { health, bmc, power } = deviceState(device, snapshot)
  return <div className="device-detail">
    {returnToRack && <div><Button variant="outline" asChild><a href={returnToRack}>Kembali ke detail rack</a></Button></div>}
    <Section title="Ringkasan perangkat">
      <DataTable headers={['Atribut', 'Nilai']} rows={[
        ['Site', device.site.name + ' · ' + device.site.code],
        ['Model', device.model], ['Jenis', device.kind], ['Rack', device.rackName ?? '—'],
        ['Kesehatan saat ini', <HardwareStatus health={health} />],
        ['Koneksi BMC', bmc], ['Daya host', power],
        ['Konsumsi daya', snapshot?.powerWatts == null ? '—' : snapshot.powerWatts + ' W'],
        ['Suhu inlet', snapshot?.inletCelsius == null ? '—' : snapshot.inletCelsius + ' °C'],
        ['Snapshot Redfish demo', snapshot ? `9 Des 2026, ${snapshot.observedAt} WIB` : 'Tidak tersedia'],
      ]} />
    </Section>
    {device.alert && <Section title="Alert perangkat">
      <DataTable headers={['Alert', 'Sumber', 'Status']} rows={[[device.alert[2], device.alert[7], device.alert[6]]]} />
    </Section>}
    {!snapshot && <Section title="Inventaris Redfish">
      <p className="empty">{device.kind === 'Switch' || device.demo === false
        ? 'Belum ada sumber Redfish yang dikonfigurasi untuk perangkat ini.'
        : 'BMC tidak terjangkau. Snapshot komponen belum tersedia.'}</p>
    </Section>}
    {snapshot && <>
      {snapshot.stale && <p className="device-notice" role="status">Snapshot kedaluwarsa. Suhu inlet dan status komponen di bawah berasal dari pembacaan terakhir.</p>}
      <div className="hardware-grid">
        {hardware.map(([title, key, describe]) => <Section key={key} title={title}>
          <DataTable label={title} headers={['Komponen', 'Spesifikasi', 'Kesehatan']} rows={snapshot[key].map(item => [
            <span className="mono">{item.Name}</span>, describe(item),
            <HardwareStatus health={redfishHealth(item.Status.Health)} />
          ])} />
        </Section>)}
      </div>
    </>}
  </div>
}
