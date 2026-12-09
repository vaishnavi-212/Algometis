import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { startApp, postJson, raw, tmpDir, silentLogger } from './helpers.mjs'
import { resolveStaticPath } from '../server/http/static.js'
import { hostAllowed, isLoopback, inlineScriptHashes } from '../server/http/security.js'
import { createHttpApp } from '../server/http/app.js'
import { buildConfig } from '../server/config.js'
import { createProfileStore } from '../server/memory/store.js'
import { MemoryCheckpointer } from '../server/agent/graphEngine.js'
import { buildSolveGraph } from '../server/agent/solveGraph.js'

test('C1: a malformed percent-escape returns 400 and the server keeps running', async () => {
  const app = await startApp()
  try {
    const r = await raw(app.base, { path: '/%E0%A4%A' })
    assert.equal(r.status, 400)
    assert.equal(r.json.error, 'Malformed URL')
    assert.ok(r.json.requestId)
    const h = await fetch(app.base + '/api/health')
    assert.equal(h.status, 200)
  } finally {
    await app.close()
  }
})

test('static paths cannot escape the static directory', async () => {
  const root = tmpDir('st-')
  assert.ok(resolveStaticPath(root, '/..%2f..%2fetc%2fpasswd').startsWith(root + path.sep), 'encoded ../ stays inside the root')
  assert.throws(() => resolveStaticPath(root, '/%00'), (e) => e.status === 400)
  assert.equal(resolveStaticPath(root, '/a/../b.js'), path.join(root, 'b.js'))
  const app = await startApp()
  try {
    for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/..\\..\\package.json', '/../../package.json']) {
      const r = await raw(app.base, { path: p })
      assert.ok([200, 400, 403].includes(r.status), `${p} → ${r.status}`)
      assert.ok(!r.text.includes('"name": "algometis"'), `${p} leaked a file outside dist`)
    }
  } finally {
    await app.close()
  }
})

test('C2: __proto__ as a profile id is refused and Object.prototype stays clean', async () => {
  const app = await startApp()
  try {
    for (const id of ['__proto__', 'constructor', 'prototype']) {
      const r = await postJson(app.base, `/api/profile/${id}/name`, { name: 'polluted' })
      assert.equal(r.status, 400, id)
      assert.equal((await r.json()).error, 'invalid student id')
    }
    assert.equal({}.name, undefined)
    assert.equal(Object.prototype.hasOwnProperty('name'), false)
    assert.throws(() => app.store.setName('__proto__', 'x'), /invalid student id/)
    assert.equal({}.name, undefined)
  } finally {
    await app.close()
  }
})

test('H1: non-JSON POST bodies get 415; an empty untyped POST is treated as {}', async () => {
  const app = await startApp()
  try {
    const r = await fetch(app.base + '/api/profile/abc/name', { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example' }, body: '{"name":"pwned"}' })
    assert.equal(r.status, 415)
    assert.equal((await r.json()).error, 'Content-Type must be application/json')
    const form = await fetch(app.base + '/api/agent/solve', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'message=hi' })
    assert.equal(form.status, 415)
    assert.equal(app.store.has('abc'), false)
    const empty = await raw(app.base, { method: 'POST', path: '/api/agent/solve', headers: { 'content-length': '0' } })
    assert.equal(empty.status, 400)
    assert.equal(empty.json.error, 'message is required')
    const bad = await postJson(app.base, '/api/agent/solve', '{not json')
    assert.equal(bad.status, 400)
    assert.equal((await bad.json()).error, 'Invalid JSON body')
  } finally {
    await app.close()
  }
})

test('H2: unknown Host headers are refused on a loopback-bound server; ALLOWED_HOSTS extends the list', async () => {
  const app = await startApp({ env: { ALLOWED_HOSTS: 'algometis.lan' } })
  try {
    assert.equal((await raw(app.base, { path: '/api/health', headers: { host: 'attacker.example' } })).status, 403)
    assert.equal((await raw(app.base, { path: '/api/health', headers: { host: 'localhost:8787' } })).status, 200)
    assert.equal((await raw(app.base, { path: '/api/health', headers: { host: 'algometis.lan:8787' } })).status, 200)
    assert.equal((await raw(app.base, { path: '/', headers: { host: 'attacker.example' } })).status, 403)
  } finally {
    await app.close()
  }
  assert.equal(hostAllowed('evil.example', { allowedHosts: [], boundAddress: '0.0.0.0' }), true, 'LAN mode without ALLOWED_HOSTS accepts any Host')
  assert.equal(hostAllowed('evil.example', { allowedHosts: ['ok.lan'], boundAddress: '0.0.0.0' }), false)
  assert.equal(hostAllowed('[::1]:80', {}), true)
  assert.equal(hostAllowed('', {}), false)
  assert.equal(buildConfig({}).host, '127.0.0.1', 'HOST defaults to 127.0.0.1')
  assert.equal(isLoopback('::ffff:127.0.0.1'), true)
  assert.equal(isLoopback('::ffff:10.0.0.1'), false)
})

test('body limit: more than 256 KB is refused with 413', async () => {
  const app = await startApp()
  try {
    const big = JSON.stringify({ message: 'x'.repeat(300 * 1024) })
    const r = await postJson(app.base, '/api/agent/solve', big)
    assert.equal(r.status, 413)
    assert.equal((await r.json()).error, 'Request body too large')
  } finally {
    await app.close()
  }
})

test('L3: security headers everywhere, CSP on HTML allows inline scripts only by SHA-256 hash', async () => {
  const app = await startApp()
  try {
    const html = await fetch(app.base + '/')
    const body = await html.text()
    for (const r of [html, await fetch(app.base + '/api/health'), await fetch(app.base + '/app.js')]) {
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer')
      assert.equal(r.headers.get('x-frame-options'), 'DENY')
      assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin')
      assert.match(r.headers.get('x-request-id'), /^[0-9a-f-]{36}$/)
    }
    const csp = html.headers.get('content-security-policy')
    const expected = `'sha256-${crypto.createHash('sha256').update('var a=1').digest('base64')}'`
    assert.ok(csp.includes(`script-src 'self' ${expected}`), csp)
    assert.ok(!csp.includes("'unsafe-inline'") || !/script-src[^;]*unsafe-inline/.test(csp))
    assert.deepEqual(inlineScriptHashes(body), [expected])
  } finally {
    await app.close()
  }
})

test('CSP hashes match the real public/index.html inline scripts', () => {
  const html = fs.readFileSync('public/index.html', 'utf8')
  const hashes = inlineScriptHashes(html)
  assert.ok(hashes.length >= 1)
  for (const h of hashes) assert.match(h, /^'sha256-[A-Za-z0-9+/]+=*'$/)
})

test('unexpected errors become a generic 500 with a requestId; the stack goes only to the log', async () => {
  const cfg = buildConfig({ LOG_LEVEL: 'silent' })
  const logger = silentLogger()
  const store = createProfileStore(tmpDir())
  const checkpointer = new MemoryCheckpointer()
  const server = createHttpApp({ llm: { chat: async () => ({}), provider: 'x' }, store, solveGraph: buildSolveGraph({ checkpointer }), checkpointer, staticDir: tmpDir(), cfg, logger, extraRoutes: { 'GET /api/boom': async () => { throw new Error('secret internal detail') } } })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/boom`)
    assert.equal(r.status, 500)
    const j = await r.json()
    assert.equal(j.error, 'Internal server error')
    assert.match(j.requestId, /^[0-9a-f-]{36}$/)
    assert.ok(!JSON.stringify(j).includes('secret'))
    const logged = logger.lines.find((l) => l.level === 'error')
    assert.equal(logged.requestId, j.requestId)
    assert.match(logged.stack, /secret internal detail/)
  } finally {
    server.close()
  }
})

test('unknown API routes keep the v8 404 shape', async () => {
  const app = await startApp()
  try {
    const r = await fetch(app.base + '/api/nope')
    assert.equal(r.status, 404)
    assert.equal((await r.json()).error, 'not found')
    const r2 = await postJson(app.base, '/api/profile/abc/unknown', {})
    assert.equal(r2.status, 404)
  } finally {
    await app.close()
  }
})
