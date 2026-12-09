import { alerts, sites } from './data.js'

export const devicesPath = '/infrastructure/devices'
export function devicePath(id, params = {}) {
  const query = new URLSearchParams(params)
  const existing = devices.some(device => device.id === id)
  if (!existing) query.set('device', id)
  return devicesPath + (existing ? '/' + id : '') + (query.size ? '?' + query : '')
}
export const devices = sites.flatMap(site => [
  { id: site.id + '-srv-009', site, model: 'Dell PowerEdge R640', kind: 'Server' },
  ...alerts.filter(alert => alert[4] === site.id).map(alert => ({
    id: alert[3], site, model: 'Dell PowerEdge R740', kind: 'Server', alert
  })),
  { id: site.id + '-sw-001', site, model: 'Switch akses', kind: 'Switch' }
])

export function redfishDemo(device) {
  if (device.demo === false) return null
  const issue = device.alert?.[0]
  if (device.kind === 'Switch' || issue === 'a2') return null
  const status = (Health = 'OK', State = 'Enabled') => ({ Health, State })
  const component = (id, detail, health) => ({ Id: id, Name: id, ...detail, Status: status(health) })
  const stale = ['a4', 'a10'].includes(issue)
  const powerStale = stale || ['a8', 'a11'].includes(issue)
  return {
    observedAt: stale ? device.alert[5] : '09.42',
    stale,
    system: {
      PowerState: 'On',
      Status: status(device.alert && !stale ? (device.alert[1] === 'Kritis' ? 'Critical' : 'Warning') : 'OK'),
    },
    powerWatts: powerStale ? null : (issue === 'a1' ? 208 : 165),
    inletCelsius: issue === 'a3' ? 34 : 24,
    memory: ['A1', 'A2', 'B1', 'B2'].map(slot => component('DIMM ' + slot, {
      CapacityMiB: 32768, MemoryDeviceType: 'DDR4'
    }, issue === 'a5' && slot === 'A2' ? 'Critical' : 'OK')),
    powerSupplies: [1, 2].map(slot => component('PSU ' + slot, {
      PowerCapacityWatts: 750
    }, issue === 'a1' && slot === 2 ? 'Critical' : 'OK')),
    processors: [1, 2].map(slot => component('CPU ' + slot, {
      Model: 'Intel Xeon Gold 6130', TotalCores: 16
    })),
    storage: [1, 2].map(slot => component('Disk ' + slot, { MediaType: 'SSD', CapacityBytes: 480e9 },
      slot === 2 && ['a6', 'a7'].includes(issue) ? 'Warning' : 'OK')),
    fans: [1, 2, 3, 4].map(slot => component('Fan ' + slot, {
      SpeedRPM: issue === 'a9' && slot === 4 ? 3100 : 6200
    }, issue === 'a9' && slot === 4 ? 'Warning' : 'OK')),
    network: [component('NIC 1', { LinkStatus: 'LinkUp', CurrentLinkSpeedMbps: issue === 'a12' ? 1000 : 10000 },
      issue === 'a12' ? 'Warning' : 'OK')]
  }
}

export function redfishHealth(health) {
  return {
    OK: ['healthy', 'Sehat'],
    Warning: ['warning', 'Peringatan'],
    Critical: ['critical', 'Kritis']
  }[health] ?? ['unknown', 'Tidak diketahui']
}

export function deviceState(device, snapshot) {
  return {
    health: redfishHealth(snapshot?.stale ? undefined : snapshot?.system.Status.Health),
    bmc: device.kind === 'Switch' || device.demo === false ? '—' : !snapshot ? 'Tidak terjangkau' : snapshot.stale ? 'Kedaluwarsa' : 'Terjangkau',
    power: !snapshot || snapshot.stale ? '—' : ({ On: 'Menyala', Off: 'Mati' }[snapshot.system.PowerState] ?? '—')
  }
}
