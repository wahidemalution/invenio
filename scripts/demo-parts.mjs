// Parts of the demo (ADR-0026, ADR-0027), through the public API. Every serial is invented.
const day = days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

export async function seedParts(call) {
  const post = (path, body) => call('POST', path, body)
  let sn = 1000
  const items = (prefix, slots) => slots.map(slot => ({ slot, serial_number: `DEMO-${prefix}-${sn++}` }))
  const spares = (prefix, n) => Array.from({ length: n }, () => ({ serial_number: `DEMO-${prefix}-${sn++}` }))
  const type = async (kind, manufacturer, model, more = {}) => (await post('/part-types', { kind, manufacturer, model, ...more })).id
  const memory = { type_id: await type('memory', 'Samsung', 'M393A4K40CB2', { part_number: 'M393A4K40CB2-CTD', capacity_gb: 32, speed_mts: 2666 }) }
  const disk = { type_id: await type('disk', 'Samsung', 'PM883', { part_number: 'MZ7LH960HAJR', capacity_gb: 960, media: 'ssd' }) }
  const psu = { type_id: await type('psu', 'Dell', 'EPP 750W', { power_w: 750 }) }
  await type('disk', 'Seagate', 'Exos 7E8', { part_number: 'ST4000NM000A', capacity_gb: 4000, media: 'hdd' })
  const vendor_id = (await post('/vendors', { name: 'Example Supplier', contact_name: 'Sales desk', phone: '+62 21 555 0100', email: 'sales@example.net' })).id
  await post('/vendors', { name: 'Example Trading' })
  let count = 0
  const add = async body => { const r = await post('/parts', body); count += r.items.length; return r.items }
  for (const site of (await call('GET', '/sites?limit=200')).items) {
    const servers = (await call('GET', `/devices?limit=200&category=server&site_id=${site.id}`)).items.filter(d => d.type_model.includes('R640')).slice(0, 3)
    for (const [i, d] of servers.entries()) {
      const at = { status: 'installed', device_id: d.id }
      await add({ ...memory, ...at, warranty_until: day([700, 45, -120][i]), items: items('MEM', ['DIMM_A1', 'DIMM_A2', 'DIMM_B1', 'DIMM_B2']) })
      const disks = await add({ ...disk, ...at, vendor_id, purchased_on: day(-400), warranty_until: day([700, 45, -120][i]), items: items('SSD', ['Disk.Bay.0', 'Disk.Bay.1']) })
      // The label of one PSU could not be read.
      await add({ ...psu, ...at, items: [...items('PSU', ['PSU 1']), i === 0 ? { slot: 'PSU 2' } : items('PSU', ['PSU 2'])[0]] })
      if (i === 0) await post(`/parts/${disks[1].id}/replace`, { row_version: 1, old_status: 'repair', reason: 'Predictive failure on the disk', new_part: { ...disk, serial_number: `DEMO-SSD-${sn++}`, warranty_until: day(1000) } })
    }
    await add({ ...memory, status: 'spare', site_id: site.id, items: spares('MEM', 2) })
    await add({ ...disk, status: 'spare', site_id: site.id, warranty_until: day(900), items: spares('SSD', 2) })
    await add({ ...psu, status: 'spare', site_id: site.id, items: spares('PSU', 1) })
  }
  return count
}
