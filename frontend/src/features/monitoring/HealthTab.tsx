import { Link, useSearchParams } from 'react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import type { ComponentGroups, Device, DeviceMonitoring } from '@/api/client'
import { QueryState } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { HealthComponents } from './HealthComponents'
import { HealthEvents } from './HealthEvents'
import { HealthSensors } from './HealthSensors'
import { HealthSummary } from './HealthSummary'

const views = { summary: 'Ikhtisar', sensors: 'Sensor & tren', components: 'Komponen', events: 'Event & riwayat' }
type View = keyof typeof views

/** Device → Kesehatan. The view is part of the address, so it can be linked and survives a reload. */
export function HealthTab({ device, mon, comps }: { device: Device; mon: UseQueryResult<DeviceMonitoring>; comps: UseQueryResult<ComponentGroups> }) {
  const tz = useDisplayTimezone()
  const [params, setParams] = useSearchParams()
  const asked = params.get('view') ?? ''
  const view = (Object.hasOwn(views, asked) ? asked : 'summary') as View
  const m = mon.data
  return <QueryState query={mon} what="status pemantauan" isEmpty={false} emptyText="">
    {m && !m.endpoint_id && <p className="empty">Perangkat ini belum dipantau karena belum punya BMC. <Link className="device-link" to="?tab=bmc">Daftarkan di tab BMC</Link></p>}
    {m?.endpoint_id && <div className="device-stack">
      <div className="health-bar">
        <div role="group" aria-label="Bagian kesehatan" className="segmented">
          {(Object.keys(views) as View[]).map(v => <button type="button" key={v} aria-pressed={view === v}
            onClick={() => setParams(v === 'summary' ? { tab: 'health' } : { tab: 'health', view: v }, { replace: true })}>{views[v]}</button>)}
        </div>
        <span className="field-hint">Diperbarui setiap 15 detik</span>
      </div>
      {!m.monitoring_enabled && <p className="device-notice">Perangkat ini belum dipantau. <Link className="device-link" to="?tab=bmc">Mulai pemantauan di tab BMC</Link></p>}
      {m.paused_until && <p className="device-notice" role="status">Pemantauan dijeda hingga {formatTime(m.paused_until, tz)}.</p>}
      {m.host.freshness === 'stale' && <p className="device-notice" role="status">Data basi. Nilai di bawah berasal dari pembacaan terakhir pada {formatTime(m.host.observed_at, tz)}.</p>}
      {view === 'summary' && <HealthSummary m={m} comps={comps} />}
      {view === 'sensors' && <HealthSensors deviceId={device.id} readings={m.readings} />}
      {view === 'components' && <HealthComponents comps={comps} />}
      {view === 'events' && <HealthEvents deviceId={device.id} log={m.groups.find(g => g.group === 'events')} />}
    </div>}
  </QueryState>
}
