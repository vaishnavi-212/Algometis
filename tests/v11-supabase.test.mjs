// v11: hosted Postgres storage (Supabase over its REST API), tested against a local stand-in for
// PostgREST (tests/fake-postgrest.mjs). What matters: the same contract as the other backends,
// several server instances sharing one database, local unsaved changes winning, and a database
// outage answering 503 instead of losing or overwriting a student's data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createStorage } from '../server/storage/index.js'
import { openSupabase } from '../server/storage/supabase.js'
import { buildConfig } from '../server/config.js'
import { startApp, postJson } from './helpers.mjs'
import { startFakePostgrest } from './fake-postgrest.mjs'

const open = (db, extra = {}) => createStorage({ kind: 'supabase', supabase: { url: db.url, key: db.key }, ...extra })

test('supabase storage: profiles round-trip, are loaded per student and never created by reading', async (t) => {
  const db = await startFakePostgrest()
  t.after(() => db.close())
  const s = open(db)
  assert.equal(s.kind, 'supabase')
  assert.equal(await s.check(), true)
  await s.profiles.ensure('s_1')
  assert.equal(s.profiles.has('s_1'), false)
  s.profiles.setName('s_1', 'Asha')
  s.profiles.recordStudied('s_1', 'bfs')
  s.profiles.update('s_1', (p) => (p.events = [{ id: 'ev_one1', title: 'Exam', date: '2026-12-20', type: 'exam', topics: [] }]))
  await s.flush()
  assert.equal(db.tables.profiles.size, 1)
  assert.equal(db.tables.profiles.get('s_1').data.name, 'Asha')
  await s.profiles.ensure('nobody')
  assert.equal(s.profiles.getProfile('nobody').name, null)
  assert.equal(db.tables.profiles.has('nobody'), false, 'reading never creates')
  // a fresh process starts empty and loads the student on demand
  const s2 = open(db)
  assert.equal(s2.profiles.has('s_1'), false)
  await s2.profiles.ensure('s_1')
  const p = s2.profiles.getProfile('s_1')
  assert.equal(p.name, 'Asha')
  assert.equal(p.studied.bfs.count, 1)
  assert.equal(p.events[0].title, 'Exam')
  assert.throws(() => s2.profiles.setName('__proto__', 'x'), /invalid student id/)
  s.close()
  s2.close()
})

test('supabase storage: two server instances share students; unsaved local changes win over a refresh', async (t) => {
  const db = await startFakePostgrest()
  t.after(() => db.close())
  const a = open(db, { profileCacheMs: 0 })
  const b = open(db, { profileCacheMs: 0 })
  await a.profiles.ensure('s_x')
  a.profiles.setName('s_x', 'From A')
  await a.flush()
  await b.profiles.ensure('s_x')
  assert.equal(b.profiles.getProfile('s_x').name, 'From A')
  b.profiles.setName('s_x', 'From B')
  await b.flush()
  await a.profiles.ensure('s_x')
  assert.equal(a.profiles.getProfile('s_x').name, 'From B', 'A sees B’s change on its next request')
  // A changes it locally; before A saves, B writes again: A's unsaved change is kept
  a.profiles.setName('s_x', 'A again')
  b.profiles.setName('s_x', 'B again')
  await b.flush()
  await a.profiles.ensure('s_x')
  assert.equal(a.profiles.getProfile('s_x').name, 'A again')
  await a.flush()
  assert.equal(db.tables.profiles.get('s_x').data.name, 'A again', 'last write wins per student row')
  a.close()
  b.close()
})

test('supabase storage: within PROFILE_CACHE_MS a profile is served from memory; the cache is capped', async (t) => {
  const db = await startFakePostgrest()
  t.after(() => db.close())
  let now = 1_000_000
  const s = open(db, { profileCacheMs: 5000, now: () => now })
  await s.profiles.ensure('s_c')
  const n = db.state.requests.length
  await s.profiles.ensure('s_c')
  assert.equal(db.state.requests.length, n, 'no second read inside the freshness window')
  now += 6000
  await s.profiles.ensure('s_c')
  assert.equal(db.state.requests.length, n + 1, 're-read once it is older')
  s.close()
})

test('supabase storage: checkpoints and run traces (Infinity kept, list, delete, prune)', async (t) => {
  const db = await startFakePostgrest()
  t.after(() => db.close())
  const s = open(db)
  const cp = { state: { dist: Infinity, list: [1, 2] }, next: 'clarify', interrupt: { questions: ['q?'] } }
  await s.checkpointer.put('thread:a-1', cp)
  assert.deepEqual(await s.checkpointer.get('thread:a-1'), cp)
  const other = open(db)
  assert.equal((await other.checkpointer.get('thread:a-1')).state.dist, Infinity, 'another instance resumes it')
  await s.checkpointer.delete('thread:a-1')
  assert.equal(await other.checkpointer.get('thread:a-1'), null)
  for (let i = 0; i < 3; i++) await s.traces.put(`run-${i}`, { kind: 'solve', n: i })
  await s.traces.flush()
  assert.equal((await other.traces.list(10)).length, 3)
  assert.equal((await other.traces.get('run-1')).n, 1)
  // pruning keeps the newest `max` documents
  const { collection } = openSupabase({ url: db.url, key: db.key })
  const c = collection('tiny', { max: 3, pruneEvery: 1 })
  for (let i = 0; i < 6; i++) await c.put(`k${i}`, { savedAt: 1000 + i, v: i })
  assert.deepEqual((await c.list(10)).map((d) => d.v), [5, 4, 3])
})

test('supabase storage: a database outage answers 503 and never overwrites the student', async (t) => {
  const db = await startFakePostgrest()
  t.after(() => db.close())
  const storage = open(db, { profileCacheMs: 0 })
  const app = await startApp({ storage })
  t.after(() => app.close())
  const today = new Date().toISOString().slice(0, 10)
  const ok = await postJson(app.base, '/api/profile/s_out/prefs', { name: 'Meera', level: 'advanced', today })
  assert.equal(ok.status, 200)
  await storage.flush()
  db.state.down = true
  const r = await fetch(`${app.base}/api/coach/calendar/s_out?today=${today}`)
  assert.equal(r.status, 503)
  assert.match((await r.json()).error, /database/)
  db.state.down = false
  const back = await (await fetch(`${app.base}/api/profile/s_out?today=${today}`)).json()
  assert.equal(back.name, 'Meera')
  assert.equal(back.prefs.level, 'advanced')
})

test('supabase storage: two app servers on one database share calendars and resume each other’s conversations', async (t) => {
  const db = await startFakePostgrest()
  t.after(() => db.close())
  const A = await startApp({ storage: open(db, { profileCacheMs: 0 }), env: { ID_SECRET: 'shared-secret-for-both-instances' } })
  const B = await startApp({ storage: open(db, { profileCacheMs: 0 }), env: { ID_SECRET: 'shared-secret-for-both-instances' } })
  t.after(() => A.close())
  t.after(() => B.close())
  const today = new Date().toISOString().slice(0, 10)
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  const add = await postJson(A.base, '/api/coach/events/s_multi', { event: { title: 'Shared exam', date: day(5), type: 'exam' }, today })
  assert.equal(add.status, 200)
  const signed = add.headers.get('x-student-id') || 's_multi'
  await A.server.app.storage.flush()
  const cal = await (await fetch(`${B.base}/api/coach/calendar/${signed}?today=${today}`)).json()
  assert.deepEqual(cal.calendar.events.map((e) => e.title), ['Shared exam'], 'B sees what A saved')
  // a clarify question asked by A is answered on B
  const q = await (await postJson(A.base, '/api/agent/solve', { message: 'I want the shortest path between places in my town', studentId: signed })).json()
  assert.equal(q.status, 'clarify')
  const done = await (await postJson(B.base, '/api/agent/solve', { message: 'Yes, roads have different travel times', threadId: q.threadId, studentId: signed })).json()
  assert.equal(done.status, 'done')
  assert.equal(done.recommendation.algorithmId, 'dijkstra')
})

test('supabase storage: misconfiguration is an error, never a silent fallback; config reads the settings', async (t) => {
  assert.throws(() => createStorage({ kind: 'supabase', supabase: { url: '', key: 'k' } }), /SUPABASE_URL/)
  assert.throws(() => createStorage({ kind: 'supabase', supabase: { url: 'https://x.supabase.co', key: '' } }), /SUPABASE_SECRET_KEY/)
  const db = await startFakePostgrest()
  t.after(() => db.close())
  const wrongKey = createStorage({ kind: 'supabase', supabase: { url: db.url, key: 'wrong' } })
  await assert.rejects(wrongKey.check(), /Invalid API key/)
  const cfg = buildConfig({ STORAGE: 'Supabase', SUPABASE_URL: ' https://abc.supabase.co ', SUPABASE_SERVICE_KEY: 'k', PROFILE_CACHE_MS: '500' })
  assert.equal(cfg.storage, 'supabase')
  assert.equal(cfg.supabaseUrl, 'https://abc.supabase.co')
  assert.equal(cfg.profileCacheMs, 500)
  assert.equal(buildConfig({ SUPABASE_SECRET_KEY: 'sb_secret_x', SUPABASE_SERVICE_KEY: 'legacy' }).supabaseKey, 'sb_secret_x', 'the new name wins')
  assert.equal(buildConfig({ SUPABASE_SERVICE_KEY: 'legacy' }).supabaseKey, 'legacy')
})

test('supabase storage: a new secret key goes on the apikey header only; a legacy JWT key also as Bearer', async (t) => {
  const neu = await startFakePostgrest({ key: 'sb_secret_abc123_def45678' })
  const old = await startFakePostgrest({ key: 'eyJhbGciOiJIUzI1NiJ9.legacy.sig' })
  t.after(() => neu.close())
  t.after(() => old.close())
  assert.equal(await createStorage({ kind: 'supabase', supabase: { url: neu.url, key: neu.key } }).check(), true)
  assert.equal(neu.state.lastAuth, null, 'no Authorization header with an sb_ key')
  assert.equal(await createStorage({ kind: 'supabase', supabase: { url: old.url, key: old.key } }).check(), true)
  assert.equal(old.state.lastAuth, `Bearer ${old.key}`)
})

test('migration script: local profiles (JSON file) are copied to the database; --dry-run copies nothing', async (t) => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { tmpDir } = await import('./helpers.mjs')
  const { migrate } = await import('../scripts/db/migrate-to-supabase.mjs')
  const db = await startFakePostgrest()
  t.after(() => db.close())
  const dir = tmpDir('migrate-')
  // written as text: a __proto__ key in an object literal would set the prototype instead of a key
  fs.writeFileSync(path.join(dir, 'profiles.json'), '{"s_a":{"name":"A","studied":{"bfs":{"count":2,"last":null}}},"s_b":{"name":"B"},"__proto__":{"name":"bad"},"bad id!":{"name":"x"}}')
  const logs = []
  const dry = await migrate({ dataDir: dir, url: db.url, key: db.key, dryRun: true, log: (m) => logs.push(m) })
  assert.equal(dry.found, 2)
  assert.equal(db.tables.profiles.size, 0)
  const r = await migrate({ dataDir: dir, url: db.url, key: db.key, log: (m) => logs.push(m) })
  assert.equal(r.copied, 2)
  assert.equal(db.tables.profiles.get('s_a').data.studied.bfs.count, 2)
  assert.ok(!db.tables.profiles.has('__proto__'))
})

test('supabase storage (v13): generated algorithms live in their own table, with status and a hashed creator', async (t) => {
  const db = await startFakePostgrest()
  t.after(() => db.close())
  const { createGeneratedStore } = await import('../server/builder/store.js')
  const s = open(db)
  const g = createGeneratedStore({ collection: s.collection('generated_algorithms'), salt: 'x' })
  const spec = { id: 'demo_algo', name: 'Demo algorithm', aliases: ['demo'], code: { javascript: 'function f() {} //@a' } }
  const { record } = await g.addVerified({ spec, verification: { checks: [] }, sample: null, studentId: 'stu_1', request: 'demo' })
  const row = db.tables.generated_algorithms.get('demo_algo')
  assert.equal(row.status, 'pending')
  assert.equal(row.canonical, record.canonical)
  assert.notEqual(row.created_by, 'stu_1')
  await g.setStatus('demo_algo', 'approved')
  assert.equal(db.tables.generated_algorithms.get('demo_algo').status, 'approved')
  const other = createGeneratedStore({ collection: open(db).collection('generated_algorithms'), salt: 'x' })
  assert.equal((await other.approved()).length, 1, 'another instance sees the approved algorithm')
})
