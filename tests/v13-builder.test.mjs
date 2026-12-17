// v13: the Algorithm Builder agent, the generated catalog (store + registry interface) and its routes.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runAgent, getAgent, listAgents } from '../server/agents/registry.js'
import { BUILDER_TOOLS } from '../server/agents/allowlists.js'
import { verifyReport, composeReport, MAX_SUBMISSIONS } from '../server/agents/builderAgent.js'
import { createGeneratedStore } from '../server/builder/store.js'
import { identifyNeed, builtinNamed, closestBuiltin } from '../server/builder/needs.js'
import { RECIPES } from '../server/builder/recipes.js'
import { createMemoryCollection } from '../server/storage/collections.js'
import { createProcessSandbox } from '../sandbox/host.mjs'
import { configureCatalog, refreshCatalog, getAlgorithm, getAlgorithmFor, hasAlgorithm, algorithmIds, runAlgorithm, codeFor, learningFor } from '../server/algorithms/catalog.js'
import { ALGORITHMS } from '../shared/registry.js'
import { mockLLM, startApp, postJson } from './helpers.mjs'

const sandbox = createProcessSandbox()
const fresh = () => createGeneratedStore({ collection: createMemoryCollection({ max: 100 }), salt: 'test' })
const build = async (request, { generated, llm = mockLLM(), studentId = 'stu_a' } = {}) => (await runAgent('builder', { request }, { llm, generated, builderSandbox: sandbox, studentId })).result

test('the builder is registered with its own allowlist, budget, verifier and offline path', () => {
  const b = getAgent('builder')
  assert.deepEqual([...b.tools], BUILDER_TOOLS)
  assert.match(b.verifier, /verification gate/)
  assert.match(b.offline, /recipes/)
  assert.ok(listAgents().some((a) => a.id === 'builder'))
  assert.equal(MAX_SUBMISSIONS, 3)
})

test('needs: names outside the catalog are recognised, built-ins are not rebuilt', () => {
  assert.equal(identifyNeed('find a pattern in text with KMP')?.name, 'Knuth–Morris–Pratt string search')
  assert.ok(identifyNeed('place 8 queens on a chess board so none attack'))
  assert.equal(identifyNeed('sort these numbers'), null)
  assert.equal(builtinNamed('Breadth first search'), 'bfs')
  assert.equal(builtinNamed('dijkstra'), 'dijkstra')
  assert.ok(Object.hasOwn(ALGORITHMS, closestBuiltin('shortest path with weights').id))
})

test('offline: KMP is built, verified, stored pending and visible only to its student', async () => {
  const generated = fresh()
  configureCatalog({ generated, sandbox })
  await refreshCatalog()
  const r = await build('I need KMP to find a word in a long text', { generated })
  assert.equal(r.status, 'verified')
  assert.deepEqual(r.toolSteps, BUILDER_TOOLS)
  assert.equal(r.algorithm.generated.status, 'pending')
  assert.match(r.algorithm.generated.label, /not yet reviewed/)
  assert.match(r.message, /not yet reviewed/)
  assert.ok(r.trace.some((e) => e.kind === 'check' && /Verification gate passed/.test(e.title)))
  const id = r.algorithm.id
  // the 22 built-ins are untouched; pending algorithms are not in the shared registry interface
  assert.equal(Object.keys(ALGORITHMS).length, 22)
  assert.equal(hasAlgorithm(id), false)
  assert.ok(await getAlgorithmFor(id, 'stu_a'))
  assert.equal(await getAlgorithmFor(id, 'stu_b'), null)
  assert.equal(await getAlgorithmFor(id, 'anonymous'), null)
  // it runs in the sandbox for its student
  const run = await runAlgorithm(id, { text: 'xxabcabxabc', pattern: 'abc' }, { studentId: 'stu_a' })
  assert.equal(run.ok, true)
  assert.deepEqual(run.result.compare, [2, 8])
  assert.ok(run.steps.length > 3)
  assert.equal((await runAlgorithm(id, { text: 1 }, { studentId: 'stu_a' })).ok, false)
  assert.ok((await codeFor(id, 'stu_a')).javascript.code.includes('function'))

  // a second request for the same algorithm is a duplicate, not a rebuild
  const again = await build('Knuth Morris Pratt please', { generated, studentId: 'stu_b' })
  assert.equal(again.status, 'exists')
  assert.equal(again.existing.visible, false)
  assert.deepEqual(again.toolSteps, ['check_catalog', 'report_result'])

  // approval makes it part of the registry interface for everyone
  await generated.setStatus(id, 'approved')
  await refreshCatalog()
  assert.equal(hasAlgorithm(id), true)
  assert.ok(algorithmIds().includes(id))
  assert.equal(getAlgorithm(id).generated.reviewed, true)
  assert.ok(await getAlgorithmFor(id, 'stu_b'))
  assert.equal(learningFor(id).generated, true)
  configureCatalog({})
})

test('every offline recipe passes the gate through the agent', async () => {
  const generated = fresh()
  for (const r of RECIPES) {
    const res = await build(`please build ${r.spec.aliases?.[0] || r.spec.name}`, { generated })
    assert.equal(res.status, 'verified', `${r.spec.id}: ${res.problems.join('; ')}`)
  }
})

test('no recipe and no model: an honest failure naming the closest verified algorithm', async () => {
  const r = await build('solve a sudoku grid', { generated: fresh() })
  assert.equal(r.status, 'failed')
  assert.ok(r.closest && Object.hasOwn(ALGORITHMS, r.closest.id))
  assert.ok(r.message.includes(r.closest.name))
  assert.equal(r.algorithm, null)
})

test('a broken spec is revised at most twice, then reported as failed', async () => {
  const base = mockLLM()
  let submits = 0
  const llm = {
    ...base,
    chat: async (req) => {
      const r = await base.chat(req)
      if (req.purpose !== 'builder') return r
      const h = req.hint
      if (h.done.includes('get_step_format') && !h.facts.stored && h.facts.submissions < 5) {
        submits++
        // always submit a spec whose run disagrees with its oracle
        const bad = { ...h.recipe, source: h.recipe.source.replace(/function oracle\(input\) \{/, 'function oracle(input) {\n  return { wrong: true }\n') }
        return { text: '', toolCalls: [{ id: `x${submits}`, name: 'submit_spec', args: { spec: bad } }] }
      }
      return r
    },
  }
  const r = await build('KMP string search', { generated: fresh(), llm })
  assert.equal(r.status, 'failed')
  assert.equal(r.submissions, MAX_SUBMISSIONS)
  assert.ok(r.problems.length > 0)
  assert.equal(r.trace.filter((e) => e.kind === 'check' && /Verification gate failed/.test(e.title)).length, MAX_SUBMISSIONS)
})

test('the report verifier rejects claims the tools did not establish', () => {
  const closest = { id: 'bfs', name: 'Breadth-first search (BFS)' }
  assert.equal(verifyReport({ status: 'verified', message: 'Done' }, { closest }).ok, false)
  assert.equal(verifyReport({ status: 'exists', message: 'Done' }, { closest }).ok, false)
  assert.equal(verifyReport({ status: 'failed', message: 'Could not build it.' }, { closest }).ok, false)
  assert.equal(verifyReport({ status: 'failed', message: 'Could not build it; try Breadth-first search instead.' }, { closest }).ok, true)
  assert.equal(verifyReport({ status: 'verified', message: 'Built and approved by the admin.' }, { stored: { id: 'x' }, closest }).ok, false)
  assert.equal(verifyReport({ status: 'verified', message: composeReport({ stored: { name: 'X' } }) }, { stored: { id: 'x' }, closest }).ok, true)
})

test('routes: build, list, fetch, run, and admin approval', async () => {
  const app = await startApp({ env: { ADMIN_TOKEN: 'review-test' } })
  const headers = { authorization: 'Bearer review-test' }
  try {
    const sid = 'route_student'
    let r = await postJson(app.base, '/api/agent/build-algorithm', { request: 'union find for friend groups', studentId: sid })
    assert.equal(r.status, 200)
    const built = await r.json()
    assert.equal(built.status, 'verified', JSON.stringify(built.problems))
    const id = built.algorithm.id
    const signed = r.headers.get('x-student-id') || sid

    r = await fetch(`${app.base}/api/algorithms?studentId=${encodeURIComponent(signed)}`)
    const mine = await r.json()
    assert.ok(mine.builder.available)
    assert.ok(mine.algorithms.some((a) => a.id === id))
    const others = await (await fetch(`${app.base}/api/algorithms`)).json()
    assert.equal(others.algorithms.length, 0)

    r = await fetch(`${app.base}/api/algorithms/${id}?studentId=${encodeURIComponent(signed)}`)
    const one = await r.json()
    assert.equal(r.status, 200)
    assert.ok(one.run.ok && one.run.steps.length > 0)
    assert.ok(one.code.javascript.lines)
    assert.equal((await fetch(`${app.base}/api/algorithms/${id}`)).status, 404)
    assert.equal((await fetch(`${app.base}/api/algorithms/__proto__`)).status, 400)

    r = await postJson(app.base, `/api/algorithms/${id}/run`, { studentId: signed, input: built.algorithm.sample })
    assert.equal(r.status, 200)
    r = await postJson(app.base, `/api/algorithms/${id}/run`, { studentId: signed, input: { nope: 1 } })
    assert.equal(r.status, 400)

    r = await postJson(app.base, '/api/algorithms/need', { text: 'use Ford-Fulkerson to get maximum flow' })
    assert.ok((await r.json()).need)

    const list = await (await fetch(`${app.base}/api/admin/generated`, { headers })).json()
    assert.equal(list.algorithms[0].status, 'pending')
    assert.ok(list.algorithms[0].source.includes('function run'))
    r = await postJson(app.base, `/api/admin/generated/${id}/approve`, { note: 'checked' }, headers)
    assert.equal((await r.json()).status, 'approved')
    const everyone = await (await fetch(`${app.base}/api/algorithms`)).json()
    assert.ok(everyone.algorithms.some((a) => a.id === id && a.generated.reviewed))
  } finally {
    await app.close()
  }
})

test('routes: the admin review needs the token when ADMIN_TOKEN is set', async () => {
  const app = await startApp({ env: { ADMIN_TOKEN: 'secret-token-123' } })
  try {
    assert.equal((await fetch(`${app.base}/api/admin/generated`)).status, 401)
    assert.equal((await postJson(app.base, '/api/admin/generated/kmp_search/approve', {})).status, 401)
    const ok = await fetch(`${app.base}/api/admin/generated`, { headers: { authorization: 'Bearer secret-token-123' } })
    assert.equal(ok.status, 200)
  } finally {
    await app.close()
  }
})

test('routes: the builder has its own strict rate limit and can be turned off', async () => {
  const app = await startApp({ env: { RATE_LIMIT_BUILDER_MAX: '1' } })
  try {
    assert.equal((await postJson(app.base, '/api/agent/build-algorithm', { request: 'sudoku' })).status, 200)
    const r = await postJson(app.base, '/api/agent/build-algorithm', { request: 'sudoku' })
    assert.equal(r.status, 429)
    assert.ok(r.headers.get('retry-after'))
    assert.equal((await postJson(app.base, '/api/agent/build-algorithm', {})).status, 429)
  } finally {
    await app.close()
  }
  const off = await startApp({ env: { ALGORITHM_BUILDER: 'off' } })
  try {
    const r = await postJson(off.base, '/api/agent/build-algorithm', { request: 'KMP' })
    assert.equal(r.status, 503)
    assert.match((await r.json()).error, /turned off/)
  } finally {
    await off.close()
  }
})

test('Tutor, Quiz, Coach and Solve use approved generated algorithms through the catalog interface', async () => {
  const { runTutor } = await import('../server/agent/tutor.js')
  const { buildQuestion, verifyQuestion } = await import('../server/agents/quiz.js')
  const { createProfileStore } = await import('../server/memory/store.js')
  const { tmpDir } = await import('./helpers.mjs')
  const generated = fresh()
  configureCatalog({ generated, sandbox })
  const built = await build('n queens backtracking', { generated, studentId: 'stu_q' })
  assert.equal(built.status, 'verified')
  const id = built.algorithm.id
  const store = createProfileStore(tmpDir('data-'))

  // the Tutor answers about the student's own pending algorithm
  const t = await runTutor({ llm: mockLLM(), store, studentId: 'stu_q', algoId: id, input: undefined, stepIndex: 1, question: 'what happens at this step?', history: [] })
  assert.ok(!t.error, t.error)
  assert.ok(t.answer.length > 0)
  const other = await runTutor({ llm: mockLLM(), store, studentId: 'stu_other', algoId: id, stepIndex: 0, question: 'x', history: [] })
  assert.match(other.error, /Unknown algorithm/)

  // Quiz and Coach see it only once approved
  assert.throws(() => buildQuestion(id))
  await generated.setStatus(id, 'approved')
  await refreshCatalog()
  const q = buildQuestion(id, { level: 3 })
  assert.equal(q.kind, 'complexity')
  assert.equal(verifyQuestion(q).ok, true)
  const { runAgent: run } = await import('../server/agents/registry.js')
  const coach = (await run('coach', { goal: 'backtracking' }, { llm: mockLLM(), store, studentId: 'stu_q' })).result
  assert.ok(coach.plan)

  // Solve: a story that needs it links to the generated algorithm
  const solve = (await run('solve', { message: 'How do I place 8 queens on a chess board with n queens backtracking?', threadId: 'th1', studentId: 'stu_x' }, { llm: mockLLM(), store })).result
  if (solve.status !== 'done' && solve.status !== 'clarify') assert.equal(solve.buildSuggestion?.algorithm?.id, id)
  configureCatalog({})
})

test('concurrent submissions deduplicate and a failed approval stays private', async () => {
  const collection = createMemoryCollection()
  const store = createGeneratedStore({ collection })
  const add = studentId => store.addVerified({ spec: RECIPES[0].spec, studentId })
  const [a, b] = await Promise.all([add('owner'), add('other')])
  assert.equal(b.duplicate, true)
  assert.equal((await store.all()).length, 1)
  collection.put = async () => { throw new Error('write failed') }
  await assert.rejects(store.setStatus(a.record.id, 'approved'), /write failed/)
  assert.equal(await store.getVisible(a.record.id, 'other'), null)
})

test('admin approval fails closed even on localhost without a token', async t => {
  const app = await startApp({ env: { ADMIN_TOKEN: '' } })
  t.after(app.close)
  assert.equal((await postJson(app.base, '/api/admin/generated/kmp_search/approve', {})).status, 403)
})

test('Mentor keeps visualizer intent across replies and reuses a verified Round Robin timeline', async () => {
  const generated = fresh()
  configureCatalog({ generated, sandbox })
  await refreshCatalog()
  const ask = async message => (await runAgent('supervisor', { threadId: 'rr-request', message }, { llm: mockLLM(), studentId: 'stu_a' })).result
  assert.equal((await ask('can i get a vizualizer as a example')).status, 'ask')
  const reply = await ask('round robin')
  assert.equal(reply.buildSuggestion.name, 'Round Robin')
  assert.equal(reply.buildSuggestion.canBuild, true)
  const built = await build(reply.buildSuggestion.request, { generated })
  assert.equal(built.algorithm.id, 'round_robin')
  const saved = await ask('visualize Round Robin bursts [5, 2, 1] quantum 2')
  assert.equal(saved.buildSuggestion.algorithm.id, 'round_robin')
  const run = input => runAlgorithm('round_robin', input, { studentId: 'stu_a' })
  assert.deepEqual((await run(saved.buildSuggestion.input)).result.answer, [8, 4, 5])
  const sample = await run({ bursts: [4, 2], quantum: 2 })
  assert.deepEqual(sample.steps.at(-1).view.activities.map(a => [a.name, a.start, a.end]), [['A #1', 0, 2], ['B #2', 2, 4], ['A #3', 4, 6]])
  assert.equal((await run({ bursts: [4], quantum: 0 })).ok, false)
  assert.equal((await ask('visualize binary search')).suggestAlgorithm, 'binary_search')
  assert.equal((await ask('can i get a visualizer?')).status, 'ask')
  assert.equal((await ask('shell sort')).buildSuggestion.name, 'shell sort')
  assert.equal((await ask('visualize shell sort')).buildSuggestion.name, 'shell sort')
})

test('regression handles negative slopes, noisy inputs and identical predictors', async () => {
  const generated = fresh()
  configureCatalog({ generated, sandbox })
  await refreshCatalog()
  const built = await build('simple linear regression', { generated })
  assert.equal(built.status, 'verified')
  const fit = async points => (await runAlgorithm('linear_regression', { points }, { studentId: 'stu_a' })).result.answer
  assert.deepEqual(await fit([[-1,3],[2,-3]]), [-2,1])
  assert.deepEqual(await fit([[0,1],[1,4],[2,3]]), [1,5/3])
  assert.equal(await fit([[2,4],[2,5]]), 'No unique slope')
  const sample = await runAlgorithm('linear_regression', { points: [[1,3],[2,5],[3,7]] }, { studentId: 'stu_a' })
  assert.equal(sample.steps[0].view.plot.count, 1)
  assert.deepEqual(sample.steps.at(-1).view.plot.fit, [2,1])
})

test('logistic regression trains a changing probability curve and validates labels', async () => {
  const generated = fresh()
  configureCatalog({ generated, sandbox })
  await refreshCatalog()
  const r = await build('I want to learn logistic regression', { generated })
  assert.equal(r.status, 'verified')
  assert.equal(r.algorithm.id, 'logistic_regression')
  const run = points => runAlgorithm(r.algorithm.id, { points }, { studentId: 'stu_a' })
  const sample = await run([{ x: -1, y: 0 }, { x: 1, y: 1 }])
  assert.deepEqual(sample.steps[0].view.plot.sigmoid, [0, 0])
  assert.deepEqual(sample.steps.at(-1).view.plot.sigmoid, sample.result.answer)
  assert.ok(sample.result.answer[0] > 0)
  assert.equal((await run([{ x: 0, y: 2 }])).ok, false)
})

test('live writer submits drafts through the gate, repairs invalid JSON and cannot skip to a report', async () => {
  const generated = fresh()
  const spec = { ...RECIPES.find(r => r.spec.id === 'logistic_regression').spec, name: 'Sigmoid classifier', id: 'sigmoid_classifier' }
  const requests = []
  const llm = { async chat(req) {
    requests.push(req)
    if (requests.length === 1) return { text: 'not JSON', toolCalls: [{ name: 'report_result', args: { status: 'verified' } }] }
    return { text: JSON.stringify(spec) }
  } }
  const result = await build('Sigmoid classifier', { generated, llm })
  assert.equal(result.status, 'verified')
  assert.equal(result.submissions, 2)
  assert.equal(requests[0].purpose, 'builder_spec')
  assert.match(requests[1].messages[0].content, /valid JSON/)
  assert.deepEqual(result.toolSteps, ['check_catalog', 'get_step_format', 'submit_spec', 'submit_spec', 'report_result'])
})

test('a provider outage cannot invent an unrelated fallback or a verification run', async () => {
  const llm = { chat: async () => ({ isMock: true, text: 'OK.' }) }
  const r = await build('Exponential smoothing', { generated: fresh(), llm })
  assert.equal(r.closest, null)
  assert.equal(r.submissions, 0)
  assert.equal(r.status, 'failed')
  assert.match(r.message, /No draft reached verification/)
  assert.doesNotMatch(r.message, /BFS/)
})

test('invalid live drafts exhaust exactly three attempts without saving an algorithm', async () => {
  const generated = fresh()
  let calls = 0
  const llm = { async chat() { calls++; return { text: '{"source":"invalid"}' } } }
  const r = await build('Exponential smoothing', { generated, llm })
  assert.equal(calls, MAX_SUBMISSIONS)
  assert.equal(r.submissions, MAX_SUBMISSIONS)
  assert.equal(r.algorithm, null)
  assert.equal(r.closest, null)
  assert.match(r.message, /Spec fields/)
})
