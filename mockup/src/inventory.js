import { sites, rackSamples } from './data.js'
import { devices } from './devices.js'
import { rackDevices } from './racks.js'

const storageKey = 'nusaops-inventory-v1'
const assignments = rackSamples.flatMap(rack => rackDevices(rack).map(({ device, size }) => ({
  id: device.id, rackId: rack[0], size
})))

export const inventorySeed = {
  sites,
  rooms: [...new Set(rackSamples.map(([, site, room]) => site + ':' + room))].map(id => {
    const [siteId, name] = id.split(':')
    return { id, siteId, name }
  }),
  racks: rackSamples.map(([id, siteId, room, used]) => ({
    id, name: id, roomId: siteId + ':' + room, capacity: 42,
    reserved: used - assignments.filter(item => item.rackId === id).reduce((sum, item) => sum + item.size, 0)
  })),
  types: [
    { id: 'r640', vendor: 'Dell', model: 'PowerEdge R640', kind: 'Server', size: 1 },
    { id: 'r740', vendor: 'Dell', model: 'PowerEdge R740', kind: 'Server', size: 2 },
    { id: 'switch', vendor: 'Generic', model: 'Switch akses 48 port', kind: 'Switch', size: 1 }
  ],
  devices: devices.map(device => ({
    id: device.id, name: device.id, siteId: device.site.id, rackId: assignments.find(item => item.id === device.id)?.rackId ?? '',
    typeId: device.kind === 'Switch' ? 'switch' : device.model.endsWith('R740') ? 'r740' : 'r640',
    demo: true, alert: device.alert
  }))
}

export function readInventory() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey))
    if (stored && Object.keys(inventorySeed).every(key => Array.isArray(stored[key]))) return stored
  } catch {
    // Use the demo inventory when local storage cannot be read.
  }
  return inventorySeed
}

export function writeInventory(data) {
  localStorage.setItem(storageKey, JSON.stringify(data))
}

export function inventoryView(data) {
  const byId = (kind, id) => data[kind].find(item => item.id === id)
  const devices = data.devices.map(item => {
    const type = byId('types', item.typeId)
    return { ...item, site: byId('sites', item.siteId), kind: type.kind, size: type.size, rackName: byId('racks', item.rackId)?.name,
      model: type.vendor + ' ' + type.model }
  })
  const racks = data.racks.map(rack => {
    const room = byId('rooms', rack.roomId)
    let top = rack.capacity
    const placements = devices.filter(device => device.rackId === rack.id)
      .sort((a, b) => Number(b.kind === 'Switch') - Number(a.kind === 'Switch')).map(device => {
      const bottom = top - device.size + 1
      const placement = { device, top, bottom, size: device.size }
      top = bottom - 1
      return placement
    })
    return [rack.id, room.siteId, room.name, rack.capacity - top + rack.reserved, rack.capacity, rack.name, placements]
  })
  return { devices, racks }
}

export function deleteBlock(data, kind, id) {
  if (kind === 'sites' && (data.rooms.some(room => room.siteId === id) || data.devices.some(device => device.siteId === id))) {
    return 'Pindahkan atau hapus ruangan dan perangkat di site ini terlebih dahulu.'
  }
  if (kind === 'rooms' && data.racks.some(rack => rack.roomId === id)) return 'Pindahkan atau hapus rack di ruangan ini terlebih dahulu.'
  if (kind === 'racks' && data.devices.some(device => device.rackId === id)) return 'Pindahkan perangkat dari rack ini terlebih dahulu.'
  if (kind === 'types' && data.devices.some(device => device.typeId === id)) return 'Ubah tipe perangkat yang masih menggunakan tipe ini terlebih dahulu.'
  return ''
}

export function inventoryError(data, kind, item) {
  const other = data[kind].filter(entry => entry.id !== item.id)
  const normalize = text => text.toLowerCase()
  const same = (entry, key) => normalize(entry[key]) === normalize(item[key])
  const duplicate = kind === 'sites' ? other.some(entry => same(entry, 'code')) :
    kind === 'rooms' ? other.some(entry => entry.siteId === item.siteId && same(entry, 'name')) :
    kind === 'types' ? other.some(entry => same(entry, 'vendor') && same(entry, 'model')) :
    other.some(entry => same(entry, 'name'))
  if (duplicate) return 'Kode atau nama tersebut sudah digunakan.'
  const next = { ...data, [kind]: [...other, item] }
  for (const device of next.devices.filter(entry => entry.rackId)) {
    const rack = next.racks.find(entry => entry.id === device.rackId)
    if (next.rooms.find(room => room.id === rack.roomId).siteId !== device.siteId) {
      return 'Site perangkat harus sama dengan site rack. Pindahkan perangkat terlebih dahulu.'
    }
  }
  if (inventoryView(next).racks.some(([, , , used, capacity]) => used > capacity)) {
    return 'Kapasitas rack tidak mencukupi untuk perangkat yang terpasang.'
  }
  return ''
}
