// v10 durable storage: both backends (SQLite via node:sqlite, JSON files) pass the same contract.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createStorage, sqliteAvailable } from '../server/storage/index.js'
import { encode, decode } from '../server/storage/codec.js'
import { buildConfig } from '../server/config.js'
import { tmpDir, startApp, postJson } from './helpers.mjs'

const KINDS = sqliteAvailable() ? ['sqlite', 'json'] : ['json']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

test('codec keeps Infinity, -Infinity and NaN', () => {
  const v = decode(encode({ a: Infinity, b: [-Infinity, 1], c: { d: NaN }, e: 'x' }))
  assert.equal(v.a, Infinity)
  assert.equal(v.b[0], -Infinity)
  assert.ok(Number.isNaN(v.c.d))
  assert.equal(v.e, 'x')
})

for (const kind of KINDS) {
  test(`storage contract (${kind}): profiles persist across a reopen`, async () => {
    const dir = tmpDir()
    let s = createStorage({ kind, dataDir: dir })
    assert.equal(s.kind, kind)
    assert.equal(s.profiles.has('s_1'), false)
    s.profiles.setName('s_1', 'Asha')
    s.profiles.recordStudied('s_1', 'bfs')
    s.profiles.recordRecommendation('s_1', 'dijkstra', 'route')
    s.profiles.recordTutorQuestion('s_1', 'bfs')
    assert.equal(s.profiles.getProfile('nobody').studied.bfs, undefined)
    assert.equal(s.profiles.has('nobody'), false, 'reading never creates')
    await s.flush()
    s.close()
    s = createStorage({ kind, dataDir: dir })
    const p = s.profiles.getProfile('s_1')
    assert.equal(p.name, 'Asha')
    assert.equal(p.studied.bfs.count, 1)
    assert.equal(p.recommended[0].algoId, 'dijkstra')
    assert.equal(p.tutorQuestions.bfs, 1)
    assert.equal(s.profiles.size(), 1)
    assert.throws(() => s.profiles.setName('__proto__', 'x'), /invalid student id/)
    s.close()
  })

  test(`storage contract (${kind}): checkpoints put/get/delete, TTL, survive a reopen`, async () => {
    const dir = tmpDir()
    let t = 1000
    let s = createStorage({ kind, dataDir: dir, checkpointTtlMs: 5000, now: () => t })
    const cp = { state: { x: Infinity, list: [1, 2] }, next: 'clarify', interrupt: { questions: ['q?'] } }
    await s.checkpointer.put('thread:a-1', cp)
    assert.deepEqual(await s.checkpointer.get('thread:a-1'), cp)
    assert.equal(await s.checkpointer.get('missing'), null)
    s.close()
    s = createStorage({ kind, dataDir: dir, checkpointTtlMs: 5000, now: () => t })
    assert.equal((await s.checkpointer.get('thread:a-1')).state.x, Infinity, 'survives a reopen')
    t += 6000
    assert.equal(await s.checkpointer.get('thread:a-1'), null, 'expired after the TTL')
    await s.checkpointer.put('b', cp)
    await s.checkpointer.delete('b')
    assert.equal(await s.checkpointer.get('b'), null)
    s.close()
  })

  test(`storage contract (${kind}): run traces put/get/list`, async () => {
    const dir = tmpDir()
    let t = 0
    const s = createStorage({ kind, dataDir: dir, now: () => ++t })
    await s.traces.put('r1', { runId: 'r1', events: [{ type: 'node', node: 'memory' }], cost: Infinity })
    await s.traces.put('r2', { runId: 'r2', events: [] })
    assert.equal((await s.traces.get('r1')).events[0].node, 'memory')
    assert.equal((await s.traces.get('r1')).cost, Infinity)
    assert.equal(await s.traces.get('nope'), null)
    assert.deepEqual((await s.traces.list(10)).map((r) => r.runId), ['r2', 'r1'], 'newest first')
    // writes are batched: a pending trace is readable at once, and flush() puts it on disk
    await s.traces.put('r3', { runId: 'r3', events: [] })
    assert.equal(s.traces.pending(), 1)
    assert.equal((await s.traces.get('r3')).runId, 'r3')
    await s.flush()
    assert.equal(s.traces.pending(), 0)
    s.close()
    const again = createStorage({ kind, dataDir: dir })
    assert.equal((await again.traces.get('r3')).runId, 'r3', 'survives a reopen after flush()')
    again.close()
  })
}

if (sqliteAvailable()) {
  test('migration: data/profiles.json is imported into SQLite once and kept as a backup', async () => {
    const dir = tmpDir()
    const json = { s_old: { id: 's_old', name: 'Old', createdAt: '2025-01-01T00:00:00.000Z', studied: { bfs: { count: 2, last: null } }, recommended: [], tutorQuestions: {} }, '__proto__x': 5 }
    fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify(json))
    let s = createStorage({ kind: 'sqlite', dataDir: dir })
    assert.equal(s.kind, 'sqlite')
    assert.equal(s.profiles.getProfile('s_old').name, 'Old')
    assert.equal(s.profiles.getProfile('s_old').studied.bfs.count, 2)
    assert.equal(s.status().migration.imported, 1)
    assert.equal(s.status().migration.skipped, 1)
    s.profiles.setName('s_old', 'Renamed')
    await s.flush()
    s.close()
    assert.ok(fs.existsSync(path.join(dir, 'profiles.json')), 'JSON file kept as a backup')
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8')).s_old.name, 'Old', 'backup untouched')
    // a second start does not import again (the rename is not overwritten by the old JSON)
    s = createStorage({ kind: 'sqlite', dataDir: dir })
    assert.equal(s.profiles.getProfile('s_old').name, 'Renamed')
    s.close()
  })

  test('migration: a corrupt profiles.json is left untouched and not imported', () => {
    const dir = tmpDir()
    fs.writeFileSync(path.join(dir, 'profiles.json'), '{"s_1": {"name": "tru')
    const s = createStorage({ kind: 'sqlite', dataDir: dir })
    assert.equal(s.profiles.size(), 0)
    assert.match(s.status().migration.error, /JSON|Unexpected|Unterminated/i)
    assert.equal(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'), '{"s_1": {"name": "tru')
    s.close()
  })

  test('SQLite: SIGTERM in a real child process flushes pending profile changes', { skip: process.platform === 'win32' && 'Windows has no POSIX signals' }, async () => {
    const dir = tmpDir()
    const child = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, STORAGE: 'sqlite', PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, LOG_LEVEL: 'info', GEMINI_API_KEY: '', GROQ_API_KEY: '', OPENROUTER_API_KEY: '', CEREBRAS_API_KEY: '', MISTRAL_API_KEY: '', LLM_PROVIDER: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stderr.on('data', (c) => (err += c))
    const port = await new Promise((resolve, reject) => {
      child.stdout.on('data', (c) => {
        out += c
        const m = out.match(/"msg":"listening"[^\n]*"port":(\d+)/)
        if (m) resolve(Number(m[1]))
      })
      child.on('exit', () => reject(new Error(`exited early: ${out}${err}`)))
    })
    assert.equal((await postJson(`http://127.0.0.1:${port}`, '/api/profile/s_sig/name', { name: 'Saved on SIGTERM' })).status, 200)
    child.kill('SIGTERM')
    assert.equal(await new Promise((r) => child.on('exit', r)), 0)
    assert.doesNotMatch(err, /ExperimentalWarning/, 'the node:sqlite experimental warning is not printed')
    const s = createStorage({ kind: 'sqlite', dataDir: dir })
    assert.equal(s.profiles.getProfile('s_sig').name, 'Saved on SIGTERM')
    s.close()
  })
}

test('config: STORAGE accepts auto | sqlite | json, anything else means auto', () => {
  assert.equal(buildConfig({}).storage, 'auto')
  assert.equal(buildConfig({ STORAGE: 'JSON' }).storage, 'json')
  assert.equal(buildConfig({ STORAGE: 'sqlite' }).storage, 'sqlite')
  assert.equal(buildConfig({ STORAGE: 'mongo' }).storage, 'auto')
})

for (const kind of KINDS) {
  test(`a paused clarify conversation survives a server restart (${kind})`, async () => {
    const dir = tmpDir()
    let storage = createStorage({ kind, dataDir: dir })
    let app = await startApp({ storage })
    let r = await (await postJson(app.base, '/api/agent/solve', { message: 'I want the shortest path between places in my town', studentId: 's_restart' })).json()
    assert.equal(r.status, 'clarify')
    const threadId = r.threadId
    await app.close()
    storage.close()
    // "restart": a new process would open the same data directory
    storage = createStorage({ kind, dataDir: dir })
    app = await startApp({ storage })
    try {
      r = await (await postJson(app.base, '/api/agent/solve', { message: 'Yes, roads have different travel times', threadId, studentId: 's_restart' })).json()
      assert.equal(r.status, 'done')
      assert.equal(r.recommendation.algorithmId, 'dijkstra')
      assert.equal(await storage.checkpointer.get(threadId), null, 'finished conversation removed')
    } finally {
      await app.close()
      storage.close()
    }
  })
}
