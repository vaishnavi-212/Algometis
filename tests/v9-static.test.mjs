import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { startApp, raw, tmpDir } from './helpers.mjs'
import { negotiateEncoding } from '../server/http/static.js'

const site = () => {
  const dir = tmpDir('site-')
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><script>var a=1</script><div id="root"></div>')
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log("hello world ".repeat(100))')
  return dir
}
const touch = (f, secondsAgo) => {
  const t = new Date(Date.now() - secondsAgo * 1000)
  fs.utimesSync(f, t, t)
}

test('Accept-Encoding negotiation prefers br, then gzip, honours q=0', () => {
  assert.equal(negotiateEncoding('gzip, deflate, br', ['br', 'gzip']), 'br')
  assert.equal(negotiateEncoding('gzip', ['br', 'gzip']), 'gzip')
  assert.equal(negotiateEncoding('br;q=0, gzip', ['br', 'gzip']), 'gzip')
  assert.equal(negotiateEncoding('*', ['gzip']), 'gzip')
  assert.equal(negotiateEncoding('', ['br']), null)
  assert.equal(negotiateEncoding('identity', ['br', 'gzip']), null)
})

test('M5: precompressed copies, ETag, Last-Modified, Vary and 304', async () => {
  const dir = site()
  const js = path.join(dir, 'app.js')
  touch(js, 60)
  fs.writeFileSync(js + '.br', zlib.brotliCompressSync(fs.readFileSync(js)))
  fs.writeFileSync(js + '.gz', zlib.gzipSync(fs.readFileSync(js)))
  const app = await startApp({ staticDir: dir })
  try {
    const plain = await raw(app.base, { path: '/app.js' })
    assert.equal(plain.status, 200)
    assert.equal(plain.headers['content-encoding'], undefined)
    assert.equal(plain.headers.vary, 'Accept-Encoding')
    assert.ok(plain.headers.etag && plain.headers['last-modified'])
    const br = await raw(app.base, { path: '/app.js', headers: { 'accept-encoding': 'br' } })
    assert.equal(br.headers['content-encoding'], 'br')
    assert.notEqual(br.headers.etag, plain.headers.etag, 'each encoding has its own ETag')
    const gz = await raw(app.base, { path: '/app.js', headers: { 'accept-encoding': 'gzip' } })
    assert.equal(gz.headers['content-encoding'], 'gzip')
    assert.equal((await raw(app.base, { path: '/app.js', headers: { 'if-none-match': plain.headers.etag } })).status, 304)
    assert.equal((await raw(app.base, { path: '/app.js', headers: { 'accept-encoding': 'br', 'if-none-match': br.headers.etag } })).status, 304)
    assert.equal((await raw(app.base, { path: '/app.js', headers: { 'if-modified-since': plain.headers['last-modified'] } })).status, 304)
    assert.equal((await raw(app.base, { path: '/app.js', headers: { 'if-none-match': '"other"' } })).status, 200)
    const html = await raw(app.base, { path: '/' })
    assert.ok(html.headers['content-security-policy'].includes("'sha256-"))
    assert.equal((await raw(app.base, { path: '/', headers: { 'if-none-match': html.headers.etag } })).status, 304)
  } finally {
    await app.close()
  }
})

test('precompressed copies older than the source are ignored; memory cache refreshes on change', async () => {
  const dir = site()
  const js = path.join(dir, 'app.js')
  fs.writeFileSync(js + '.br', zlib.brotliCompressSync(Buffer.from('stale')))
  touch(js + '.br', 120)
  touch(js, 10)
  const app = await startApp({ staticDir: dir })
  try {
    const r = await raw(app.base, { path: '/app.js', headers: { 'accept-encoding': 'br' } })
    assert.equal(r.headers['content-encoding'], undefined)
    assert.match(r.text, /hello world/)
    fs.writeFileSync(js, 'console.log("v2")')
    const r2 = await raw(app.base, { path: '/app.js' })
    assert.equal(r2.text, 'console.log("v2")')
    assert.notEqual(r2.headers.etag, r.headers.etag)
  } finally {
    await app.close()
  }
})

test('files over 2 MB are streamed, not cached in memory', async () => {
  const dir = site()
  fs.writeFileSync(path.join(dir, 'big.map'), Buffer.alloc(2 * 1024 * 1024 + 10, 97))
  const app = await startApp({ staticDir: dir })
  try {
    const r = await raw(app.base, { path: '/big.map' })
    assert.equal(r.status, 200)
    assert.equal(r.text.length, 2 * 1024 * 1024 + 10)
    assert.ok(r.headers.etag)
    assert.equal((await raw(app.base, { path: '/big.map', headers: { 'if-none-match': r.headers.etag } })).status, 304)
  } finally {
    await app.close()
  }
})

test('the catalog is served pre-serialised with the same content', async () => {
  const app = await startApp()
  try {
    const a = await fetch(app.base + '/api/catalog').then((r) => r.json())
    assert.ok(a.algorithms && a.families && a.categories && a.inputKinds)
    assert.equal(Object.keys(a.families).length, 10)
  } finally {
    await app.close()
  }
})
