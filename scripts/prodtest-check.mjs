// Runs beside the mock webhook: signs in through the API and checks that one
// test message really arrives.
const { ORIGIN, PASSWORD } = process.env
let cookie = '', csrf = ''
async function call(method, path, body, expect = true) {
  const res = await fetch('http://api:8080/api/v1' + path, {
    method, headers: { Origin: ORIGIN, Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
  })
  const set = res.headers.getSetCookie()
  if (set.length) {
    if (!set.every(c => /; Secure/i.test(c) && /; HttpOnly/i.test(c) && /; SameSite=(Lax|Strict)/i.test(c))) throw new Error('cookie flags: ' + set.map(c => c.replace(/=[^;]*/, '=…')))
    cookie = set.map(c => c.split(';')[0]).join('; ')
  }
  const text = await res.text()
  if (expect && !res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`)
  return { status: res.status, body: text ? JSON.parse(text) : {} }
}
async function login(password) {
  cookie = csrf = ''
  await call('POST', '/auth/login', { username: 'ops.admin', password })
  csrf = (await call('GET', '/auth/me')).body.csrf_token
}
await login('FAKE_PASSWORD_prodtest_0')
await call('POST', '/auth/password', { current_password: 'FAKE_PASSWORD_prodtest_0', new_password: PASSWORD })
await login(PASSWORD)
const token = csrf
csrf = 'wrong'
const refused = await call('POST', '/system/notifications/test', { channel: 'webhook' }, false)
if (refused.status !== 403) throw new Error('a wrong CSRF token was accepted')
csrf = token
let t = (await call('POST', '/system/notifications/test', { channel: 'webhook' })).body
for (let i = 0; t.status === 'pending' && i < 40; i++) {
  await new Promise(r => setTimeout(r, 1000))
  t = (await call('GET', `/system/notifications/test/${t.id}`)).body
}
if (t.status !== 'sent') throw new Error('test message: ' + JSON.stringify(t))
const got = await (await fetch('http://127.0.0.1:8080/')).json()
if (got?.path !== '/hook/FAKE_TOKEN_1' || !got.body?.text) throw new Error('webhook received: ' + JSON.stringify(got))
const st = (await call('GET', '/system/status')).body
const ch = st.channels.find(c => c.channel === 'webhook')
if (ch.target !== 'hook.test:8443' || JSON.stringify(st).includes('FAKE_TOKEN_1')) throw new Error('system status shows ' + JSON.stringify(ch))
console.log('ok    login, secure cookie, CSRF, and one webhook message: ' + JSON.stringify(got.body.text))
