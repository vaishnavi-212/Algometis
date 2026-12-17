// v13: generated test tiers, the optional sandbox adapter, executed grading, similarity notes and the
// nine-criterion rubric. No student code is executed here: the "sandbox" in these tests is a fake
// HTTP endpoint that answers like Piston / Judge0 would, computing the answer itself.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateTests, familyFor, FAST, rng } from '../server/review/testgen.js'
import { createSandbox, refuseUrl } from '../server/review/sandbox.js'
import { runTests } from '../server/review/execute.js'
import { fingerprint, jaccard, similarityCheck, aiSignal, AI_DISCLAIMER } from '../server/review/fingerprint.js'
import { buildRubric, CRITERIA, expectedSignature } from '../server/review/rubric.js'
import { analyzeStructure } from '../server/review/analyze.js'
import { resolveLanguage } from '../server/review/languages.js'
import { createMemoryCollection } from '../server/storage/collections.js'
import { GENERATORS } from '../shared/algorithms/index.js'
import { counting } from '../shared/util.js'
import { SAMPLES } from './v13-samples.mjs'

const ref = (id, input) => counting(() => GENERATORS[id].run(structuredClone(input))).result

test('familyFor maps catalog algorithms and categories to I/O families', () => {
  assert.equal(familyFor('merge_sort'), 'sort')
  assert.equal(familyFor('binary_search'), 'search')
  assert.equal(familyFor('topological_sort'), 'topo')
  assert.equal(familyFor('coin_change'), 'coins')
  assert.equal(familyFor('edit_distance'), 'edit')
  assert.equal(familyFor('lcs'), 'lcs')
  assert.equal(familyFor('knapsack_01'), 'knapsack')
  assert.equal(familyFor(null, 'Sorting'), 'sort')
  assert.equal(familyFor('dijkstra'), null)
})

test('generated tests are deterministic, tiered and boundary-first', () => {
  for (const fam of ['sort', 'search', 'topo', 'coins', 'edit', 'lcs', 'knapsack']) {
    const a = generateTests(fam)
    const b = generateTests(fam)
    assert.deepEqual(a.map((t) => t.stdin), b.map((t) => t.stdin), fam)
    assert.deepEqual([...new Set(a.map((t) => t.tier))], ['small', 'medium', 'large'], fam)
    for (const t of a.filter((t) => fam !== 'topo' || t.tier === 'small')) assert.equal(t.check(String(t.expected).replace(/^.*\(e\.g\. (.*)\)$/, '$1')), true, `${fam}/${t.name} accepts its own answer`)
  }
  assert.match(generateTests('sort')[0].name, /empty/)
})

test('the fast large-tier references agree with the step generators', () => {
  const r = rng(7)
  for (let k = 0; k < 25; k++) {
    const values = Array.from({ length: 1 + Math.floor(r() * 30) }, () => Math.floor(r() * 41) - 20)
    assert.deepEqual(FAST.sort(values), ref('merge_sort', { values }).answer)
    const coins = [1 + Math.floor(r() * 4), 2 + Math.floor(r() * 6), 5 + Math.floor(r() * 9)]
    const amount = Math.floor(r() * 40)
    const g = ref('coin_change', { coins, amount }).answer
    assert.equal(FAST.coins(coins, amount), g.count ?? (g.possible === false ? -1 : g), `coins ${coins} ${amount}`)
    const w = (n) => Array.from({ length: n }, () => 'ABC'[Math.floor(r() * 3)]).join('')
    const a = w(Math.floor(r() * 8))
    const b = w(Math.floor(r() * 8))
    assert.equal(FAST.edit(a, b), ref('edit_distance', { a, b }).answer.distance ?? ref('edit_distance', { a, b }).answer)
  }
})

test('multi-solution checkers accept any valid answer', () => {
  const topo = generateTests('topo')
  const diamond = topo.find((t) => /diamond|several/i.test(t.name)) || topo[2]
  const [head, ...edges] = diamond.stdin.trim().split('\n')
  const n = Number(head.split(' ')[0])
  const order = FAST.topo(n, edges.map((l) => l.split(' ').map(Number)))
  assert.equal(diamond.check(order.join(' ')), true)
  assert.equal(diamond.check([...order].reverse().join(' ')), n <= 1 || edges.length === 0)
  const search = generateTests('search').find((t) => /duplicate/i.test(t.name))
  if (search) {
    const vs = search.stdin.split('\n')[1].split(' ').map(Number)
    const target = Number(search.stdin.split('\n')[2])
    const all = vs.map((v, i) => (v === target ? i : -1)).filter((i) => i >= 0)
    for (const i of all) assert.equal(search.check(String(i)), true)
  }
})

test('the sandbox adapter is off by default and refuses public instances', () => {
  assert.equal(createSandbox({}), null)
  assert.equal(createSandbox({ provider: 'piston' }), null)
  assert.match(refuseUrl('https://emkc.org/api/v2/piston'), /public/)
  assert.match(refuseUrl('https://ce.judge0.com'), /public/)
  assert.match(refuseUrl('https://judge0-ce.p.rapidapi.com'), /public/)
  assert.equal(refuseUrl('http://10.0.0.5:2000'), null)
  assert.throws(() => createSandbox({ provider: 'piston', url: 'https://emkc.org' }), /public/)
  assert.throws(() => createSandbox({ provider: 'docker', url: 'http://x' }), /piston|judge0/)
})

// A fake Piston: answers sort inputs correctly, except when `bug` says to drop the last number.
function fakePiston({ bug = false, compileError = false, calls = [] } = {}) {
  return async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body, headers: init.headers })
    if (compileError) return new Response(JSON.stringify({ compile: { code: 1, stderr: 'main.c:3: error: expected ;' } }))
    const [n, ...rest] = body.stdin.trim().split(/\s+/).map(Number)
    let out = FAST.sort(rest.slice(0, n || 0))
    if (bug && out.length > 1) out = out.slice(0, -1)
    return new Response(JSON.stringify({ run: { code: 0, stdout: `${out.join(' ')}\n`, stderr: '', cpu_time: 3, memory: 2048 * 1024 } }))
  }
}

test('executed grading: tiers, counterexample and determinism through a fake Piston', async () => {
  const calls = []
  const sandbox = createSandbox({ provider: 'piston', url: 'http://sandbox.internal:2000', token: 'k', fetchImpl: fakePiston({ calls }) })
  const ok = await runTests({ sandbox, language: 'python', source: 'print()', algorithmId: 'merge_sort' })
  assert.equal(ok.ran, true)
  assert.equal(ok.counterexample, null)
  assert.ok(ok.tiers.small.passed === ok.tiers.small.cases && ok.tiers.large.cases >= 1)
  assert.equal(ok.determinism.status, 'pass')
  assert.match(ok.optimisation.reason, /Only meaningful/)
  assert.equal(calls[0].url, 'http://sandbox.internal:2000/api/v2/execute')
  assert.equal(calls[0].body.language, 'python')
  assert.equal(calls[0].headers.authorization, 'k')

  const bad = await runTests({ sandbox: createSandbox({ provider: 'piston', url: 'http://sb:2000', fetchImpl: fakePiston({ bug: true }) }), language: 'c', source: 'int main(){}', algorithmId: 'merge_sort' })
  assert.ok(bad.counterexample, 'a failing input is reported')
  assert.equal(bad.counterexample.tier, 'small')
  assert.match(bad.optimisation.reason, /Judge0/)

  const ce = await runTests({ sandbox: createSandbox({ provider: 'piston', url: 'http://sb:2000', fetchImpl: fakePiston({ compileError: true }) }), language: 'c', source: 'x', algorithmId: 'merge_sort' })
  assert.match(ce.compileError, /expected ;/)

  const none = await runTests({ sandbox: null, language: 'c', source: 'x', algorithmId: 'merge_sort' })
  assert.equal(none.ran, false)
  assert.match(none.reason, /not run/)
})

test('Judge0 adapter sends compiler flags and maps statuses', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    const b = JSON.parse(init.body)
    seen.push(b)
    const [n, ...rest] = b.stdin.trim().split(/\s+/).map(Number)
    const asan = /sanitize/.test(b.compiler_options || '')
    return new Response(JSON.stringify({ status: { id: 3 }, stdout: `${FAST.sort(rest.slice(0, n || 0)).join(' ')}\n`, stderr: asan ? '' : null, time: '0.004', memory: 900 }))
  }
  const sandbox = createSandbox({ provider: 'judge0', url: 'http://judge0.internal:2358', token: 't', fetchImpl })
  const r = await runTests({ sandbox, language: 'cpp', source: 'int main(){}', algorithmId: 'bubble_sort' })
  assert.equal(r.optimisation.status, 'pass')
  assert.equal(r.sanitizers.status, 'pass')
  assert.ok(seen.some((b) => b.compiler_options === '-O2') && seen.some((b) => /fsanitize/.test(b.compiler_options || '')))
  assert.equal(seen[0].language_id, 54)
})

test('similarity notes compare fingerprints within one assignment, never raw code', async () => {
  const col = createMemoryCollection()
  const q = 'Sort an array with bubble sort.'
  const a = SAMPLES.c.code
  const renamed = a.replace(/\barr\b/g, 'data').replace(/\bn\b/g, 'count')
  const fa = fingerprint(a, 'c')
  assert.ok(jaccard(fa.hashes, fingerprint(renamed, 'c').hashes) > 0.9, 'renaming identifiers does not hide structure')

  const first = await similarityCheck({ collection: col, src: a, family: 'c', language: 'c', question: q, studentId: 'alice' })
  assert.equal(first.compared, 0)
  assert.equal(first.stored, true)
  const stored = await col.list(10)
  assert.equal(stored.length, 1)
  assert.ok(!JSON.stringify(stored).includes('for'), 'no source text is stored')

  const second = await similarityCheck({ collection: col, src: renamed, family: 'c', language: 'c', question: q, studentId: 'bob' })
  assert.equal(second.compared, 1)
  assert.equal(second.notes.length, 1)
  assert.ok(second.notes[0].similarity > 0.9 && second.notes[0].lines)

  const own = await similarityCheck({ collection: col, src: a, family: 'c', language: 'c', question: q, studentId: 'alice', store: false })
  assert.equal(own.compared, 1, "a student's own earlier submission is skipped")
  const other = await similarityCheck({ collection: col, src: a, family: 'c', language: 'c', question: 'A different assignment', studentId: 'carol', store: false })
  assert.equal(other.compared, 0)
})

test('the AI signal is weak, disclaimed and never affects the score', () => {
  const s = aiSignal('# Time complexity: O(n)\n# This function sorts\ndef f(a):\n    """Example usage: f([1])"""\n    return sorted(a)\n', { commentLines: 2, functions: [{}] })
  assert.equal(s.affectsScore, false)
  assert.equal(s.disclaimer, AI_DISCLAIMER)
  assert.ok(s.reasons.length >= 2)
})

const rubricFor = (lang, execution = null, similarity = null) => {
  const s = SAMPLES[lang]
  const L = resolveLanguage(lang, s.code)
  const analysis = analyzeStructure(s.code, L.id, L.family)
  return buildRubric({ src: s.code, question: s.question, lang: L, analysis, execution, similarity })
}

test('the rubric has nine criteria with method, confidence and evidence for every language', () => {
  for (const lang of Object.keys(SAMPLES)) {
    const r = rubricFor(lang)
    assert.deepEqual(r.criteria.map((c) => c.id), CRITERIA.map((c) => c.id), lang)
    assert.equal(r.executed, false)
    assert.equal(r.integrityAffectsScore, false)
    const integrity = r.criteria.find((c) => c.id === 'integrity')
    assert.equal(integrity.score, null)
    assert.equal(integrity.status, 'not_scored')
    for (const c of r.criteria)
      for (const k of c.checks) {
        assert.ok(['pass', 'warn', 'fail', 'not_run', 'not_applicable', 'info'].includes(k.status), `${lang}/${k.name}`)
        assert.ok(['static', 'executed', 'llm'].includes(k.method), `${lang}/${k.name}`)
        assert.ok(Array.isArray(k.evidence))
        if (k.status === 'not_run') assert.equal(k.method, 'executed')
      }
    // without a sandbox nothing claims to have run
    const executedScored = r.criteria.flatMap((c) => c.checks).filter((k) => k.method === 'executed' && ['pass', 'warn', 'fail'].includes(k.status))
    assert.equal(executedScored.length, 0, `${lang}: no executed result without a sandbox`)
    assert.ok(r.overall > 0 && r.overall <= 10)
  }
})

test('concepts a language lacks are "not applicable"', () => {
  const py = rubricFor('python').criteria.find((c) => c.id === 'contract')
  assert.equal(py.checks.find((k) => /Copy and move/.test(k.name)).status, 'not_applicable')
  const cpp = rubricFor('cpp').criteria.find((c) => c.id === 'contract')
  assert.notEqual(cpp.checks.find((k) => /Copy and move/.test(k.name)).status, 'not_applicable')
  const go = rubricFor('go').criteria.find((c) => c.id === 'sandbox')
  assert.equal(go.checks.find((k) => /-O0/.test(k.name)).status, 'not_applicable')
})

test('executed results and similarity notes flow into the rubric', () => {
  const execution = { ran: true, family: 'sort', tiers: { small: { cases: 7, passed: 6, maxMs: 2, maxKb: 900 }, medium: { cases: 2, passed: 2, maxMs: 5, maxKb: 900 }, large: { cases: 2, passed: 2, maxMs: 80, maxKb: 4000 } }, counterexample: { tier: 'small', name: 'one item', input: '1\n7\n', expected: '7', got: '' }, determinism: { status: 'pass', detail: 'same' }, optimisation: { status: 'pass', detail: 'same' }, sanitizers: { status: 'pass', findings: [] } }
  const r = rubricFor('c', execution, { compared: 2, notes: [{ similarity: 0.8, lines: [3, 9], structure: 'for ( I = N', when: '2026-12-01' }] })
  assert.equal(r.executed, true)
  const diag = r.criteria.find((c) => c.id === 'diagnostics')
  assert.equal(diag.checks.find((k) => k.name === 'Counterexample').status, 'fail')
  assert.match(diag.checks.find((k) => k.name === 'Counterexample').evidence[0].note, /expected 7/)
  const integ = r.criteria.find((c) => c.id === 'integrity')
  assert.match(integ.checks[0].evidence[0].note, /80%/)
  assert.equal(integ.score, null)
  const before = rubricFor('c', execution, null).overall
  assert.equal(r.overall, before, 'similarity never changes the score')
})

test('expectedSignature reads the asked function from the assignment', () => {
  assert.deepEqual(expectedSignature('Write `int binary_search(int *a, int n, int x)`.'), { name: 'binary_search', arity: 3, text: 'binary_search(int *a, int n, int x)' })
  assert.equal(expectedSignature('Sort some numbers.'), null)
})

test('every storage backend offers named collections', async () => {
  const { createStorage } = await import('../server/storage/index.js')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  for (const kind of ['memory', 'json', 'sqlite']) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-col-'))
    const s = createStorage({ kind, dataDir })
    const col = s.collection('fingerprints')
    assert.equal(s.collection('fingerprints'), col, `${kind}: one instance per name`)
    await col.put('k1', { a: 1, savedAt: 1 })
    await col.put('k2', { a: 2, savedAt: 2 })
    assert.equal((await col.get('k1')).a, 1, kind)
    assert.deepEqual((await col.list(10)).map((d) => d.a), [2, 1], kind)
    await col.delete('k1')
    assert.equal(await col.get('k1'), null, kind)
    assert.throws(() => s.collection('../etc'), /invalid collection name/)
    await s.close?.()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('scorecard publishes the nine headings and labels skipped execution separately', () => {
  const { criteria } = rubricFor('cpp')
  assert.deepEqual(criteria.map(c => c.name), [
    'Functional Correctness', 'Complexity & Runtime', 'Memory & Safety',
    'Quality & Fidelity', 'Numerical Precision', 'API & Object Lifetimes',
    'Sandbox & Optimization', 'Originality & Integrity', 'Partial Credit & Feedback',
  ])
  for (const c of criteria) {
    assert.ok(c.how.length > 15)
    assert.ok(!c.methods.includes('executed'))
    for (const k of c.checks.filter(k => k.status === 'not_run')) assert.equal(k.label, 'not run (no sandbox configured)')
  }
  assert.equal(criteria.at(-1).score, null)
})

test('failed builds, outages and empty budgets cannot earn execution scores', async () => {
  for (const status of ['compile_error', 'error', 'expired']) {
    const sandbox = { execute: async () => ({ status, stderr: '' }) }
    const result = await runTests({ sandbox, language: 'c', source: 'x', algorithmId: 'merge_sort', deadlineMs: status === 'expired' ? 0 : 5000 })
    assert.equal(result.ran, false)
    assert.equal(result.counterexample, null)
    const rubric = rubricFor('c', result)
    assert.doesNotMatch(rubric.basis, /no sandbox/)
    assert.ok(rubric.criteria.every(c => !c.methods.includes('executed')))
  }
})

test('unavailable flag builds cannot pass sanitizers or optimization checks', async () => {
  const sandbox = { supportsFlags: true, execute: async ({ flags }) => flags ? { status: 'compile_error', stderr: 'unsupported' } : { status: 'ok', stdout: '' } }
  const r = await runTests({ sandbox, language: 'cpp', source: 'x', algorithmId: 'merge_sort' })
  assert.equal(r.optimisation.status, 'not_run')
  assert.equal(r.sanitizers.status, 'not_run')
})

test('Judge0 warning evidence comes from the compiler and redirects are disabled', async () => {
  assert.ok(refuseUrl('https://emkc.org.'))
  const sandbox = createSandbox({ provider: 'judge0', url: 'https://sandbox.internal', fetchImpl: async (_, init) => {
    assert.equal(init.redirect, 'error')
    const body = JSON.parse(init.body)
    assert.equal(body.enable_network, false)
    return Response.json({ status: { id: 3 }, stdout: '', compile_output: body.compiler_options?.includes('-Wall') ? 'main.c:1: warning: unused variable' : '' })
  } })
  const execution = await runTests({ sandbox, language: 'c', source: 'x', algorithmId: 'merge_sort' })
  const check = rubricFor('c', execution).criteria[3].checks.find(k => k.name === 'Compiler warning flags')
  assert.equal(check.status, 'warn')
  assert.match(check.evidence[0].text, /unused variable/)
})
