// Read-API latency under load: five users who keep clicking for SECONDS.
const { ORIGIN, SECONDS = '60' } = process.env
let cookie = ''
const res = await fetch('http://api:8080/api/v1/auth/login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'load', password: 'FAKE_PASSWORD_load_1' }) })
if (!res.ok) throw new Error('login: ' + res.status)
cookie = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
const get = async p => {
  const t = performance.now()
  const r = await fetch('http://api:8080/api/v1' + p, { headers: { Cookie: cookie } })
  const body = await r.json()
  if (!r.ok) throw new Error(p + ': ' + r.status + JSON.stringify(body))
  return [performance.now() - t, body]
}
const dev = (await get('/devices?limit=50'))[1].items
const rack = (await get('/racks?limit=50'))[1].items
const any = a => a[Math.floor(Math.random() * a.length)].id
const now = Date.now(), iso = ms => encodeURIComponent(new Date(ms).toISOString())
const calls = {
  'overview': () => '/overview', 'devices list': () => '/devices?limit=50', 'device search': () => '/devices?limit=50&q=lt-04', 'device detail': () => `/devices/${any(dev)}`,
  'device monitoring': () => `/devices/${any(dev)}/monitoring`, 'health list': () => '/monitoring/health?limit=50', 'alerts': () => '/alerts?limit=50',
  'rack detail': () => `/racks/${any(rack)}`, 'power summary': () => '/monitoring/power', 'bmc endpoints': () => '/bmc/endpoints?limit=50', 'system status': () => '/system/status',
  ...JSON.parse(process.env.EXTRA ?? '{}')
}
const times = Object.fromEntries(Object.keys(calls).map(k => [k, []]))
const errors = {}
const end = Date.now() + Number(SECONDS) * 1000
await Promise.all(Array.from({ length: 5 }, async () => {
  while (Date.now() < end) for (const [k, p] of Object.entries(calls)) {
    try { times[k].push((await get(p()))[0]) } catch (e) { errors[k] ??= String(e).slice(0, 200) }
    await new Promise(r => setTimeout(r, 100))
  }
}))
const q = (a, p) => a.length ? Math.round(a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]) : null
for (const [k, a] of Object.entries(times)) console.log(`${k.padEnd(18)} n=${String(a.length).padStart(4)}  p50=${q(a, .5)} ms  p95=${q(a, .95)} ms  max=${q(a, 1)} ms`)
if (Object.keys(errors).length) console.log('errors', errors)
