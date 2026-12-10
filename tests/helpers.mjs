// Shared test helpers (not a test file: the runner only picks up *.test.mjs).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../server/index.js'
import { buildConfig } from '../server/config.js'
import { createMock } from '../server/llm/mock.js'
import { createProfileStore } from '../server/memory/store.js'

export const tmpDir = (p = 'algometis-') => fs.mkdtempSync(path.join(os.tmpdir(), p))

export function mockLLM() {
  const m = createMock()
  return { ...m, isMock: true, provider: 'mock', label: 'Offline demo mode', model: 'rule-based-demo', chat: (a) => m.chat(a).then((r) => ({ ...r, isMock: true })) }
}

export const silentLogger = () => {
  const lines = []
  const push = (level) => (f) => lines.push({ level, ...f })
  return { lines, error: push('error'), warn: push('warn'), info: push('info'), debug: push('debug'), event: (f) => lines.push(f) }
}

/** Start an app on 127.0.0.1:0. Returns { base, server, store, close, logger }. */
export async function startApp({ env = {}, staticDir, store, llm = mockLLM(), host = '127.0.0.1', ...rest } = {}) {
  const cfg = buildConfig({ ...process.env, LOG_LEVEL: 'silent', ...env })
  const dir = staticDir || tmpDir('static-')
  if (!staticDir) fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><script>var a=1</script></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>')
  if (!staticDir) fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1)')
  if (!rest.storage) store ||= createProfileStore(tmpDir('data-'))
  const logger = silentLogger()
  const server = createApp({ llm, store, staticDir: dir, cfg, logger, ...rest })
  await new Promise((r) => server.listen(0, host, r))
  const base = `http://127.0.0.1:${server.address().port}`
  return { base, server, store: server.app.store, logger, dir, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r) }) }
}

export const postJson = (base, p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })

/** Raw HTTP request (lets tests send any Host header or malformed path). */
import http from 'node:http'
export function raw(base, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  const u = new URL(base)
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, method, path: p, headers, setHost: !('host' in headers) }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}
