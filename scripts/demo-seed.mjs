// Fills the demo stack through the public API, so validation, permissions and
// audit apply as for a person. All names and serials are synthetic. Hardware
// readings are not written here: they come from polling the mock BMCs.
const { ORIGIN, DEMO_USER, DEMO_PASSWORD, PINS } = process.env
const pins = Object.fromEntries(PINS.split(',').filter(Boolean).map(kv => kv.split('=')))
let cookie = ''
let csrf = ''

async function call(method, path, body) {
  const res = await fetch('http://api:8080/api/v1' + path, {
    method, headers: { Origin: ORIGIN, Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0])
  if (set.length) cookie = set.join('; ')
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`)
  return text ? JSON.parse(text) : {}
}
const post = (path, body) => call('POST', path, body)
async function login(password) {
  cookie = ''; csrf = ''
  await post('/auth/login', { username: DEMO_USER, password })
  const me = await call('GET', '/auth/me')
  csrf = me.csrf_token
  return me
}

const me = await login('FAKE_PASSWORD_demo_0')
await post('/auth/password', { current_password: 'FAKE_PASSWORD_demo_0', new_password: DEMO_PASSWORD })
await login(DEMO_PASSWORD)
for (const role_key of ['inventory_admin', 'noc_operator']) await post(`/users/${me.user.id}/grants`, { role_key })
await login(DEMO_PASSWORD)

const eth = (n, kind, speed_mbps) => Array.from({ length: n }, (_, i) => ({ name: `eth${i}`, kind, speed_mbps }))
const ports = (n, kind, speed_mbps) => Array.from({ length: n }, (_, i) => ({ name: `port${i + 1}`, kind, speed_mbps }))
const bmcPort = { name: 'bmc', kind: 'bmc', speed_mbps: 1000 }
const type = async (model, category, height_u, interface_templates, depth = 'full') =>
  (await post('/device-types', { manufacturer: 'Contoh', model, category, height_u, depth, interface_templates })).id
const types = {
  srv1: await type('Server 1U', 'server', 1, [...eth(2, 'sfp28', 25000), bmcPort]),
  srv2: await type('Server 2U', 'server', 2, [...eth(2, 'sfp28', 25000), bmcPort]),
  sw: await type('Switch 24 port', 'switch', 1, ports(24, 'sfp28', 25000), 'half'),
  mgmt: await type('Switch manajemen 24 port', 'switch', 1, ports(24, 'rj45', 1000), 'half'),
  sto: await type('Storage 4U', 'storage', 4, eth(2, 'sfp28', 25000)),
  pdu: await type('PDU 1U', 'pdu', 1, [])
}

await post('/ipam/prefixes', { network: '10.20.0.0/16', role: 'Internal', description: 'Blok internal semua site' })

// [name, type, start U, lifecycle, synthetic BMC host number and serial]
const plan = [
  { code: 'JKT1', name: 'DC Jakarta (demo)', room: 'Ruang Server A', net: 10, racks: [
    { code: 'A01', devices: [
      ['jkt-pdu-01', 'pdu', 1, 'active'], ['jkt-sto-01', 'sto', 3, 'active'],
      ['jkt-app-01', 'srv1', 10, 'active', 11, 'SYNTH-0001'], ['jkt-app-02', 'srv1', 11, 'active'], ['jkt-app-03', 'srv1', 12, 'maintenance'],
      ['jkt-db-01', 'srv2', 15, 'active', 12, 'SYNTH8A'], ['jkt-db-02', 'srv2', 17, 'active', 13, 'SYNTH9A'],
      ['jkt-mgmt-01', 'mgmt', 42, 'active'], ['jkt-sw-01', 'sw', 42, 'active']
    ] },
    { code: 'A02', devices: [
      ['jkt-pdu-02', 'pdu', 1, 'active'], ['jkt-web-01', 'srv1', 10, 'active'], ['jkt-web-02', 'srv1', 11, 'active'],
      ['jkt-vm-01', 'srv2', 14, 'active'], ['jkt-vm-02', 'srv2', 16, 'planned'], ['jkt-sw-02', 'sw', 42, 'active']
    ] }
  ] },
  { code: 'SBY1', name: 'DC Surabaya (demo)', room: 'Ruang Server', net: 20, racks: [
    { code: 'B01', devices: [
      ['sby-pdu-01', 'pdu', 1, 'active'], ['sby-app-01', 'srv1', 10, 'active'], ['sby-app-02', 'srv1', 11, 'active'],
      ['sby-bak-01', 'sto', 20, 'active'], ['sby-sw-01', 'sw', 42, 'active']
    ] }
  ] }
]

let serial = 1000
const siteIds = {}
for (const s of plan) {
  const site = await post('/sites', { code: s.code, name: s.name, timezone: 'Asia/Jakarta' })
  const site_id = siteIds[s.code] = site.id
  await call('PATCH', `/sites/${site_id}`, { row_version: site.row_version, allow_half_depth: true })
  const room_id = (await post('/rooms', { site_id, code: 'R1', name: s.room })).id
  const server = (await post('/ipam/vlans', { site_id, vid: s.net, name: 'server', description: 'Jaringan server' })).id
  const backup = (await post('/ipam/vlans', { site_id, vid: s.net + 1, name: 'backup', description: 'Jaringan backup' })).id
  await post('/ipam/prefixes', { network: `10.20.${s.net}.0/24`, site_id, role: 'Server' })
  await post('/ipam/prefixes', { network: `10.20.${s.net + 1}.0/24`, site_id, role: 'Backup' })
  await post('/ipam/addresses', { address: `10.20.${s.net}.1`, status: 'reserved', description: 'Gateway' })
  let host = 10
  for (const r of s.racks) {
    const rack_id = (await post('/racks', { room_id, code: r.code, name: `Rack ${r.code}`, height_u: 42, rated_power_w: 6000 })).id
    const made = []
    for (const [name, t, start_u, lifecycle, bmc, sn] of r.devices) {
      const id = (await post('/devices', { site_id, type_id: types[t], name, lifecycle, serial_number: sn ?? `DEMO-${serial}`, asset_tag: `DEMO-A${serial}`, owner_label: 'Tim Infrastruktur' })).id
      serial++
      const { row_version } = await call('GET', `/devices/${id}`)
      await post(`/devices/${id}/placements`, { rack_id, start_u, face: { sw: 'front', mgmt: 'rear' }[t] ?? 'full', row_version, reason: 'Data demo' })
      const ifs = Object.fromEntries((await call('GET', `/devices/${id}/interfaces?limit=200`)).items.map(i => [i.name, i.id]))
      made.push({ id, name, t, ifs, bmc })
    }
    const sw = made.find(d => d.t === 'sw')
    const mgmt = made.find(d => d.t === 'mgmt')
    let port = 1
    for (const d of made.filter(d => d.ifs.eth0)) {
      await post('/cables', { a_interface_id: d.ifs.eth0, b_interface_id: sw.ifs[`port${port}`], label: `${r.code}-${String(port).padStart(2, '0')}` })
      await post('/ipam/addresses', { address: `10.20.${s.net}.${++host}`, interface_id: d.ifs.eth0, description: d.name })
      await call('PUT', `/interfaces/${d.ifs.eth0}/vlans`, { vlans: [{ vlan_id: server, mode: 'untagged' }, { vlan_id: backup, mode: 'tagged' }] })
      if (mgmt && d.ifs.bmc) await post('/cables', { a_interface_id: d.ifs.bmc, b_interface_id: mgmt.ifs[`port${port}`], label: `${r.code}-M${String(port).padStart(2, '0')}` })
      port++
    }
    if (r.code === 'A02') await post(`/racks/${rack_id}/reservations`, { start_u: 20, height_u: 4, face: 'full', reason: 'Rencana storage baru' })
    const enrolled = made.filter(d => d.bmc)
    if (enrolled.length) {
      await post('/bmc/management-cidrs', { site_id, cidr: '198.51.100.0/24', description: 'BMC tiruan untuk demo' })
      await post('/ipam/prefixes', { network: '198.51.100.0/24', site_id, role: 'BMC' })
    }
    for (const d of enrolled) {
      await post('/ipam/addresses', { address: `198.51.100.${d.bmc}`, interface_id: d.ifs.bmc, description: `BMC ${d.name}` })
      await post(`/devices/${d.id}/bmc`, { host: `198.51.100.${d.bmc}`, tls: { mode: 'pin', pin_sha256: pins[d.bmc] }, credential: { username: 'dcim-monitor', password: `FAKE_PASSWORD_bmc_${d.bmc}` } })
      let ep
      for (let i = 0; i < 30; i++) {
        ep = (await call('GET', '/bmc/endpoints?limit=200')).items.find(e => e.device_id === d.id)
        if (ep.status === 'ready') break
        await new Promise(r => setTimeout(r, 1000))
      }
      if (ep.status !== 'ready') throw new Error(`BMC ${d.name}: ${ep.status} ${JSON.stringify(ep.connectivity)} ${JSON.stringify(ep.last_job)}`)
      await call('PUT', `/bmc/endpoints/${ep.id}/monitoring`, { row_version: ep.row_version, enabled: true })
    }
  }
}

const at = hours => new Date(Date.now() + hours * 3600_000).toISOString()
await post('/maintenance-windows', { site_id: siteIds.SBY1, starts_at: at(48), ends_at: at(50), reason: 'Ganti baterai UPS (contoh)' })
console.log(`Seeded ${plan.length} sites, ${plan.flatMap(s => s.racks).length} racks, ${plan.flatMap(s => s.racks.flatMap(r => r.devices)).length} devices`)
