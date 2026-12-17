// Split hosting: frontend on Vercel, API on Render (CORS, Render auto-configuration, the API_URL build).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { startApp, raw, postJson } from './helpers.mjs'
import { buildConfig } from '../server/config.js'
import { originAllowed } from '../server/http/security.js'
import { apiOrigin, pageWithCsp } from '../scripts/build.mjs'

const ORIGINS = 'https://algometis.vercel.app, https://algometis-*-team.vercel.app/'

test('originAllowed: exact origins and * patterns in the host only', () => {
  const allowed = buildConfig({ ALLOWED_ORIGINS: ORIGINS }).allowedOrigins
  assert.deepEqual(allowed, ['https://algometis.vercel.app', 'https://algometis-*-team.vercel.app'])
  assert.ok(originAllowed('https://algometis.vercel.app', allowed))
  assert.ok(originAllowed('https://ALGOMETIS.vercel.app', allowed))
  assert.ok(originAllowed('https://algometis-git-main-team.vercel.app', allowed))
  for (const bad of ['https://evil.vercel.app', 'http://algometis.vercel.app', 'https://algometis.vercel.app.evil.com', 'https://algometis-a.b-team.vercel.app', 'null', '']) assert.equal(originAllowed(bad, allowed), false, bad)
  assert.equal(originAllowed('https://x.com', ['*']), false, 'a bare * is never accepted')
  assert.equal(originAllowed('https://algometis.vercel.app', []), false)
})

test('config: Render is detected from RENDER=true', () => {
  const local = buildConfig({})
  assert.equal(local.host, '127.0.0.1')
  assert.equal(local.trustProxy, false)
  const cfg = buildConfig({ RENDER: 'true', RENDER_EXTERNAL_HOSTNAME: 'Algometis-API.onrender.com', ALLOWED_HOSTS: 'algometis.example' })
  assert.equal(cfg.host, '0.0.0.0')
  assert.equal(cfg.trustProxy, true)
  assert.deepEqual(cfg.allowedHosts, ['algometis.example', 'algometis-api.onrender.com'])
  assert.equal(buildConfig({ RENDER: 'true', HOST: '127.0.0.1', TRUST_PROXY: 'false' }).trustProxy, false, 'explicit settings win')
  assert.equal(buildConfig({ RENDER: 'true', HOST: '127.0.0.1' }).host, '127.0.0.1')
})

test('CORS: allowed origin gets the headers it needs, others get none', async () => {
  const app = await startApp({ env: { ALLOWED_ORIGINS: ORIGINS } })
  try {
    const ok = await raw(app.base, { path: '/api/health', headers: { origin: 'https://algometis.vercel.app' } })
    assert.equal(ok.status, 200)
    assert.equal(ok.headers['access-control-allow-origin'], 'https://algometis.vercel.app')
    assert.match(ok.headers['access-control-expose-headers'], /x-student-id/)
    assert.match(ok.headers.vary, /Origin/)
    const other = await raw(app.base, { path: '/api/health', headers: { origin: 'https://evil.example' } })
    assert.equal(other.status, 200, 'the browser, not the server, blocks the response')
    assert.equal(other.headers['access-control-allow-origin'], undefined)
    const page = await raw(app.base, { path: '/', headers: { origin: 'https://algometis.vercel.app' } })
    assert.equal(page.headers['access-control-allow-origin'], undefined, 'only the API is shared')
  } finally {
    await app.close()
  }
})

test('CORS: preflight for allowed origins, 403 for others; POST works cross-origin', async () => {
  const app = await startApp({ env: { ALLOWED_ORIGINS: ORIGINS } })
  try {
    const headers = { origin: 'https://algometis-git-x-team.vercel.app', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' }
    const pre = await raw(app.base, { method: 'OPTIONS', path: '/api/agent/coach', headers })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers['access-control-allow-origin'], headers.origin)
    assert.match(pre.headers['access-control-allow-methods'], /POST/)
    assert.match(pre.headers['access-control-allow-headers'], /content-type/)
    const bad = await raw(app.base, { method: 'OPTIONS', path: '/api/agent/coach', headers: { ...headers, origin: 'https://evil.example' } })
    assert.equal(bad.status, 403)
    const res = await postJson(app.base, '/api/agent/coach', { studentId: 's_corstest1', today: new Date().toISOString().slice(0, 10) }, { origin: headers.origin })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('access-control-allow-origin'), headers.origin)
    assert.ok(res.headers.get('x-student-id'), 'signed id is sent and exposed to the page')
  } finally {
    await app.close()
  }
})

test('CORS: off when ALLOWED_ORIGINS is unset (same-origin app)', async () => {
  const app = await startApp()
  try {
    const r = await raw(app.base, { path: '/api/health', headers: { origin: 'https://algometis.vercel.app' } })
    assert.equal(r.headers['access-control-allow-origin'], undefined)
    const pre = await raw(app.base, { method: 'OPTIONS', path: '/api/health', headers: { origin: 'https://algometis.vercel.app' } })
    assert.equal(pre.status, 403)
  } finally {
    await app.close()
  }
})

test('build: API_URL is validated and the page gets a CSP that allows the API origin', () => {
  assert.equal(apiOrigin(''), '')
  assert.equal(apiOrigin(' https://algometis-api.onrender.com/some/path/ '), 'https://algometis-api.onrender.com')
  assert.throws(() => apiOrigin('algometis-api.onrender.com'))
  assert.throws(() => apiOrigin('javascript:alert(1)'))
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  assert.equal(pageWithCsp(html, ''), html, 'same-origin builds are unchanged')
  const out = pageWithCsp(html, 'https://algometis-api.onrender.com')
  const csp = out.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
  assert.match(csp, /connect-src 'self' https:\/\/algometis-api\.onrender\.com/)
  assert.match(csp, /script-src 'self' 'sha256-/)
  assert.doesNotMatch(csp, /frame-ancestors/, 'ignored in a meta tag; vercel.json sends it as a header')
  assert.ok(out.indexOf('Content-Security-Policy') < out.indexOf('<script'), 'the policy comes before the first script')
})

test('deploy files: render.yaml and vercel.json match the app', () => {
  const render = fs.readFileSync(new URL('../render.yaml', import.meta.url), 'utf8')
  for (const s of ['plan: free', 'healthCheckPath: /api/health', 'startCommand: node server/index.js', 'key: ID_SECRET', 'key: ALLOWED_ORIGINS', 'key: SUPABASE_SECRET_KEY']) assert.ok(render.includes(s), s)
  const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  assert.equal(vercel.outputDirectory, 'dist')
  assert.equal(vercel.buildCommand, 'npm run build')
})
