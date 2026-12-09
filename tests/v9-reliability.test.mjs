import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { startApp, postJson, raw, tmpDir, mockLLM } from './helpers.mjs'
import { createProfileStore } from '../server/memory/store.js'
import { createRateLimiter, clientKey, routeClass } from '../server/http/rateLimit.js'
import { createRouter } from '../server/llm/router.js'
import { parseDotEnv, num, buildConfig } from '../server/config.js'
import { createKeyedLock, isLocalRequest } from '../server/http/routes.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OLD_FILE = { s_old: { id: 's_old', name: 'Ann', createdAt: '2025-01-01T00:00:00.000Z', studied: { bubble_sort: { count: 2, last: '2025-01-02T00:00:00.000Z' } }, recommended: [{ algoId: 'dijkstra', problem: 'route', at: '2025-01-03T00:00:00.000Z' }], tutorQuestions: { bubble_sort: 3 } } }

// ---------------------------------------------------------------- profile store
test('store: an old v8 profiles.json loads unchanged and is re-saved in the same format', async () => {
  const dir = tmpDir()
  fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify(OLD_FILE, null, 2))
  const s = createProfileStore(dir)
  const p = s.getProfile('s_old')
  assert.equal(p.name, 'Ann')
  assert.deepEqual(p.struggles, ['bubble_sort'])
  s.setName('s_old', 'Ann')
  await s.flush()
  assert.equal(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'), JSON.stringify(OLD_FILE, null, 2))
})

test('C3: a corrupt profiles.json is quarantined, never overwritten', async () => {
  const dir = tmpDir()
  const truncated = '{"s_1":{"id":"s_1","name":"Ann","studied":{},"recommended":[],"tutorQuestions":{}},"s_2":{"id":'
  fs.writeFileSync(path.join(dir, 'profiles.json'), truncated)
  const logs = []
  const s = createProfileStore(dir, { log: (l) => logs.push(l) })
  const q = s.status().quarantined
  assert.match(path.basename(q), /^profiles\.corrupt-.+\.json$/)
  assert.equal(fs.readFileSync(q, 'utf8'), truncated, 'the corrupt bytes are kept for recovery')
  s.recordStudied('s_9', 'bubble_sort')
  await s.flush()
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'))), ['s_9'])
  assert.equal(fs.readFileSync(q, 'utf8'), truncated)
  assert.ok(logs.some((l) => l.level === 'error'))
})

test('store: malformed entries are skipped, valid ones kept', () => {
  const dir = tmpDir()
  fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify({ ...OLD_FILE, 'bad id!': {}, s_null: null, s_arr: [1], __proto__x: 5 }))
  const s = createProfileStore(dir)
  assert.equal(s.size(), 1)
  assert.equal(s.status().skipped, 4)
})

test('H3: continuous writes are still saved within the max wait', async () => {
  const dir = tmpDir()
  const s = createProfileStore(dir, { debounceMs: 100, maxWaitMs: 400 })
  const file = path.join(dir, 'profiles.json')
  const t0 = Date.now()
  let savedAt = null
  while (Date.now() - t0 < 1200) {
    s.recordStudied('s_1', 'bubble_sort') // every 30 ms: a pure trailing debounce would never fire
    if (!savedAt && fs.existsSync(file)) savedAt = Date.now() - t0
    await sleep(30)
  }
  assert.ok(savedAt !== null && savedAt < 800, `first save after ${savedAt} ms`)
  await s.flush()
  assert.ok(s.status().writes >= 2)
})

test('H4: GET does not create a profile; PROFILE_LIMIT caps new profiles', async () => {
  const store = createProfileStore(tmpDir(), { limit: 1 })
  const app = await startApp({ store })
  try {
    const r = await fetch(app.base + '/api/profile/ghost1')
    assert.equal(r.status, 200)
    assert.equal((await r.json()).id, 'ghost1')
    assert.equal(store.size(), 0)
    assert.equal((await postJson(app.base, '/api/profile/first/name', { name: 'A' })).status, 200)
    const second = await postJson(app.base, '/api/profile/second/name', { name: 'B' })
    assert.equal(second.status, 503)
    assert.equal((await second.json()).error, 'Profile limit reached on this server.')
    assert.equal((await postJson(app.base, '/api/profile/first/studied', { algoId: 'bubble_sort' })).status, 200, 'existing profiles still update')
  } finally {
    await app.close()
  }
})

test('readiness: a real failed save makes /api/health/ready 503, and it recovers', async () => {
  const dir = tmpDir()
  const store = createProfileStore(dir, { debounceMs: 10, maxWaitMs: 50, retryMs: 100 })
  fs.mkdirSync(path.join(dir, 'profiles.json.tmp')) // a directory squatting on the temp-file path
  const app = await startApp({ store })
  try {
    assert.equal((await fetch(app.base + '/api/health/ready')).status, 200)
    await postJson(app.base, '/api/profile/s_1/name', { name: 'A' })
    await sleep(150)
    const bad = await fetch(app.base + '/api/health/ready')
    assert.equal(bad.status, 503)
    assert.match((await bad.json()).reason, /last save failed/)
    fs.rmdirSync(path.join(dir, 'profiles.json.tmp'))
    await sleep(300)
    assert.equal((await fetch(app.base + '/api/health/ready')).status, 200)
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8')).s_1.name, 'A')
  } finally {
    await app.close()
  }
})

test('L2: SIGTERM in a real child process flushes pending profile changes', { skip: process.platform === 'win32' && 'Windows has no POSIX signals (child.kill() terminates without a handler)' }, async () => {
  const dir = tmpDir()
  // STORAGE=json: this test checks the JSON file (v10 defaults to SQLite where available; see v10-storage tests)
  const child = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, STORAGE: 'json', PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, LOG_LEVEL: 'info', GEMINI_API_KEY: '', GROQ_API_KEY: '', OPENROUTER_API_KEY: '', CEREBRAS_API_KEY: '', MISTRAL_API_KEY: '', LLM_PROVIDER: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  const port = await new Promise((resolve, reject) => {
    child.stdout.on('data', (c) => {
      out += c
      const m = out.match(/"msg":"listening"[^\n]*"port":(\d+)/)
      if (m) resolve(Number(m[1]))
    })
    child.on('exit', () => reject(new Error(`exited early: ${out}`)))
  })
  assert.match(out, new RegExp(`127\\.0\\.0\\.1:${port}`), 'startup log prints the actual bound port')
  const r = await postJson(`http://127.0.0.1:${port}`, '/api/profile/s_sig/name', { name: 'Saved on SIGTERM' })
  assert.equal(r.status, 200)
  child.kill('SIGTERM') // well inside the 100 ms debounce
  const code = await new Promise((r) => child.on('exit', r))
  assert.equal(code, 0)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8')).s_sig.name, 'Saved on SIGTERM')
})

// ---------------------------------------------------------------- rate limits
test('M6: token buckets per client and class, with a fake clock, sweep and Retry-After', () => {
  let t = 0
  const lim = createRateLimiter({ agent: { capacity: 40, windowMs: 300000 }, rescore: { capacity: 300, windowMs: 60000 } }, { now: () => t, sweepEveryMs: 1000 })
  for (let i = 0; i < 40; i++) assert.equal(lim.take('agent', 'a').ok, true)
  const denied = lim.take('agent', 'a')
  assert.equal(denied.ok, false)
  assert.equal(denied.retryAfterSec, 8) // one token per 7.5 s
  assert.equal(lim.take('agent', 'b').ok, true, 'other clients are unaffected')
  assert.equal(lim.take('rescore', 'a').ok, true, 'other classes are unaffected')
  t += 7500
  assert.equal(lim.take('agent', 'a').ok, true)
  assert.equal(lim.take('agent', 'a').ok, false)
  t += 400000
  lim.sweep()
  assert.equal(lim.size(), 0, 'idle (refilled) buckets are swept')
  assert.equal(routeClass('GET', '/api/catalog'), null)
  assert.equal(routeClass('POST', '/api/agent/solve'), 'agent')
  assert.equal(routeClass('POST', '/api/rescore'), 'rescore')
  assert.equal(routeClass('POST', '/api/profile/x/name'), 'write')
  const req = { headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }, socket: { remoteAddress: '127.0.0.1' } }
  assert.equal(clientKey(req, false), '127.0.0.1')
  assert.equal(clientKey(req, true), '203.0.113.7')
})

test('M6: HTTP 429 carries Retry-After; reads are unlimited', async () => {
  const app = await startApp({ env: { RATE_LIMIT_WRITE_MAX: '2' } })
  try {
    assert.equal((await postJson(app.base, '/api/profile/a/name', { name: 'x' })).status, 200)
    assert.equal((await postJson(app.base, '/api/profile/a/name', { name: 'x' })).status, 200)
    const r = await postJson(app.base, '/api/profile/a/name', { name: 'x' })
    assert.equal(r.status, 429)
    assert.ok(Number(r.headers.get('retry-after')) >= 1)
    assert.equal((await r.json()).error, 'Too many requests. Please wait a few minutes.')
    for (let i = 0; i < 50; i++) assert.equal((await fetch(app.base + '/api/health')).status, 200)
  } finally {
    await app.close()
  }
})

// ---------------------------------------------------------------- validation
test('M3: request validation returns 400 { error, requestId } instead of 500', async () => {
  const app = await startApp()
  try {
    const cases = [
      ['/api/agent/tutor', { algoId: 'bubble_sort', input: { values: [3, 1, 2] }, question: 'why', history: [null] }, /history\[0\]/],
      ['/api/agent/tutor', { algoId: 'bubble_sort', stepIndex: 'three' }, /stepIndex/],
      ['/api/agent/tutor', { algoId: 'bubble_sort', history: 'no' }, /history must be an array/],
      ['/api/rescore', { problemType: 'shortest_path', constraints: { weighted: 'yes' } }, /constraints.weighted must be a boolean/],
      ['/api/rescore', { problemType: '__proto__' }, /unknown problemType/],
      ['/api/agent/solve', { message: 42 }, /message must be a string/],
      ['/api/agent/solve', { message: 'hi', threadId: '../../x' }, /threadId/],
      ['/api/agent/solve', { message: 'hi', studentId: 'bad id' }, /studentId/],
      ['/api/agent/solve', [1, 2], /JSON body must be an object/],
      ['/api/profile/abc/name', { name: 5 }, /name must be a string/],
    ]
    for (const [p, body, re] of cases) {
      const r = await postJson(app.base, p, body)
      const j = await r.json()
      assert.equal(r.status, 400, `${p} ${JSON.stringify(body)} → ${r.status} ${JSON.stringify(j)}`)
      assert.match(j.error, re)
      assert.match(j.requestId, /^[0-9a-f-]{36}$/)
    }
    // constraints are filtered to the family's known keys
    const ok = await postJson(app.base, '/api/rescore', { problemType: 'shortest_path', constraints: { weighted: true, bogus: 1, needStable: true } })
    const j = await ok.json()
    assert.equal(ok.status, 200)
    assert.equal(j.scoring.constraints.bogus, undefined)
    assert.equal(j.scoring.constraints.needStable, undefined)
    // a valid tutor history still works
    const t = await postJson(app.base, '/api/agent/tutor', { algoId: 'bubble_sort', input: { values: [3, 1, 2] }, question: 'why', history: [{ role: 'student', text: 'hi' }] })
    assert.equal(t.status, 200)
  } finally {
    await app.close()
  }
})

// ---------------------------------------------------------------- code review endpoint
test('Code Review endpoint: same behaviour and messages as v8, plus type checks', async () => {
  const app = await startApp()
  const code = '#include <stdio.h>\nvoid bubbleSort(int a[], int n) { for(int i=0;i<n-1;i++) for(int j=0;j<n-i-1;j++) if(a[j]>a[j+1]) { int temp=a[j]; a[j]=a[j+1]; a[j+1]=temp; } }\nint main(void){int a[5]={5,4,3,2,1}; bubbleSort(a,5); return 0;}'
  try {
    const ok = await postJson(app.base, '/api/agent/analyze-code', { question: 'Sort 5000 numbers in ascending order', code, studentId: 's_1' })
    const j = await ok.json()
    assert.equal(ok.status, 200)
    assert.equal(j.status, 'analyzed')
    assert.match(j.detected.name, /Bubble Sort/)
    assert.equal(j.metrics.length, 15)
    assert.equal(j.agents.length, 5)
    for (const k of ['status', 'language', 'generatedAt', 'agents', 'assignment', 'detected', 'recommendation', 'alternatives', 'metrics', 'issues', 'limitations', 'summary']) assert.ok(k in j, k)
    for (const body of [{ question: '', code }, { question: 'Sort', code: '   ' }, {}]) {
      const r = await postJson(app.base, '/api/agent/analyze-code', body)
      assert.equal(r.status, 400)
      assert.equal((await r.json()).error, 'Both assignment question and C code are required.')
    }
    const typed = await postJson(app.base, '/api/agent/analyze-code', { question: ['a'], code: { x: 1 } })
    assert.equal(typed.status, 400, 'CR1: non-string fields are refused, not analysed as "[object Object]"')
    const long = await postJson(app.base, '/api/agent/analyze-code', { question: 'Sort '.repeat(5000), code: code + '\n' + '// pad\n'.repeat(9000) })
    assert.equal(long.status, 200, 'over-long fields are truncated, not refused')
    const textPlain = await fetch(app.base + '/api/agent/analyze-code', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ question: 'q', code }) })
    assert.equal(textPlain.status, 415)
  } finally {
    await app.close()
  }
})

// ---------------------------------------------------------------- deadline
test('M7: the router never starts a provider call with ≤250 ms left and shortens calls to the deadline', async () => {
  let calls = 0
  const hang = (url, init) => {
    calls++
    return new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
  }
  const entry = { id: 'x', name: 'groq', kind: 'openai', label: 'Groq', baseURL: 'http://x', model: 'm', apiKey: 'k', rpm: 100, keyHint: '…k' }
  const router = createRouter([entry], { fetchImpl: hang, timeoutMs: 30000, maxWaitMs: 0 })
  const r0 = await router.chat({ system: 's', messages: [{ role: 'user', content: 'hi' }], deadline: Date.now() + 200 })
  assert.equal(r0.isMock, true)
  assert.equal(calls, 0, 'no call started with ≤250 ms left')
  const t0 = Date.now()
  const r1 = await router.chat({ system: 's', messages: [{ role: 'user', content: 'hi' }], deadline: Date.now() + 700 })
  const took = Date.now() - t0
  assert.equal(r1.isMock, true)
  assert.equal(calls, 1)
  assert.ok(took < 2000, `degraded to offline rules in ${took} ms instead of the 30 s provider timeout`)
  assert.ok(router.status().stats.deadlineFallbacks >= 1)
})

// ---------------------------------------------------------------- conversations
test('M4/L4: server-generated thread ids, per-thread lock, finished threads freed', async () => {
  const app = await startApp()
  try {
    const r = await postJson(app.base, '/api/agent/solve', { message: 'I run a food delivery service and want the fastest route from the kitchen to customers. Travel times are in minutes.' })
    const j = await r.json()
    assert.equal(j.status, 'done')
    assert.match(j.threadId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    const again = await postJson(app.base, '/api/agent/solve', { message: 'sort 100000 student records, ties must keep order', threadId: j.threadId })
    assert.equal((await again.json()).status, 'done', 'a finished thread starts fresh')
    // clarify threads are kept until answered
    const c = await (await postJson(app.base, '/api/agent/solve', { message: 'I want the shortest path between places in my town' })).json()
    assert.equal(c.status, 'clarify')
    const d = await (await postJson(app.base, '/api/agent/solve', { message: 'yes, travel time in minutes', threadId: c.threadId })).json()
    assert.equal(d.status, 'done')
  } finally {
    await app.close()
  }
  const lock = createKeyedLock()
  let active = 0
  let maxActive = 0
  const job = () => lock.run('t', async () => { active++; maxActive = Math.max(maxActive, active); await sleep(20); active-- })
  await Promise.all([job(), job(), job(), lock.run('other', async () => {})])
  assert.equal(maxActive, 1)
  assert.equal(lock.size(), 0)
})

test('concurrent requests on one thread are serialised end to end', async () => {
  let inFlight = 0
  let maxInFlight = 0
  const base = mockLLM()
  const slow = { ...base, chat: async (a) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await sleep(5); try { return await base.chat(a) } finally { inFlight-- } } }
  const app = await startApp({ llm: slow })
  try {
    const msg = { message: 'sort 1000 student records, ties must keep order', threadId: 'shared-thread' }
    const rs = await Promise.all([postJson(app.base, '/api/agent/solve', msg), postJson(app.base, '/api/agent/solve', msg)])
    for (const r of rs) assert.equal((await r.json()).status, 'done')
    assert.equal(maxInFlight, 1)
  } finally {
    await app.close()
  }
})

// ---------------------------------------------------------------- observability
test('L1: X-Request-Id, access log, metrics for local clients only', async () => {
  const app = await startApp()
  try {
    await fetch(app.base + '/api/health')
    await fetch(app.base + '/api/catalog')
    const m = await fetch(app.base + '/api/metrics')
    assert.equal(m.status, 200)
    const j = await m.json()
    assert.ok(j.routes['GET /api/health'].count >= 1)
    for (const k of ['p50', 'p95', 'p99']) assert.equal(typeof j.routes['GET /api/catalog'][k], 'number')
    const fwd = await raw(app.base, { path: '/api/metrics', headers: { 'x-forwarded-for': '203.0.113.9' } })
    assert.equal(fwd.status, 403)
    const fwdLocal = await raw(app.base, { path: '/api/metrics', headers: { 'x-forwarded-for': '127.0.0.1, ::1' } })
    assert.equal(fwdLocal.status, 200)
    const log = app.logger.lines.find((l) => l.msg === 'request' && l.route === 'GET /api/catalog')
    assert.ok(log && log.requestId && log.status === 200 && typeof log.ms === 'number')
  } finally {
    await app.close()
  }
  assert.equal(isLocalRequest({ socket: { remoteAddress: '10.0.0.5' }, headers: {} }), false)
  assert.equal(isLocalRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: {} }), true)
  assert.equal(isLocalRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '127.0.0.1, 8.8.8.8' } }), false)
})

// ---------------------------------------------------------------- .env parsing
test('.env parsing: inline comments, quotes, CRLF; numbers never NaN', () => {
  const env = parseDotEnv('# c\r\nA=1 # comment\r\nB="x # not a comment"\r\nC=\'single\'\r\nexport D=4\r\nE=a#b\r\n\r\nBAD LINE\r\nF=\r\n')
  assert.deepEqual(env, { A: '1', B: 'x # not a comment', C: 'single', D: '4', E: 'a#b', F: '' })
  assert.equal(num('abc', 7), 7)
  assert.equal(num('', 7), 7)
  assert.equal(num('12 # x', 7), 7)
  assert.equal(num('-5', 7, { min: 0 }), 7)
  assert.equal(num('2.5', 7, { int: true }), 2)
  const cfg = buildConfig({ PORT: 'eighty', RATE_LIMIT_MAX: 'lots', LLM_TIMEOUT_MS: 'NaN', AGENT_DEADLINE_MS: '' })
  assert.equal(cfg.port, 8787)
  assert.equal(cfg.rateLimit.classes.agent.capacity, 40)
  assert.equal(cfg.llmRouter.timeoutMs, 30000)
  assert.equal(cfg.agentDeadlineMs, 90000)
  for (const v of JSON.stringify(cfg).match(/null/g) || []) assert.fail(`config has a null/NaN value: ${v}`)
})
