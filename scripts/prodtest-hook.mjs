// Mock webhook for scripts/test-prod.sh: keeps the last request for the check.
import { createServer } from 'node:https'
import { createServer as plain } from 'node:http'
import { readFileSync } from 'node:fs'
let last = null
createServer({ key: readFileSync('/tls/hook.key'), cert: readFileSync('/tls/hook.pem') }, (req, res) => {
  let body = ''
  req.on('data', d => { body += d })
  req.on('end', () => { last = { method: req.method, path: req.url, body: JSON.parse(body || 'null') }; res.end('{}') })
}).listen(8443)
plain((_, res) => res.end(JSON.stringify(last))).listen(8080, '127.0.0.1')
