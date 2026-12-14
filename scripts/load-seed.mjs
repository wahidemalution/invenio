// Enrols the whole farm through the public API: site, racks, device,
// placement, BMC with its own password, connection test, monitoring on.
const { ORIGIN, SITES = '2' } = process.env
let cookie = '', csrf = ''
async function call(method, path, body) {
  const res = await fetch('http://api:8080/api/v1' + path, {
    method, headers: { Origin: ORIGIN, Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
  })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0])
  if (set.length) cookie = set.join('; ')
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`)
  return text ? JSON.parse(text) : {}
}
const post = (p, b) => call('POST', p, b)
async function login(password) {
  cookie = csrf = ''
  await post('/auth/login', { username: 'load', password })
  const me = await call('GET', '/auth/me')
  csrf = me.csrf_token
  return me
}
async function pool(items, n, fn) {
  const it = items[Symbol.iterator]()
  await Promise.all(Array.from({ length: n }, async () => { for (const x of it) await fn(x) }))
}
const PW = 'FAKE_PASSWORD_load_1'
const me = await login('FAKE_PASSWORD_load_0')
await post('/auth/password', { current_password: 'FAKE_PASSWORD_load_0', new_password: PW })
await login(PW)
for (const role_key of ['inventory_admin', 'noc_operator']) await post(`/users/${me.user.id}/grants`, { role_key })
await login(PW)

const farm = await (await fetch('http://farm:9100/devices')).json()
const type_id = (await post('/device-types', { manufacturer: 'Synthetic', model: 'Load 1U', category: 'server', height_u: 1, depth: 'full', interface_templates: [{ name: 'bmc', kind: 'bmc', speed_mbps: 1000 }] })).id
const sites = []
for (let s = 0; s < Number(SITES); s++) {
  const id = (await post('/sites', { code: `LT${s + 1}`, name: `Load ${s + 1}`, timezone: 'Asia/Jakarta' })).id
  for (const port of [443, 8443, 9443, 10443]) await post('/bmc/management-cidrs', { site_id: id, cidr: '198.18.0.0/17', port, description: 'load test' })
  sites.push({ id, room: (await post('/rooms', { site_id: id, code: 'R1', name: 'Load' })).id, racks: [] })
}
const t0 = Date.now()
const plan = farm.devices.map(d => ({ ...d, site: sites[d.index % sites.length], slot: Math.floor(d.index / sites.length) }))
for (const d of plan) {
  const r = Math.floor(d.slot / 40)
  d.site.racks[r] ??= (await post('/racks', { room_id: d.site.room, code: `R${String(r + 1).padStart(2, '0')}`, name: `Rack ${r + 1}`, height_u: 42 })).id
  d.rack = d.site.racks[r]
}
await pool(plan, 12, async d => {
  const id = d.id = (await post('/devices', { site_id: d.site.id, type_id, name: `lt-${String(d.index).padStart(4, '0')}`, lifecycle: 'active', serial_number: d.serial })).id
  const { row_version } = await call('GET', `/devices/${id}`)
  await post(`/devices/${id}/placements`, { rack_id: d.rack, start_u: d.slot % 40 + 1, face: 'full', row_version, reason: 'load test' })
  await post(`/devices/${id}/bmc`, { host: d.host, port: d.port, tls: { mode: 'pin', pin_sha256: farm.pin }, credential: { username: 'dcim-monitor', password: `FAKE_PASSWORD_farm_${d.index}` } })
})
console.log(`created ${plan.length} devices in ${Math.round((Date.now() - t0) / 1000)} s`)
const enabled = new Set()
const deadline = Date.now() + 30 * 60_000
while (enabled.size < plan.length) {
  if (Date.now() > deadline) throw new Error(`only ${enabled.size} of ${plan.length} became ready`)
  let cursor = '', bad = {}
  const ready = []
  do {
    const p = await call('GET', `/bmc/endpoints?limit=200${cursor && '&cursor=' + encodeURIComponent(cursor)}`)
    for (const e of p.items) {
      if (enabled.has(e.id)) continue
      if (e.status === 'ready') ready.push(e); else bad[e.status] = (bad[e.status] ?? 0) + 1
    }
    cursor = p.next_cursor
  } while (cursor)
  await pool(ready, 8, async e => { await call('PUT', `/bmc/endpoints/${e.id}/monitoring`, { row_version: e.row_version, enabled: true }); enabled.add(e.id) })
  console.log(`${Math.round((Date.now() - t0) / 1000)} s: monitoring on for ${enabled.size}, waiting: ${JSON.stringify(bad)}`)
  if (bad.failed === plan.length) throw new Error('every connection test failed')
  if (enabled.size < plan.length) await new Promise(r => setTimeout(r, 10_000))
}
