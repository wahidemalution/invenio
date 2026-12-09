import { rackSamples } from './data.js'
import { devices } from './devices.js'

export const racksPath = '/infrastructure/racks'
export const rackCapacity = 42
export const rackSide = value => value === 'rear' ? 'rear' : 'front'

export function rackLocation(rack, side = 'front', origin = racksPath, deviceId) {
  const params = new URLSearchParams({ rack, side })
  if (deviceId) params.set('device', deviceId)
  return origin + '#' + params
}

export function rackDevices(rack) {
  if (rack[6]) return rack[6]
  const [id, site] = rack
  const index = rackSamples.filter(item => item[1] === site).findIndex(item => item[0] === id)
  const rackCount = rackSamples.filter(item => item[1] === site).length
  let top = rackCapacity
  return devices.filter(item => item.site.id === site)
    .sort((a, b) => Number(b.kind === 'Switch') - Number(a.kind === 'Switch'))
    .filter((_, position) => position % rackCount === index)
    .map(device => {
      const size = device.model.endsWith('R740') ? 2 : 1
      const placement = { device, top, bottom: top - size + 1, size }
      top -= size
      return placement
    })
}

export function rackReturnLocation(search, deviceId, racks = rackSamples) {
  const params = new URLSearchParams(search)
  const rack = racks.find(([id]) => id === params.get('rack'))
  if (!rack || !rackDevices(rack).some(item => item.device.id === deviceId)) return null
  return rackLocation(rack[0], rackSide(params.get('side')),
    params.get('from') === 'overview' ? '/overview' : racksPath, deviceId)
}
