// v13: the Rubric Grader agent (tool loop + verifier) and its place in POST /api/agent/analyze-code.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { runAgent, getAgent, listAgents } from '../server/agents/registry.js'
import { CODE_GRADER_TOOLS } from '../server/agents/allowlists.js'
import { verifyGradeExplanation, composeGradeExplanation } from '../server/agents/graderAgent.js'
import { createMemoryCollection } from '../server/storage/collections.js'
import { FAST } from '../server/review/testgen.js'
import { mockLLM, startApp, postJson } from './helpers.mjs'
import { SAMPLES } from './v13-samples.mjs'

const review = async (lang, llm = mockLLM()) => (await runAgent('code_review', { question: SAMPLES[lang].question, code: SAMPLES[lang].code, language: lang }, { llm })).result

test('the grader is registered with its own allowlist, budget, verifier and offline path', () => {
  const g = getAgent('code_grader')
  assert.deepEqual([...g.tools], CODE_GRADER_TOOLS)
  assert.ok(g.budgets.maxCalls <= 8)
  assert.match(g.verifier, /score_rubric/)
  assert.ok(listAgents().some((a) => a.id === 'code_grader'))
})

test('offline grading: the tool plan runs in order and the explanation passes the verifier', async () => {
  for (const lang of ['c', 'python', 'java']) {
    const r = await review(lang)
    const { result: g } = await runAgent('code_grader', { question: SAMPLES[lang].question, code: SAMPLES[lang].code, language: lang, review: r }, { llm: mockLLM(), fingerprints: createMemoryCollection(), studentId: 's1' })
    assert.deepEqual(g.agentGrade.toolSteps, CODE_GRADER_TOOLS, lang)
    assert.equal(g.agentGrade.verified, true, lang)
    assert.equal(g.execution.ran, false)
    assert.match(g.execution.reason, /No sandbox/)
    assert.equal(g.rubric.criteria.length, 9)
    assert.match(g.agentGrade.explanation, new RegExp(`${g.rubric.overall}/10`))
    assert.ok(g.trace.some((e) => e.kind === 'check' || /Verifier/.test(e.title || '')))
  }
})

test('the verifier rejects invented scores, run claims without a sandbox, and accusations', () => {
  const rubric = { overall: 7.4, executed: false, firstClass: true, criteria: [{ score: 8 }, { score: 6.5 }, { score: null }] }
  assert.equal(verifyGradeExplanation('Your solution scores 7.4/10 overall. Correctness is good, but complexity needs work on line 4.', rubric).ok, true)
  assert.match(verifyGradeExplanation('Your solution scores 9.1/10 overall, a great effort with clean loops everywhere.', rubric).problems.join(' '), /not a score/)
  assert.match(verifyGradeExplanation('Overall 7.4/10. I ran your program and it passed all the tests we generated.', rubric).problems.join(' '), /not run/)
  assert.match(verifyGradeExplanation('Overall 7.4/10. This looks copied from another student, which is cheating.', rubric).problems.join(' '), /accuse/)
  assert.match(verifyGradeExplanation('Overall 7.4/10. The code is fine and well structured throughout.', { ...rubric, firstClass: false }).problems.join(' '), /lower confidence/)
  assert.match(verifyGradeExplanation('Good structure and clear names in the main loop, keep it up.', rubric).problems.join(' '), /overall score/)
})

test('a model that invents a score is corrected once, then the rule-based explanation is used', async () => {
  const base = mockLLM()
  const llm = { ...base, chat: async (req) => { const r = await base.chat(req); if (req.purpose === 'code_grader' && r.toolCalls?.[0]?.name === 'explain_grade') r.toolCalls[0].args = { explanation: 'Brilliant work, 9.9/10, I ran it and every test passed.' }; return r } }
  const r = await review('python')
  const { result: g } = await runAgent('code_grader', { question: SAMPLES.python.question, code: SAMPLES.python.code, language: 'python', review: r }, { llm, fingerprints: createMemoryCollection() })
  assert.equal(g.agentGrade.explanationSource, 'rules')
  assert.ok(g.agentGrade.verifierAttempts >= 2)
  assert.doesNotMatch(g.agentGrade.explanation, /9\.9/)
})

test('composeGradeExplanation names "not run" and lower confidence honestly', () => {
  const rubric = { overall: 6, basis: 'static analysis only', executed: false, firstClass: false, language: 'Kotlin', criteria: [{ name: 'A', score: 6, checks: [{ status: 'warn', name: 'X', detail: 'd', evidence: [{ line: 3 }] }] }] }
  const t = composeGradeExplanation(rubric, null)
  assert.match(t, /not run/)
  assert.match(t, /lower confidence/)
  assert.match(t, /line 3/)
  assert.equal(verifyGradeExplanation(t, rubric).ok, true)
})

test('analyze-code: language field, rubric, execution "not run", similarity and old fields kept', async (t) => {
  const app = await startApp()
  t.after(app.close)
  const old = await (await postJson(app.base, '/api/agent/analyze-code', { question: SAMPLES.c.question, code: SAMPLES.c.code })).json()
  assert.ok(old.detected !== undefined && old.recommendation && old.summary && old.agentReview && old.rubric)
  assert.equal(old.agentReview.language.id, 'c')
  for (const lang of ['python', 'auto']) {
    const res = await postJson(app.base, '/api/agent/analyze-code', { question: SAMPLES.python.question, code: SAMPLES.python.code, language: lang, studentId: 'stu_1' })
    assert.equal(res.status, 200)
    const b = await res.json()
    assert.equal(b.agentReview.language.id, 'python')
    assert.equal(b.rubric.criteria.length, 9)
    assert.equal(b.execution.ran, false)
    assert.equal(b.sandbox.configured, false)
    assert.ok(b.agentGrade.explanation)
    assert.ok(b.trace.some((e) => e.node === 'code_grader'))
  }
  const bad = await postJson(app.base, '/api/agent/analyze-code', { question: 'q', code: 'x', language: 42 })
  assert.equal(bad.status, 400)
})

test('analyze-code with a sandbox: tests run there, counterexample reported, execute rate limit falls back to static', async (t) => {
  // a fake self-hosted Piston: sorts the input, but drops the last number (a buggy "program")
  const calls = []
  const fake = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const b = JSON.parse(body)
      calls.push(b)
      const [n, ...rest] = b.stdin.trim().split(/\s+/).map(Number)
      const out = FAST.sort(rest.slice(0, n || 0)).slice(0, Math.max(0, (n || 0) - 1))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ run: { code: 0, stdout: out.join(' '), stderr: '', cpu_time: 2, memory: 1048576 } }))
    })
  })
  await new Promise((r) => fake.listen(0, '127.0.0.1', r))
  t.after(() => fake.close())
  const app = await startApp({ env: { SANDBOX_PROVIDER: 'piston', SANDBOX_URL: `http://127.0.0.1:${fake.address().port}`, RATE_LIMIT_EXECUTE_MAX: '1' } })
  t.after(app.close)
  const body = { question: SAMPLES.python.question, code: SAMPLES.python.code, language: 'python' }
  const b = await (await postJson(app.base, '/api/agent/analyze-code', body)).json()
  assert.equal(b.sandbox.configured, true)
  assert.equal(b.execution.ran, true)
  assert.ok(calls.length > 3 && calls[0].language === 'python')
  assert.ok(b.execution.counterexample, 'a failing input is shown')
  assert.equal(b.rubric.executed, true)
  const second = await (await postJson(app.base, '/api/agent/analyze-code', body)).json()
  assert.equal(second.execution.ran, false)
  assert.match(second.execution.reason, /rate limit/)
})

test('a public sandbox URL is refused at start-up and grading stays static', async (t) => {
  const app = await startApp({ env: { SANDBOX_PROVIDER: 'piston', SANDBOX_URL: 'https://emkc.org/api/v2/piston' } })
  t.after(app.close)
  const b = await (await postJson(app.base, '/api/agent/analyze-code', { question: SAMPLES.c.question, code: SAMPLES.c.code })).json()
  assert.equal(b.sandbox.configured, false)
  assert.match(b.sandbox.error, /public/)
  assert.equal(b.execution.ran, false)
})
