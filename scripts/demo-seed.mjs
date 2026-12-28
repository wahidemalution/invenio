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
const type = async (manufacturer, model, category, height_u, interface_templates, depth = 'full') =>
  (await post('/device-types', { manufacturer, model, category, height_u, depth, interface_templates })).id
const server = [...eth(2, 'sfp28', 25000), bmcPort]
const types = {
  r640: await type('Dell', 'PowerEdge R640', 'server', 1, server),
  r630: await type('Dell', 'PowerEdge R630', 'server', 1, server),
  r730: await type('Dell', 'PowerEdge R730', 'server', 2, server),
  r720: await type('Dell', 'PowerEdge R720', 'server', 2, server),
  sw: await type('Example', '48-port Switch', 'switch', 1, ports(48, 'sfp28', 25000), 'half'),
  pdu: await type('Example', 'PDU 1U', 'pdu', 1, [])
}

// Five demo datacenters with as many racks as in production. Every DC has its
// own IPMI network (part of the documentation range the mock BMCs live on; a
// /26 where seven racks do not fit in a /27), an Internet network
// (documentation range 203.0.113.0/24) and a local network. The first server
// of every rack is an R640 with a mock BMC (reports ampere) at IPMI network +
// 10 + rack. Rack 5 also has a monitored R630 (no ampere, like the real one)
// at IPMI network + 18. See compose.demo.yaml.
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
// [name suffix, type, start U]
const rackServers = r => [[`${r}1`, 'r640', 10], [`${r}2`, 'r640', 11], [`${r}3`, 'r630', 12], [`${r}4`, 'r730', 14], [`${r}5`, 'r720', 16]]

let serial = 1000
let devices = 0
const siteIds = {}
for (const [i, dc] of dcs.entries()) {
  const n = i + 1
  const { ipmiBase } = dc
  const site = await post('/sites', { code: dc.code, name: dc.name, timezone: 'Asia/Jakarta' })
  const site_id = siteIds[dc.code] = site.id
  await call('PATCH', `/sites/${site_id}`, { row_version: site.row_version, allow_half_depth: true })
  const room_id = (await post('/rooms', { site_id, code: 'R1', name: 'Server Room' })).id
  const ipmiNet = `198.51.100.${ipmiBase}/${dc.ipmiBits}`
  await post('/ipam/prefixes', { network: ipmiNet, site_id, role: 'ipmi', description: `IPMI ${dc.code}` })
  await post('/ipam/prefixes', { network: `203.0.113.${32 * i}/27`, site_id, role: 'internet', description: `Internet ${dc.code}` })
  await post('/ipam/prefixes', { network: `10.${n}.10.0/24`, site_id, role: 'local', description: `Local ${dc.code}` })
  await post('/bmc/management-cidrs', { site_id, cidr: ipmiNet, description: 'Mock BMC for demo' })
  await post('/ipam/addresses', { address: `198.51.100.${ipmiBase + 1}`, status: 'reserved', description: 'IPMI gateway' })
  await post('/ipam/addresses', { address: `10.${n}.10.1`, status: 'reserved', description: 'Local gateway' })
  await post('/ipam/addresses', { address: `203.0.113.${32 * i + 1}`, status: 'reserved', description: 'Internet gateway' })
  // IPMI addresses of servers without a mock BMC: +2 to +10, then from +19.
  const spareIpmi = [...Array.from({ length: 9 }, (_, k) => ipmiBase + 2 + k), ...Array.from({ length: 12 + (dc.ipmiBits === 26 ? 28 : 0) }, (_, k) => ipmiBase + 19 + k)]
  let local = 10
  let internet = 32 * i + 2
  for (let r = 1; r <= dc.racks; r++) {
    const code = `R0${r}`
    const rack_id = (await post('/racks', { room_id, code, name: `Rack ${code}`, height_u: 42, rated_current_a: rackLimit[r] })).id
    // Status follows installation and hostname (ADR-0017): installed devices
    // get a synthetic hostname, one stays waiting for it, one is offline.
    const place = async (name, t, start_u, status, sn) => {
      const id = (await post('/devices', { site_id, type_id: types[t], name, serial_number: sn ?? `DEMO-${serial}`, asset_tag: `DEMO-A${serial}`, owner_label: 'Infrastructure Team' })).id
      serial++
      devices++
      const placed = await post(`/devices/${id}/placements`, { rack_id, start_u, face: t === 'sw' ? 'front' : 'full', row_version: (await call('GET', `/devices/${id}`)).row_version, reason: 'Demo data' })
      if (status !== 'threshold') {
        const named = await post(`/devices/${id}/hostname`, { row_version: placed.device.row_version, hostname: `${name}.example.net`, reason: 'Demo data' })
        if (status === 'offline') await post(`/devices/${id}/status`, { row_version: named.row_version, offline: true, reason: 'Demo data: powered off for repair' })
      }
      return { id, ifs: Object.fromEntries((await call('GET', `/devices/${id}/interfaces?limit=200`)).items.map(f => [f.name, f.id])) }
    }
    await place(`${dc.code.toLowerCase()}-pdu-${r}`, 'pdu', 1, 'active')
    const sw = await place(`${dc.code.toLowerCase()}-sw-${r}`, 'sw', 42, 'active')
    for (const [k, [suffix, t, start_u]] of rackServers(r).entries()) {
      const r630 = r === 5 && t === 'r630'
      const monitored = k === 0 || r630
      const status = r === 3 && k === 4 ? 'threshold' : r === 2 && k === 3 ? 'offline' : 'active'
      const sn = monitored ? (t === 'r640' ? 'SYNTH9A' : 'SYNTH8A') : undefined
      const name = `${dc.code.toLowerCase()}-srv-${suffix}`
      const d = await place(name, t, start_u, status, sn)
      await post('/cables', { a_interface_id: d.ifs.eth0, b_interface_id: sw.ifs[`port${k + 1}`], label: `${code}-${String(k + 1).padStart(2, '0')}` })
      await post('/ipam/addresses', { address: `10.${n}.10.${++local}`, device_id: d.id, interface_id: d.ifs.eth0, description: name })
      if (k < 2) await post('/ipam/addresses', { address: `203.0.113.${internet++}`, device_id: d.id, interface_id: d.ifs.eth1, description: name })
      const ipmi = monitored ? ipmiBase + (r630 ? 18 : 10 + r) : spareIpmi.shift()
      await post('/ipam/addresses', { address: `198.51.100.${ipmi}`, device_id: d.id, interface_id: d.ifs.bmc, description: `IPMI ${name}` })
      if (!monitored) continue
      await post(`/devices/${d.id}/bmc`, { host: `198.51.100.${ipmi}`, tls: { mode: 'pin', pin_sha256: pins[ipmi] }, credential: { label: `DL-${dc.code}-${suffix}`, username: 'dcim-monitor', password: `FAKE_PASSWORD_bmc_${ipmi}` } })
      let ep
      for (let w = 0; w < 60; w++) {
        ep = (await call('GET', `/bmc/endpoints?limit=200&site_id=${site_id}`)).items.find(e => e.device_id === d.id)
        if (ep.status === 'ready') break
        await new Promise(res => setTimeout(res, 1000))
      }
      if (ep.status !== 'ready') throw new Error(`BMC ${name}: ${ep.status} ${JSON.stringify(ep.connectivity)} ${JSON.stringify(ep.last_job)}`)
      await call('PUT', `/bmc/endpoints/${ep.id}/monitoring`, { row_version: ep.row_version, enabled: true })
    }
    if (r === 4) await post(`/racks/${rack_id}/reservations`, { start_u: 20, height_u: 4, face: 'full', reason: 'Planned storage expansion' })
  }
}

// Credentials in the vault without a device (ADR-0018); one is retired.
const spare = async (code, label, ip, pin) => post('/bmc/credentials', { site_id: siteIds[code], host: `198.51.100.${ip}`, tls: { mode: 'pin', pin_sha256: pin }, credential: { label, username: 'dcim-monitor', password: `FAKE_PASSWORD_bmc_${ip}` } })
await spare('TVI', 'DL-RW121', 124, pins[124])
await spare('TVI', 'DL-RW122', 125, pins[125])
await spare('DTP', 'DL-RW301', 254, pins[254])
const old = await spare('TVI', 'DL-RW099', 123, pins[124])
await post(`/bmc/credentials/${old.id}/retire`, { row_version: old.row_version })

const at = hours => new Date(Date.now() + hours * 3600_000).toISOString()
await post('/maintenance-windows', { site_id: siteIds.DTP, starts_at: at(48), ends_at: at(50), reason: 'Replace UPS battery (example)' })
console.log(`Seeded ${dcs.length} sites, ${dcs.reduce((sum, dc) => sum + dc.racks, 0)} racks, ${devices} devices`)
