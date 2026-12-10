import test from 'node:test'
import assert from 'node:assert/strict'
import { ALGORITHMS } from '../shared/registry.js'
import { buildQuestion, verifyQuestion, runQuiz, answerQuiz, recordAnswer, publicQuestion } from '../server/agents/quiz.js'
import { runCoach, verifyPlan, learnerState, proposePlan, PREREQUISITES } from '../server/agents/coach.js'
import { scheduleAfterQuiz, dueReviews, INTERVALS } from '../server/agents/spaced.js'
import { runAgent } from '../server/agents/registry.js'
import { guessFamily, createMock, analyzeStory } from '../server/llm/mock.js'
import { createStorage } from '../server/storage/index.js'
import { startApp, postJson } from './helpers.mjs'

const fresh = () => {
  const s = createStorage({ kind: 'memory' })
  return { store: s.profiles, docs: s.checkpointer }
}
const tc = (name, args = {}) => ({ text: '', toolCalls: [{ id: `${name}${Math.random()}`, name, args }] })
function scripted(fn) {
  const calls = []
  return { calls, chat: async (req) => (calls.push(req), { ...fn(req, calls.length), label: 'scripted', isMock: false }) }
}

// ---------------------------------------------------------------- Quiz

test('quiz: every algorithm × level builds a question whose key the verifier recomputes', () => {
  for (const id of Object.keys(ALGORITHMS))
    for (const level of [1, 2, 3])
      for (const seed of [1, 2, 3]) {
        const q = buildQuestion(id, { level, seed })
        const v = verifyQuestion(q)
        assert.ok(v.ok, `${id} L${level} s${seed}: ${v.problems.join(' ')}`)
        assert.equal(q.options[q.key], v.truth)
      }
})

test('quiz verifier: catches a wrong key, a wording that drops the data or reveals the answer', () => {
  const q = buildQuestion('bubble_sort', { level: 2, seed: 4 })
  assert.equal(verifyQuestion({ ...q, key: (q.key + 1) % q.options.length }).ok, false)
  assert.match(verifyQuestion({ ...q, text: 'How many swaps does bubble sort make on this list?' }).problems.join(' '), /dropped numbers/)
  assert.match(verifyQuestion({ ...q, text: `${q.text} The answer is ${q.options[q.key]}.` }).problems.join(' '), /reveals/)
  assert.match(verifyQuestion({ ...q, options: [q.options[q.key], ...q.options] }).problems.join(' '), /Exactly one|distinct/)
})

test('quiz: the public question never contains the key', () => {
  const p = publicQuestion(buildQuestion('dijkstra', { level: 2, seed: 1 }))
  assert.ok(!('key' in p) && !('input' in p))
})

test('quiz agent (offline): history → make → wording → verify → publish; only verified questions', async () => {
  const { store, docs } = fresh()
  const r = await runQuiz({ algorithmId: 'astar', count: 2 }, { llm: createMock(), store, studentId: 's', quizzes: docs })
  assert.equal(r.questions.length, 2)
  assert.equal(r.source, 'agent')
  assert.deepEqual(r.trace.filter((e) => e.kind === 'tool_call').map((e) => e.tool), ['get_quiz_history', 'make_question', 'write_wording', 'verify_question', 'make_question', 'write_wording', 'verify_question', 'publish_quiz'])
  assert.ok(r.questions.every((q) => q.algorithmId === 'astar'))
})

test('quiz agent (LLM): a rewording that drops numbers fails verification and is fixed; unverified ids are not published', async () => {
  const { store, docs } = fresh()
  let qid
  const llm = scripted((req, n) => {
    const last = req.messages.at(-1)
    if (n === 1) return tc('make_question', { algorithmId: 'bubble_sort', kind: 'stat' })
    if (n === 2) {
      qid = JSON.parse(last.content).questionId
      return tc('write_wording', { questionId: qid, text: 'How many operations does bubble sort do here?' })
    }
    if (n === 3) return tc('verify_question', { questionId: qid })
    if (n === 4) return tc('publish_quiz', { questionIds: [qid] }) // refused: not verified
    if (n === 5) return tc('write_wording', { questionId: qid, text: `Quick check! ${ALGORITHMS.bubble_sort.sample.values.join(', ')}: run bubble sort on this list and count, as the visualizer does, the steps asked below.` })
    if (n === 6) return tc('verify_question', { questionId: qid })
    return tc('publish_quiz', { questionIds: [qid] })
  })
  const r = await runQuiz({ count: 1 }, { llm, store, studentId: 's', quizzes: docs })
  const verifies = r.trace.filter((e) => e.kind === 'check')
  assert.deepEqual(verifies.map((e) => e.ok), [false, true])
  assert.equal(r.questions.length, 1)
  assert.match(r.questions[0].text, /^Quick check!/)
  const refused = r.trace.find((e) => e.kind === 'tool_result' && e.tool === 'publish_quiz' && e.ok === false)
  assert.match(refused.detail, /None of these questions passed/)
})

test('quiz answers: key rechecked, adaptive level (2 right → up, wrong → down), spaced review, ownership enforced', async () => {
  const { store, docs } = fresh()
  const r = await runQuiz({ algorithmId: 'bfs', count: 5 }, { llm: createMock(), store, studentId: 'learner', quizzes: docs })
  const stored = await docs.get(`quiz:${r.quizId}`)
  const key = (qid) => stored.questions.find((q) => q.id === qid).key
  const a1 = await answerQuiz({ quizId: r.quizId, questionId: r.questions[0].id, choice: key(r.questions[0].id) }, { store, studentId: 'learner', quizzes: docs })
  assert.equal(a1.correct, true)
  const a2 = await answerQuiz({ quizId: r.quizId, questionId: r.questions[1].id, choice: key(r.questions[1].id) }, { store, studentId: 'learner', quizzes: docs })
  assert.equal(a2.level, 2, 'two correct in a row level up')
  const wrong = (key(r.questions[2].id) + 1) % 4
  const a3 = await answerQuiz({ quizId: r.quizId, questionId: r.questions[2].id, choice: wrong }, { store, studentId: 'learner', quizzes: docs })
  assert.equal(a3.correct, false)
  assert.equal(a3.level, 1, 'a wrong answer levels down')
  const p = store.getProfile('learner')
  assert.equal(p.quiz.bfs.total, 3)
  assert.equal(p.reviews.bfs.interval, 1)
  const again = await answerQuiz({ quizId: r.quizId, questionId: r.questions[0].id, choice: 0 }, { store, studentId: 'learner', quizzes: docs })
  assert.equal(again.alreadyAnswered, true)
  assert.equal(store.getProfile('learner').quiz.bfs.total, 3, 'a repeated answer is not counted twice')
  await assert.rejects(answerQuiz({ quizId: r.quizId, questionId: r.questions[3].id, choice: 0 }, { store, studentId: 'someone-else', quizzes: docs }), /another student/)
  await assert.rejects(answerQuiz({ quizId: 'missing-quiz-id', questionId: 'x', choice: 0 }, { store, studentId: 'learner', quizzes: docs }), /not found/)
})

test('spaced repetition: intervals grow on correct answers and reset on a wrong one; due reviews are listed', () => {
  const p = {}
  const t0 = Date.parse('2026-01-01T00:00:00Z')
  const seen = []
  for (let i = 0; i < 6; i++) seen.push(scheduleAfterQuiz(p, 'lcs', true, t0).interval)
  assert.deepEqual(seen, [...INTERVALS, 30])
  assert.equal(scheduleAfterQuiz(p, 'lcs', false, t0).interval, 1)
  assert.deepEqual(dueReviews(p, t0 + 2 * 86400000).map((r) => r.algorithmId), ['lcs'])
  assert.deepEqual(dueReviews(p, t0), [])
})

// ---------------------------------------------------------------- Coach

test('coach verifier: prerequisites first, reviews only of known topics, no duplicates, catalog ids', () => {
  const state = learnerState({ studied: { bfs: { count: 1 } } })
  assert.equal(verifyPlan([{ algorithmId: 'dijkstra', action: 'learn', reason: 'next' }], state).ok, true)
  assert.match(verifyPlan([{ algorithmId: 'astar', action: 'learn', reason: 'x' }], state).problems.join(), /dijkstra before astar/)
  assert.equal(verifyPlan([{ algorithmId: 'dijkstra', action: 'learn', reason: 'a' }, { algorithmId: 'astar', action: 'learn', reason: 'b' }], state).ok, true, 'a prerequisite earlier in the plan counts')
  assert.match(verifyPlan([{ algorithmId: 'lcs', action: 'review', reason: 'x' }], state).problems.join(), /cannot be reviewed/)
  assert.match(verifyPlan([{ algorithmId: 'bfs', action: 'practice', reason: 'x' }, { algorithmId: 'bfs', action: 'quiz', reason: 'y' }], state).problems.join(), /twice/)
  assert.match(verifyPlan([{ algorithmId: 'nope', action: 'learn', reason: 'x' }], state).problems.join(), /not in the catalog/)
  for (const [id, pre] of Object.entries(PREREQUISITES)) for (const p of pre) assert.ok(ALGORITHMS[p] && ALGORITHMS[id], `${p} → ${id}`)
  assert.deepEqual(Object.keys(PREREQUISITES).sort(), Object.keys(ALGORITHMS).sort(), 'every algorithm has a prerequisite entry')
})

test('coach (offline): the plan passes its verifier for many random histories', () => {
  const ids = Object.keys(ALGORITHMS)
  let seed = 7
  const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (let t = 0; t < 300; t++) {
    const studied = Object.fromEntries(ids.filter(() => r() < 0.3).map((id) => [id, { count: 1, last: null }]))
    const quiz = Object.fromEntries(ids.filter(() => r() < 0.2).map((id) => [id, { level: 1, correct: Math.floor(r() * 4), total: 4, streak: 0 }]))
    const state = learnerState({ studied, quiz })
    const plan = proposePlan(state, { goal: r() < 0.3 ? 'graphs' : undefined })
    assert.ok(verifyPlan(plan, state).ok, JSON.stringify({ studied: Object.keys(studied), plan, problems: verifyPlan(plan, state).problems }))
  }
})

test('coach revises the plan as quiz results change, and stores it with a revision number', async () => {
  const { store, docs } = fresh()
  store.recordStudied('c', 'bfs')
  const first = await runCoach({}, { llm: createMock(), store, studentId: 'c' })
  assert.equal(first.plan.revision, 1)
  assert.equal(first.source, 'agent')
  const quiz = await runQuiz({ algorithmId: 'bfs', count: 2 }, { llm: createMock(), store, studentId: 'c', quizzes: docs })
  const stored = await docs.get(`quiz:${quiz.quizId}`)
  for (const q of stored.questions) await answerQuiz({ quizId: quiz.quizId, questionId: q.id, choice: (q.key + 1) % 4 }, { store, studentId: 'c', quizzes: docs })
  const second = await runCoach({}, { llm: createMock(), store, studentId: 'c' })
  assert.equal(second.plan.revision, 2)
  assert.equal(second.plan.items[0].algorithmId, 'bfs', 'the weak topic comes first')
  assert.ok(second.changes, 'changes against the previous plan are reported')
  assert.deepEqual(store.getProfile('c').plan.items, second.plan.items)
})

test('coach (LLM): an invalid plan is rejected by the verifier and retried; two failures fall back to the rule-based plan', async () => {
  const { store } = fresh()
  store.recordStudied('d', 'bfs')
  const bad = tc('save_plan', { items: [{ algorithmId: 'astar', action: 'learn', reason: 'cool' }] })
  const good = tc('save_plan', { items: [{ algorithmId: 'dijkstra', action: 'learn', reason: 'You know BFS.' }, { algorithmId: 'astar', action: 'learn', reason: 'After Dijkstra.' }] })
  const r = await runCoach({}, { llm: scripted((req, n) => (n === 1 ? bad : good)), store, studentId: 'd' })
  assert.equal(r.source, 'agent')
  assert.deepEqual(r.trace.filter((e) => e.kind === 'check').map((e) => e.ok), [false, true])
  const r2 = await runCoach({}, { llm: scripted((req, n) => (n < 3 ? bad : { text: 'done', toolCalls: [] })), store, studentId: 'd' })
  assert.equal(r2.source, 'rules')
  assert.ok(verifyPlan(r2.plan.items, learnerState(store.getProfile('d'))).ok)
})

// ---------------------------------------------------------------- Supervisor + offline routing

test('supervisor hands off to quiz and coach; quiz targets the named algorithm', async () => {
  const { store, docs } = fresh()
  const ctx = { llm: createMock(), store, checkpointer: docs, studentId: 'sv', usage: [] }
  const q = (await runAgent('supervisor', { message: 'Quiz me on edit distance please' }, ctx)).result
  assert.deepEqual(q.handoffs.map((h) => h.agent), ['quiz'])
  assert.ok(q.results.quiz.questions.every((x) => x.algorithmId === 'edit_distance'))
  const c = (await runAgent('supervisor', { message: 'What should I study next?' }, { ...ctx, usage: [] })).result
  assert.deepEqual(c.handoffs.map((h) => h.agent), ['coach'])
  assert.match(c.message, /Your plan:/)
})

test('offline analyzer fixes found by the evals (each story was misrouted before)', () => {
  assert.equal(guessFamily('Our price list is sorted: 99, 149, 199. We search it thousands of times a day.'), 'search')
  assert.equal(guessFamily('Build a distance table between every pair of our 5 warehouses.'), 'shortest_path')
  assert.equal(guessFamily('How many introductions does Asha need to reach Gopi? Asha knows Ben, Ben knows Dev.'), 'traversal')
  assert.equal(analyzeStory('Sort 200000 log records by timestamp in place.').constraints.size, 200000)
  assert.equal(analyzeStory('Our price list is sorted. We search it thousands of times a day.').constraints.manyQueries, true)
  assert.equal(guessFamily('Sort the marks in ascending order.'), 'sort')
})

// ---------------------------------------------------------------- HTTP

test('HTTP: quiz → answer → coach plan; the removed teacher endpoints answer 404', async (t) => {
  const app = await startApp()
  t.after(() => app.close())
  const quiz = await (await postJson(app.base, '/api/agent/quiz', { studentId: 'web1', algorithmId: 'lcs', count: 2 })).json()
  assert.equal(quiz.questions.length, 2)
  assert.ok(quiz.runId && quiz.usage)
  assert.ok(!JSON.stringify(quiz.questions).includes('"key"'))
  const ans = await (await postJson(app.base, '/api/quiz/answer', { studentId: 'web1', quizId: quiz.quizId, questionId: quiz.questions[0].id, choice: 0 })).json()
  assert.equal(typeof ans.correct, 'boolean')
  assert.equal((await postJson(app.base, '/api/quiz/answer', { studentId: 'web1', quizId: quiz.quizId, questionId: quiz.questions[0].id, choice: 'a' })).status, 400)
  const plan = await (await postJson(app.base, '/api/agent/coach', { studentId: 'web1' })).json()
  assert.equal(plan.status, 'plan')
  const stored = await (await fetch(`${app.base}/api/coach/plan/web1`)).json()
  assert.deepEqual(stored.plan.items, plan.plan.items)
  assert.equal((await postJson(app.base, '/api/agent/quiz', { algorithmId: 'not_real' })).status, 400)
  // v11: the Teacher agent and its data API were removed (AlgoMetis is student-only)
  assert.equal((await postJson(app.base, '/api/agent/teacher', {})).status, 404)
  assert.equal((await fetch(`${app.base}/api/teacher/overview`)).status, 404)
})
