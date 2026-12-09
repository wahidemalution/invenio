import { useState } from 'react'
import { Box, Building2, DoorOpen, PanelsTopLeft, Pencil, Plus, Server, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DataTable, Section } from './dashboard'
import { HardwareStatus } from './device-detail'
import { devicePath, deviceState, redfishDemo } from './devices'
import { deleteBlock, inventoryError } from './inventory'

const labels = { sites: 'Site', rooms: 'Ruangan', racks: 'Rack', types: 'Tipe perangkat', devices: 'Perangkat' }
const icons = { sites: Building2, rooms: DoorOpen, racks: PanelsTopLeft, types: Box, devices: Server }
const kinds = {
  '/infrastructure/sites': ['sites', 'rooms'], '/infrastructure/racks': ['racks'],
  '/infrastructure/device-types': ['types'], '/infrastructure/devices': ['devices']
}
export const isInventoryPage = path => Object.hasOwn(kinds, path)

function InventoryForm({ kind, record, data, scope, commit, close }) {
  const [draft, setDraft] = useState(() => ({
    name: '', code: '', vendor: '', model: '', kind: 'Server', size: 1, capacity: 42,
    siteId: scope === 'all' ? '' : scope, roomId: '', rackId: '', typeId: '', ...record
  }))
  const [error, setError] = useState('')
  const update = (key, value) => setDraft(current => ({
    ...current, [key]: value, ...(key === 'siteId' && kind === 'devices' ? { rackId: '' } : {})
  }))
  const input = (key, title, options = {}) => <label>{title}<Input required value={draft[key]}
    onChange={event => update(key, event.target.value)} maxLength={80} {...options} /></label>
  const select = (key, title, options, optional = false) => <label>{title}
    <select required={!optional} value={draft[key]} onChange={event => update(key, event.target.value)}>
      <option value="">{optional ? 'Tanpa rack' : 'Pilih ' + title.toLowerCase()}</option>
      {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select>
  </label>
  const rooms = data.rooms.map(room => [room.id, data.sites.find(site => site.id === room.siteId).code + ' · ' + room.name])
  const rackOptions = data.racks.filter(rack => data.rooms.some(room => room.id === rack.roomId && room.siteId === draft.siteId))
    .map(rack => [rack.id, rack.name])
  function submit(event) {
    event.preventDefault()
    const fields = {
      sites: ['name', 'code'], rooms: ['name', 'siteId'], racks: ['name', 'roomId', 'capacity'],
      types: ['vendor', 'model', 'kind', 'size'], devices: ['name', 'siteId', 'rackId', 'typeId']
    }[kind]
    const item = { ...record, id: record?.id ?? crypto.randomUUID() }
    for (const key of fields) item[key] = ['size', 'capacity'].includes(key) ? Number(draft[key]) : draft[key].trim()
    if (fields.some(key => key !== 'rackId' && !item[key])) return setError('Lengkapi semua kolom wajib.')
    if (kind === 'racks') item.reserved = record?.reserved ?? 0
    if (kind === 'devices' && !record) item.demo = false
    if (kind === 'sites' && !record) Object.assign(item, { devices: 0, health: [0, 0, 0, 0], servers: 0, fresh: 0, power: 0, racks: 0, used: 0 })
    const message = inventoryError(data, kind, item)
    if (message) return setError(message)
    const records = record ? data[kind].map(entry => entry.id === item.id ? item : entry) : [...data[kind], item]
    setError(commit({ ...data, [kind]: records }, record ? 'Perubahan disimpan.' : labels[kind] + ' ditambahkan.'))
  }
  return <form className="inventory-form" onSubmit={submit}>
    {kind !== 'types' && input('name', kind === 'devices' ? 'Nama perangkat / hostname' : 'Nama ' + labels[kind].toLowerCase())}
    {kind === 'sites' && input('code', 'Kode site')}
    {['rooms', 'devices'].includes(kind) && select('siteId', 'Site', data.sites.map(site => [site.id, site.code + ' · ' + site.name]))}
    {kind === 'racks' && <>
      {select('roomId', 'Ruangan', rooms)}
      {input('capacity', 'Kapasitas (U)', { type: 'number', min: 1, max: 60 })}
    </>}
    {kind === 'types' && <>
      {input('vendor', 'Vendor')}{input('model', 'Model')}
      {select('kind', 'Kategori', ['Server', 'Switch', 'Router', 'PDU', 'Lainnya'].map(value => [value, value]))}
      {input('size', 'Tinggi (U)', { type: 'number', min: 1, max: 60 })}
    </>}
    {kind === 'devices' && <>
      {select('typeId', 'Tipe perangkat', data.types.map(type => [type.id, type.vendor + ' ' + type.model]))}
      {select('rackId', 'Rack', rackOptions, true)}
    </>}
    {error && <p className="inventory-error" role="alert">{error}</p>}
    <div className="inventory-buttons"><Button type="button" variant="outline" onClick={close}>Batal</Button>
      <Button type="submit">Simpan</Button></div>
  </form>
}

function InventoryDialog({ action, data, scope, commit, close }) {
  const [error, setError] = useState('')
  const { kind, mode, record } = action
  const title = { add: 'Tambah', edit: 'Edit', delete: 'Hapus' }[mode] + ' ' + labels[kind].toLowerCase()
  const block = mode === 'delete' ? deleteBlock(data, kind, record.id) : ''
  return <Dialog open onOpenChange={value => { if (!value) close() }}>
    <DialogContent className="overlay">
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>
        {mode === 'delete' ? block || ('Hapus ' + (record.name ?? record.model) + ' dari inventaris browser ini?') : 'Perubahan disimpan di browser ini.'}
      </DialogDescription></DialogHeader>
      {mode === 'delete' ? <>
        {error && <p role="alert" className="inventory-error">{error}</p>}
        <div className="inventory-buttons"><Button variant="outline" onClick={close}>Batal</Button>
          {!block && <Button variant="destructive" onClick={() => setError(commit({
            ...data, [kind]: data[kind].filter(item => item.id !== record.id)
          }, labels[kind] + ' dihapus.'))}>Hapus</Button>}
        </div>
      </> : <InventoryForm {...{ kind, record, data, scope, commit, close }} />}
    </DialogContent>
  </Dialog>
}

export function InventoryPanel({ path, data, view, scope, save, onRack }) {
  const [action, setAction] = useState(null)
  const inScope = site => scope === 'all' || scope === site
  const siteCode = id => data.sites.find(site => site.id === id)?.code
  const close = () => setAction(null)
  function commit(next, message) {
    const error = save(next, message)
    if (!error) close()
    return error
  }
  function actions(kind, record) {
    const name = record.name ?? record.model
    return <div className="inventory-buttons">
      <Button variant="ghost" size="icon-sm" title="Edit" aria-label={'Edit ' + name}
        onClick={() => setAction({ mode: 'edit', kind, record })}><Pencil /></Button>
      <Button className="inventory-delete" variant="ghost" size="icon-sm" title="Hapus" aria-label={'Hapus ' + name}
        onClick={() => setAction({ mode: 'delete', kind, record })}><Trash2 /></Button>
    </div>
  }
  const tables = {
    sites: [['Kode', 'Site', 'Ruangan', 'Rack'], data.sites.filter(site => inScope(site.id)).map(site => {
      const rooms = data.rooms.filter(room => room.siteId === site.id)
      return [site, site.code, site.name, rooms.length, data.racks.filter(rack => rooms.some(room => room.id === rack.roomId)).length]
    })],
    rooms: [['Ruangan', 'Site', 'Rack'], data.rooms.filter(room => inScope(room.siteId)).map(room =>
      [room, room.name, siteCode(room.siteId), data.racks.filter(rack => rack.roomId === room.id).length])],
    racks: [['Rack', 'Site', 'Ruangan', 'Terpasang', 'Okupansi'], view.racks.filter(rack => inScope(rack[1]))
      .map(([id, site, room, used, capacity, name]) => [data.racks.find(rack => rack.id === id),
        <button className="text-link device-link mono" onClick={() => onRack(id)}>{name}</button>,
        siteCode(site), room, used + '/' + capacity + ' U', Math.round(100 * used / capacity) + '%'])],
    types: [['Vendor', 'Model', 'Tipe', 'Tinggi'], data.types.map(type => [type, type.vendor, type.model, type.kind, type.size + ' U'])],
    devices: [['Perangkat', 'Tipe', 'Site', 'Rack', 'Kesehatan', 'BMC', 'Daya host'], view.devices.filter(device => inScope(device.siteId)).map(device => {
      const { health, bmc, power } = deviceState(device, redfishDemo(device))
      return [data.devices.find(item => item.id === device.id),
        <a className="text-link device-link mono" href={devicePath(device.id)}>{device.name}</a>,
        device.model, device.site.code, data.racks.find(rack => rack.id === device.rackId)?.name ?? '—',
        <HardwareStatus health={health} />, bmc, power]
    })]
  }
  return <div className="inventory-panels">
    {kinds[path].map(kind => {
      const [headers, rows] = tables[kind]
      const Icon = icons[kind]
      return <Section key={kind} title={<span className="inventory-title"><Icon aria-hidden="true" />{labels[kind]}</span>}
        headerAction={<Button onClick={() => setAction({ mode: 'add', kind })}><Plus />Tambah {labels[kind].toLowerCase()}</Button>}>
        <DataTable label={labels[kind]} headers={[...headers, 'Aksi']} empty="Belum ada entri dalam cakupan ini."
          rows={rows.map(([record, ...cells]) => [...cells, actions(kind, record)])} />
      </Section>
    })}
    {action && <InventoryDialog {...{ action, data, scope, commit, close }} />}
  </div>
}
