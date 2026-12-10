// v10: signed student ids with transparent upgrade, ADMIN_TOKEN, run traces, cost accounting.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createIdSigner, loadOrCreateSecret } from '../server/security/ids.js'
import { summarizeUsage, costOf, Budget } from '../server/agents/budget.js'
import { tmpDir, startApp, postJson } from './helpers.mjs'

const SECRET = 'test-secret-0123456789abcdef'

test('ids: sign and verify; a forged signature is refused', () => {
  const s = createIdSigner(SECRET)
  const signed = s.sign('s_abc123')
  assert.match(signed, /^s_abc123-[0-9a-f]{16}$/)
  assert.deepEqual(s.parse(signed), { base: 's_abc123', signed: true })
  assert.deepEqual(s.parse('s_abc123'), { base: 's_abc123', signed: false })
  assert.throws(() => s.parse('s_abc123-0000000000000000'), /signature/)
  assert.throws(() => createIdSigner('short'), /at least 16/)
  assert.equal(s.sign('anonymous'), null)
  assert.equal(s.sign('x'.repeat(48)), null, 'too long to sign within the 64-char id limit')
  assert.notEqual(createIdSigner(SECRET + 'x').sign('s_abc123'), signed)
})

test('ids: the secret is created once in DATA_DIR and reused', () => {
  const dir = tmpDir()
  const a = loadOrCreateSecret(dir)
  assert.equal(loadOrCreateSecret(dir), a)
  assert.ok(a.length >= 32)
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, '.id-secret')).mode & 0o777, 0o600)
})

test('ids: an old unsigned id is upgraded transparently, then protected', async () => {
  const app = await startApp({ env: { ID_SECRET: SECRET } })
  try {
    // old client: unsigned id works and receives the signed id
    let r = await postJson(app.base, '/api/profile/s_old1/name', { name: 'Asha' })
    assert.equal(r.status, 200)
    const signed = r.headers.get('x-student-id')
    assert.equal(signed, createIdSigner(SECRET).sign('s_old1'))
    // still usable unsigned until the signed id is used
    assert.equal((await fetch(`${app.base}/api/profile/s_old1`)).status, 200)
    // the client switches to the signed id: same profile
    r = await fetch(`${app.base}/api/profile/${signed}`)
    assert.equal(r.status, 200)
    const p = await r.json()
    assert.equal(p.name, 'Asha')
    assert.equal(p.id, 's_old1', 'profile key is unchanged')
    assert.equal(p.signedOnly, true)
    // now the unsigned id is refused, a forged one too
    assert.equal((await fetch(`${app.base}/api/profile/s_old1`)).status, 403)
    assert.equal((await postJson(app.base, '/api/agent/solve', { message: 'Sort 5 numbers: 4, 2, 5, 1, 3', studentId: 's_old1' })).status, 403)
    assert.equal((await fetch(`${app.base}/api/profile/s_old1-0123456789abcdef`)).status, 403)
    // agent endpoints accept the signed id and write to the same profile
    r = await postJson(app.base, '/api/agent/solve', { message: 'Sort these 8 marks: 56, 12, 89, 34, 71, 5, 63, 40', studentId: signed })
    assert.equal(r.status, 200)
    assert.equal((await (await fetch(`${app.base}/api/profile/${signed}`)).json()).recommended[0].algoId, 'insertion_sort')
    // a brand-new id gets a signed id on its first request too
    r = await postJson(app.base, '/api/agent/tutor', { algoId: 'bubble_sort', input: { values: [3, 1, 2] }, question: 'why?', studentId: 's_new9' })
    assert.equal(r.headers.get('x-student-id'), createIdSigner(SECRET).sign('s_new9'))
  } finally {
    await app.close()
  }
})

test('ADMIN_TOKEN protects metrics, run traces and provider details; without it they stay local-only', async () => {
  const app = await startApp({ env: { ADMIN_TOKEN: 'tok-123' } })
  try {
    assert.equal((await fetch(`${app.base}/api/metrics`)).status, 401, 'even locally, the token is required')
    assert.equal((await fetch(`${app.base}/api/metrics`, { headers: { authorization: 'Bearer tok-123' } })).status, 200)
    assert.equal((await fetch(`${app.base}/api/metrics`, { headers: { authorization: 'Bearer tok-124' } })).status, 401)
    const run = await (await postJson(app.base, '/api/agent/solve', { message: 'Make 6 rupees with the fewest coins of 1, 3 and 4.' })).json()
    assert.equal((await fetch(`${app.base}/api/runs/${run.runId}`)).status, 401)
    const rec = await (await fetch(`${app.base}/api/runs/${run.runId}`, { headers: { 'x-admin-token': 'tok-123' } })).json()
    assert.equal(rec.kind, 'solve')
    assert.equal(rec.algorithmId, 'coin_change')
    assert.ok(rec.trace.length > 5)
    assert.equal(rec.usageSummary.total.estimated, true)
    const list = await (await fetch(`${app.base}/api/runs`, { headers: { authorization: 'Bearer tok-123' } })).json()
    assert.ok(list.runs.some((r) => r.runId === run.runId))
    assert.equal((await fetch(`${app.base}/api/runs/nope`, { headers: { authorization: 'Bearer tok-123' } })).status, 404)
  } finally {
    await app.close()
  }
  const local = await startApp()
  try {
    assert.equal((await fetch(`${local.base}/api/metrics`)).status, 200, 'v9 behaviour without ADMIN_TOKEN')
    const r = await (await postJson(local.base, '/api/agent/solve', { message: 'Make 6 rupees with the fewest coins of 1, 3 and 4.' })).json()
    assert.equal((await fetch(`${local.base}/api/runs/${r.runId}`)).status, 200)
    assert.equal((await fetch(`${local.base}/api/runs/${r.runId}`, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 403)
  } finally {
    await local.close()
  }
})

test('ADMIN_TOKEN: provider key hints and raw errors are hidden from non-admin health checks', async () => {
  const llm = { isMock: false, provider: 'router', label: 'x', model: 'm', chat: async () => ({ text: '', toolCalls: [] }), status: () => ({ mode: 'online', configured: 1, ready: 1, stats: {}, chain: [{ id: 'g', label: 'Gemini', model: 'm', state: 'ready', key: 'AIza…xyz', lastError: '401 bad key AIzaSECRET', reason: '' }] }) }
  const app = await startApp({ env: { ADMIN_TOKEN: 'tok-123' }, llm })
  try {
    const pub = await (await fetch(`${app.base}/api/health`)).json()
    assert.equal(pub.llm.chain[0].key, null)
    assert.equal(pub.llm.chain[0].lastError, null)
    assert.equal(pub.llm.chain[0].label, 'Gemini', 'what the status menu shows is kept')
    const adm = await (await fetch(`${app.base}/api/health`, { headers: { authorization: 'Bearer tok-123' } })).json()
    assert.equal(adm.llm.chain[0].key, 'AIza…xyz')
  } finally {
    await app.close()
  }
})

test('cost and per-run budgets: free and offline cost 0, paid without a price is unknown, prices apply', () => {
  const usage = [
    { agent: 'solve', provider: 'mock', tokensIn: 100, tokensOut: 50, estimated: true, offline: true },
    { agent: 'solve', provider: 'gemini', tokensIn: 1000, tokensOut: 200, estimated: false, offline: false },
  ]
  const free = summarizeUsage(usage, { paid: new Set(['openai']) })
  assert.equal(free.total.costUsd, 0)
  assert.equal(free.total.tokensIn, 1100)
  assert.equal(free.byProvider.gemini.calls, 1)
  const paid = summarizeUsage([...usage, { agent: 'tutor', provider: 'openai', tokensIn: 1e6, tokensOut: 1e6 }], { paid: new Set(['openai']) })
  assert.equal(paid.total.costUsd, null, 'unknown price → null, not a made-up number')
  assert.equal(paid.byAgent.solve.costUsd, 0)
  assert.equal(costOf('openai', 1e6, 1e6, { prices: { openai: { in: 0.15, out: 0.6 } }, paid: new Set(['openai']) }), 0.75)
  const run = new Budget({ maxTokens: 100 })
  const a = new Budget({ maxTokens: 1e9 }, { parent: run })
  const b = new Budget({ maxTokens: 1e9 }, { parent: run })
  a.charge({ tokensIn: 60 })
  assert.equal(b.exceeded(), null)
  b.charge({ tokensIn: 60 })
  assert.match(a.exceeded(), /^run token budget/, 'all agents of a run share the run budget')
})
