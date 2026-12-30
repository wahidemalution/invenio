// Fills the demo stack through the public API, so validation, permissions and
// audit apply as for a person. All names and serials are synthetic. Hardware
// readings are not written here: they come from polling the mock BMCs.
import { seedParts } from './demo-parts.mjs'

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

const nics = (n, name) => Array.from({ length: n }, (_, i) => ({ name: `${name}${i + 1}`, kind: 'rj45', speed_mbps: 1000 }))
const bmcPort = { name: 'bmc', kind: 'bmc', speed_mbps: 1000 }
const type = async (manufacturer, model, category, height_u, interface_templates, depth = 'full') =>
  (await post('/device-types', { manufacturer, model, category, height_u, depth, interface_templates })).id
const server = [...nics(4, 'NIC'), bmcPort]
const ports = [...nics(48, 'port'), { name: 'mgmt', kind: 'rj45', speed_mbps: 1000 }]
const types = {
  r640: await type('Dell', 'PowerEdge R640', 'server', 1, server),
  r630: await type('Dell', 'PowerEdge R630', 'server', 1, server),
  r620: await type('Dell', 'PowerEdge R620', 'server', 1, server),
  huawei: await type('Huawei', 'S5735-S48T4X', 'switch', 1, ports, 'half'),
  cisco: await type('Cisco', 'Catalyst 3560X', 'switch', 1, ports, 'half'),
  dell: await type('Dell', 'Networking N2024', 'switch', 1, [...nics(24, 'port'), { name: 'mgmt', kind: 'rj45', speed_mbps: 1000 }], 'half')
}

// Five demo datacenters with as many racks as in production. Every rack has the
// layout of one of the owner's rack sheets: the same units, models and roles,
// with invented names, labels, serials and addresses. Every DC has an IPMI
// network for the mock BMCs (documentation range 198.51.100.0/24), one for the
// other servers and switches (10.n.20.0/24), an Internet network (benchmark
// range 198.18.0.0/15, not routed on the Internet) and a local network. The
// R640 of every rack has a mock BMC (reports ampere) at IPMI network + 10 +
// rack. Rack 5 also has a monitored R630 (no ampere, like the real one) at
// IPMI network + 18. See compose.demo.yaml.
const dcs = [
  { code: 'TVI', name: 'TVI Biznet (demo)', racks: 7, ipmiBase: 64, ipmiBits: 26 },
  { code: 'DCI', name: 'DCI (demo)', racks: 5, ipmiBase: 32, ipmiBits: 27 },
  { code: 'NEX', name: 'NEX (demo)', racks: 7, ipmiBase: 128, ipmiBits: 26 },
  { code: 'EDGE2', name: 'EDGE2 (demo)', racks: 2, ipmiBase: 192, ipmiBits: 27 },
  { code: 'DTP', name: 'DTP (demo)', racks: 2, ipmiBase: 224, ipmiBits: 27 }
]
// Hand-entered ampere limit per rack. R04 is deliberately low so the demo shows
// the warning and over-limit states with so few monitored servers per rack;
// R05 has none entered.
const rackLimit = { 1: 16, 2: 16, 3: 10, 4: 1.2, 5: null, 6: 16, 7: 10 }
// The rack sheet from the top down: [U, type, role].
const switches = [[40, 'huawei', 'Switch TOR', 'tor', 'SW-HW'], [38, 'cisco', 'Switch Lokal', 'lokal', 'SW-CS'], [36, 'dell', 'Switch IPMI', 'ipmi', 'SW-DL']]
const servers = [
  [25, 'r630', 'Server Dedicated Hosting'], [24, 'r630', 'Server KVM'], [22, 'r630', 'Server Dedicated Hosting'], [21, 'r630', 'Server Dedicated Hosting'],
  [20, 'r630', 'Server Accelerator Hosting'], [19, 'r630', 'Server Dedicated Hosting'], [18, 'r630', 'Server KVM'], [15, 'r640', 'Server KVM'],
  [14, 'r630', 'Server KVM'], [13, 'r630', 'Server KVM'], [10, 'r620', 'Server WP Hosting'], [9, 'r630', 'Server Accelerator Hosting'],
  [8, 'r630', 'Server Dedicated Hosting'], [7, 'r630', 'Server KVM'], [6, 'r630', 'Server Accelerator Hosting']
]
// Units without a device of their own.
const fixtures = [[42, 'Patch panel / PDU'], [41, 'Cable management'], [39, 'Cable management'], [37, 'Cable management'], [3, 'PDU / storage']]
// Hosting servers are named after mountains, WordPress servers after stars, virtual machine hosts are numbered.
const mountains = ('semeru rinjani kerinci slamet lawu arjuno welirang argopuro raung ijen agung batur abang tambora kelimutu egon lewotobi rokatenda merapi sumbing sindoro prau ungaran muria ciremai papandayan guntur cikuray galunggung gede ' +
  'salak halimun karang pulosari krakatau rajabasa tanggamus pesagi dempo kaba marapi singgalang tandikat sinabung sibayak leuser seulawah klabat lokon soputan gamalama dukono gamkonora kawi butak bromo wilis kelud penanggungan telomoyo andong ungkal mahameru sago talamau').split(' ')
const stars = 'sirius rigel altair deneb spica antares capella'.split(' ')
const pad = (v, n) => String(v).padStart(n, '0')

const siteIds = {}
async function seedSite(dc, i) {
  const n = i + 1
  const { ipmiBase } = dc
  const lower = dc.code.toLowerCase()
  const site = await post('/sites', { code: dc.code, name: dc.name, timezone: 'Asia/Jakarta' })
  const site_id = siteIds[dc.code] = site.id
  await call('PATCH', `/sites/${site_id}`, { row_version: site.row_version, allow_half_depth: true })
  const room_id = (await post('/rooms', { site_id, code: 'R1', name: 'Server Room' })).id
  const ipmiNet = `198.51.100.${ipmiBase}/${dc.ipmiBits}`
  await post('/ipam/prefixes', { network: ipmiNet, site_id, role: 'ipmi', description: `IPMI ${dc.code} (monitored)` })
  await post('/ipam/prefixes', { network: `10.${n}.20.0/24`, site_id, role: 'ipmi', description: `IPMI ${dc.code}` })
  await post('/ipam/prefixes', { network: `198.18.${n}.0/24`, site_id, role: 'internet', description: `Internet ${dc.code}` })
  await post('/ipam/prefixes', { network: `10.${n}.10.0/24`, site_id, role: 'local', description: `Local ${dc.code}` })
  await post('/bmc/management-cidrs', { site_id, cidr: ipmiNet, description: 'Mock BMC for demo' })
  await post('/ipam/addresses', { address: `198.51.100.${ipmiBase + 1}`, status: 'reserved', description: 'IPMI gateway' })
  await post('/ipam/addresses', { address: `10.${n}.20.1`, status: 'reserved', description: 'IPMI gateway' })
  await post('/ipam/addresses', { address: `198.18.${n}.1`, status: 'reserved', description: 'Internet gateway' })
  await post('/ipam/addresses', { address: `10.${n}.10.1`, status: 'reserved', description: 'Local gateway' })
  let ipmiHost = 10, internet = 10, label = 200 * n, serial = 1000 * n, mountain = 0, vm = 0, count = 0
  for (let r = 1; r <= dc.racks; r++) {
    const code = `R0${r}`
    const rack_id = (await post('/racks', { room_id, code, name: `DC-${dc.code}-01-${pad(r, 3)}`, height_u: 42, rated_current_a: rackLimit[r] })).id
    for (const [start_u, reason] of fixtures) await post(`/racks/${rack_id}/reservations`, { start_u, height_u: 1, face: 'full', reason })
    // Status follows installation and hostname (ADR-0017): installed devices
    // get a synthetic hostname, one stays waiting for it, one is offline.
    const place = async (name, t, start_u, status, { notes, asset_tag, sn }) => {
      const id = (await post('/devices', { site_id, type_id: types[t], name, notes, asset_tag, serial_number: sn ?? `DEMO-${serial++}`, owner_label: 'Infrastructure Team' })).id
      count++
      const placed = await post(`/devices/${id}/placements`, { rack_id, start_u, face: asset_tag.startsWith('SW') ? 'front' : 'full', row_version: (await call('GET', `/devices/${id}`)).row_version, reason: 'Demo data' })
      let row_version = placed.device.row_version
      if (status !== 'threshold') {
        row_version = (await post(`/devices/${id}/hostname`, { row_version, hostname: `${name}.example.net`, reason: 'Demo data' })).row_version
        if (status === 'offline') row_version = (await post(`/devices/${id}/status`, { row_version, offline: true, reason: 'Demo data: powered off for repair' })).row_version
      }
      return { id, row_version, ifs: Object.fromEntries((await call('GET', `/devices/${id}/interfaces?limit=200`)).items.map(f => [f.name, f.id])) }
    }
    const sw = {}
    for (const [u, t, role, short, prefix] of switches) {
      const name = `${lower}-sw-${short}-${r}`
      sw[short] = await place(name, t, u, 'active', { notes: `${role} Rak ${r}`, asset_tag: `${prefix}${100 * n + r}` })
      await post('/ipam/addresses', { address: `10.${n}.20.${ipmiHost++}`, device_id: sw[short].id, interface_id: sw[short].ifs.mgmt, description: name })
    }
    const serverName = (role, k) => role === 'Server KVM' ? `${k === 8 ? 'win' : 'vm'}-${lower}-${pad(++vm, 2)}`
      : role === 'Server WP Hosting' ? `${stars[r - 1]}-${lower}` : `${mountains[mountain++]}-${lower}`
    for (const [k, [u, t, notes]] of servers.entries()) {
      const r630 = r === 5 && u === 14
      const monitored = t === 'r640' || r630
      const status = r === 3 && u === 21 ? 'threshold' : r === 2 && u === 19 ? 'offline' : 'active'
      const name = serverName(notes, k)
      const asset_tag = `DL-DM${++label}`
      const d = await place(name, t, u, status, { notes, asset_tag, sn: monitored ? (t === 'r640' ? 'SYNTH9A' : 'SYNTH8A') : undefined })
      for (const [from, to, tag] of [['NIC1', 'tor', 'T'], ['NIC2', 'lokal', 'L'], ['bmc', 'ipmi', 'I']]) {
        await post('/cables', { a_interface_id: d.ifs[from], b_interface_id: sw[to].ifs[`port${k + 1}`], label: `${code}-${tag}${pad(k + 1, 2)}` })
      }
      await post('/ipam/addresses', { address: `198.18.${n}.${internet++}`, device_id: d.id, interface_id: d.ifs.NIC1, description: name })
      const ipmi = ipmiBase + (r630 ? 18 : 10 + r)
      await post('/ipam/addresses', { address: monitored ? `198.51.100.${ipmi}` : `10.${n}.20.${ipmiHost++}`, device_id: d.id, interface_id: d.ifs.bmc, description: `IPMI ${name}` })
      if (!monitored) continue
      await post(`/devices/${d.id}/bmc`, { host: `198.51.100.${ipmi}`, tls: { mode: 'pin', pin_sha256: pins[ipmi] }, credential: { label: asset_tag, username: 'dcim-monitor', password: `FAKE_PASSWORD_bmc_${ipmi}` } })
      let ep
      for (let w = 0; w < 60; w++) {
        ep = (await call('GET', `/bmc/endpoints?limit=200&site_id=${site_id}`)).items.find(e => e.device_id === d.id)
        if (ep.status === 'ready') break
        await new Promise(res => setTimeout(res, 1000))
      }
      if (ep.status !== 'ready') throw new Error(`BMC ${name}: ${ep.status} ${JSON.stringify(ep.connectivity)} ${JSON.stringify(ep.last_job)}`)
      await call('PUT', `/bmc/endpoints/${ep.id}/monitoring`, { row_version: ep.row_version, enabled: true })
    }
    // One server that left the rack, as in the history at the foot of the sheet.
    const gone = await place(`${mountains[mountain++]}-${lower}`, 'r630', 16, 'active', { notes: 'Server Accelerator Hosting', asset_tag: `DL-DM${++label}` })
    await post(`/devices/${gone.id}/archive`, { row_version: gone.row_version, reason: 'Removed from the rack', confirm_release_placement: true })
    if (r === 4) await post(`/racks/${rack_id}/reservations`, { start_u: 28, height_u: 4, face: 'full', reason: 'Planned storage expansion' })
  }
  return count
}
const devices = (await Promise.all(dcs.map(seedSite))).reduce((a, b) => a + b, 0)

// Credentials in the vault without a device (ADR-0018); one is retired.
const spare = async (code, label, ip, pin) => post('/bmc/credentials', { site_id: siteIds[code], host: `198.51.100.${ip}`, tls: { mode: 'pin', pin_sha256: pin }, credential: { label, username: 'dcim-monitor', password: `FAKE_PASSWORD_bmc_${ip}` } })
await spare('TVI', 'DL-RW121', 124, pins[124])
await spare('TVI', 'DL-RW122', 125, pins[125])
await spare('DTP', 'DL-RW301', 254, pins[254])
const old = await spare('TVI', 'DL-RW099', 123, pins[124])
await post(`/bmc/credentials/${old.id}/retire`, { row_version: old.row_version })

const parts = await seedParts(call)

const at = hours => new Date(Date.now() + hours * 3600_000).toISOString()
await post('/maintenance-windows', { site_id: siteIds.DTP, starts_at: at(48), ends_at: at(50), reason: 'Replace UPS battery (example)' })
console.log(`Seeded ${dcs.length} sites, ${dcs.reduce((sum, dc) => sum + dc.racks, 0)} racks, ${devices} devices, ${parts} parts`)
