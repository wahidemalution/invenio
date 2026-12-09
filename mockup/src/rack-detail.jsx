import { useEffect, useRef, useState } from 'react'
import { Network, Server } from 'lucide-react'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { HardwareStatus } from './device-detail'
import { devicePath, deviceState, redfishDemo } from './devices'
import { rackCapacity, rackDevices, rackLocation } from './racks'

const unit = (top, bottom) => top === bottom ? `U${top}` : `U${top}–U${bottom}`

export function RackDetail({ rack, initialSide, returnDevice }) {
  const [side, setSide] = useState(initialSide)
  const returnLink = useRef(null)
  const [id, , , used, capacity = rackCapacity] = rack
  const placements = rackDevices(rack)
  const trackedUnits = placements.reduce((total, item) => total + item.size, 0)
  const percent = Math.round(100 * used / capacity)
  const vacant = capacity - used

  useEffect(() => {
    returnLink.current?.focus()
  }, [])

  function changeSide(value) {
    setSide(value)
    history.replaceState(null, '', rackLocation(id, value, location.pathname, returnDevice))
  }

  return <div className="rack-detail">
    <dl className="rack-metrics">
      <div><dt>Kapasitas</dt><dd>{capacity} U</dd></div>
      <div><dt>Terpakai</dt><dd>{used} U <small>({percent}%)</small></dd></div>
      <div><dt>Tersedia</dt><dd>{vacant} U</dd></div>
    </dl>
    <meter className="rack-meter" aria-label="Unit rack terpakai" min={0} max={capacity} value={used} />
    <div className="rack-controls">
      <h3>Elevasi rack</h3>
      <Tabs value={side} onValueChange={changeSide}>
        <TabsList aria-label="Sisi rack"><TabsTrigger value="front">Depan</TabsTrigger><TabsTrigger value="rear">Belakang</TabsTrigger></TabsList>
      </Tabs>
    </div>
    <ol className="rack-slots" aria-label={side === 'front' ? 'Posisi perangkat dari depan' : 'Posisi perangkat dari belakang'}>
      {placements.map(({ device, top, bottom, size }) => {
        const { health, bmc, power } = deviceState(device, redfishDemo(device))
        const Icon = device.kind === 'Switch' ? Network : Server
        const params = new URLSearchParams({ rack: id, side })
        if (location.pathname.startsWith('/overview')) params.set('from', 'overview')
        return <li key={device.id} className="rack-slot">
          <span className="rack-unit mono">{unit(top, bottom)}</span>
          <a className="rack-device" href={devicePath(device.id, params)}
            ref={device.id === returnDevice ? returnLink : null}
            onClick={() => history.replaceState(null, '', rackLocation(id, side, location.pathname, device.id))}>
            <Icon aria-hidden="true" />
            <span className="rack-device-name">
              <strong className="mono">{device.name ?? device.id}</strong>
              <small>{device.model} · {size} U</small>
              {side === 'rear' && <small>{device.kind === 'Switch' ? 'Switch jaringan' : `Daya host: ${power} · BMC: ${bmc}`}</small>}
            </span>
            <HardwareStatus health={health} />
          </a>
        </li>
      })}
      {used > trackedUnits && <li className="rack-slot">
        <span className="rack-unit mono">{unit(capacity - trackedUnits, vacant + 1)}</span>
        <span className="rack-slot-summary">{used - trackedUnits} U terisi tanpa detail inventaris</span>
      </li>}
      {vacant > 0 && <li className="rack-slot">
        <span className="rack-unit mono">{unit(vacant, 1)}</span>
        <span className="rack-slot-summary">{vacant} U kosong</span>
      </li>}
    </ol>
  </div>
}
