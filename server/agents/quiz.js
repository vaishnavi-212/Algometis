// The Quiz agent (v10). Questions come from REAL step data: the algorithm generators are run on a
// concrete input and the answer key is read from that run (result metric or step statistics) or
// from the catalog (complexity). The LLM only writes the wording. Before a question is shown, a
// verifier re-runs the generator, recomputes the answer key and checks the options.
//
// Tools (allowlist in allowlists.js):
//   get_quiz_history()                      the student's level and accuracy per algorithm (long-term memory)
//   make_question(algorithmId, kind?)       builds a question from a real run; returns facts + a template, never the key
//   write_wording(questionId, text)         the LLM's wording for one question
//   verify_question(questionId)             recomputes the key from a fresh run; checks options and wording
//   publish_quiz(questionIds)               finish: only verified questions are published
//
// Difficulty adapts per algorithm (level 1-3): two correct answers in a row level up, a wrong
// answer levels down. Results feed the Coach (profile.quiz, profile.quizHistory, profile.reviews).

import crypto from 'node:crypto'
import { ALGORITHMS } from '../../shared/registry.js'
import { GENERATORS } from '../../shared/algorithms/index.js'
// v13: names and complexities come from the catalog interface, so approved generated algorithms can
// be quizzed too (complexity questions only: their step data runs in the sandbox, not here)
import { getAlgorithm, algorithmIds, hasAlgorithm, isBuiltin } from '../algorithms/catalog.js'
import { validateFor } from '../../shared/evidence.js'
import { counting } from '../../shared/util.js'
import { validInputs, rng } from '../../shared/inputs.js'
import { runToolLoop } from '../agent/toolLoop.js'
import { T } from '../agent/trace.js'
import { emitTrace } from '../agent/events.js'
import { QUIZ_TOOLS } from './allowlists.js'
import { DATA_RULE } from './safety.js'
import { scheduleAfterQuiz } from './spaced.js'

export const QUIZ_SYSTEM = `You are the Quiz agent of AlgoMetis. You build a short multiple-choice quiz for one student.

1. Call get_quiz_history to see their level per algorithm.
2. For each question, call make_question (pick algorithms the student is learning; vary the kind). It runs the real algorithm and returns the facts and a plain template.
3. Call write_wording with a clear, friendly question in your own words. Keep every number and name from the facts exactly; do not reveal or hint at the answer; do not add options (they are fixed).
4. Call verify_question for each question. If it fails, fix the wording or make another question.
5. Call publish_quiz with the verified question ids.

${DATA_RULE}`

export const QUIZ_TOOL_DEFS = [
  { name: 'get_quiz_history', description: 'The student’s quiz level and accuracy per algorithm.', parameters: { type: 'object', properties: {} } },
  {
    name: 'make_question',
    description: 'Build one multiple-choice question from a real run of the algorithm. Returns facts and a template (not the answer).',
    parameters: { type: 'object', required: ['algorithmId'], properties: { algorithmId: { type: 'string', get enum() { return algorithmIds() } }, kind: { type: 'string', enum: ['complexity', 'result', 'stat'] } } },
  },
  { name: 'write_wording', description: 'Set the wording of a question.', parameters: { type: 'object', required: ['questionId', 'text'], properties: { questionId: { type: 'string' }, text: { type: 'string' } } } },
  { name: 'verify_question', description: 'Recompute the answer key from a fresh run and check the question.', parameters: { type: 'object', required: ['questionId'], properties: { questionId: { type: 'string' } } } },
  { name: 'publish_quiz', description: 'Finish: publish the verified questions.', parameters: { type: 'object', required: ['questionIds'], properties: { questionIds: { type: 'array', items: { type: 'string' }, maxItems: 8 } } } },
]

// ---------------------------------------------------------------- ground truth from real runs

const words = (k) => k.replace(/([A-Z])/g, ' $1').toLowerCase()
const STAT_LABEL = { comparisons: 'comparisons', swaps: 'swaps', shifts: 'shifts', writes: 'array writes', probes: 'probes', edgeChecks: 'edge checks', nodesVisited: 'nodes visited', pops: 'queue pops', relaxations: 'relaxations', expanded: 'nodes expanded', rounds: 'rounds', checks: 'checks', updates: 'table updates', pushes: 'queue pushes', edgesConsidered: 'edges considered', finds: 'find operations', reductions: 'in-degree reductions', nodesOrdered: 'nodes ordered', itemsConsidered: 'items considered', coinChecks: 'coin checks', cells: 'table cells filled' }

/** The input a question is about: the sample (level 1-2) or a seeded random valid input (level 3). */
export function quizInput(algoId, level, seed) {
  const A = ALGORITHMS[algoId]
  if (level < 3) return structuredClone(A.sample)
  const pool = validInputs(algoId, A, validateFor, 6, seed)
  return pool.length ? pool[seed % pool.length] : structuredClone(A.sample)
}

export function describeInput(algoId, input) {
  const kind = ALGORITHMS[algoId].inputKind
  if (kind === 'array_search') return `the list [${input.values.join(', ')}] and target ${input.target}`
  if (kind === 'array_sort') return `the list [${input.values.join(', ')}]`
  if (kind === 'graph') {
    const e = input.edges.map((x) => `${x.from}${input.directed ? '→' : '–'}${x.to}${x.weight != null ? ` (${x.weight})` : ''}`).join(', ')
    return `the ${input.directed ? 'directed' : 'undirected'} graph with edges ${e}${input.source ? `, starting at ${input.source}` : ''}${input.target ? ` (destination ${input.target})` : ''}${input.heuristic ? `, estimates ${Object.entries(input.heuristic).map(([k, v]) => `${k}=${v}`).join(', ')}` : ''}`
  }
  if (kind === 'knapsack') return `items ${input.items.map((i) => `${i.name} (weight ${i.weight}, value ${i.value})`).join(', ')} and capacity ${input.capacity}`
  if (kind === 'activities') return `events ${input.activities.map((a) => `${a.name} ${a.start}–${a.end}`).join(', ')}`
  if (kind === 'strings') return `"${input.a}" and "${input.b}"`
  if (kind === 'coins') return `coins {${input.coins.join(', ')}} and amount ${input.amount}`
  return JSON.stringify(input)
}

/** The fact a question asks for, recomputed from a fresh run every time it is called. */
export function truthOf(q) {
  if (q.kind === 'complexity') return getAlgorithm(q.algorithmId)?.complexity.time ?? null
  const run = counting(() => GENERATORS[q.algorithmId].run(structuredClone(q.input)))
  if (q.kind === 'result') return run.result.metric?.value ?? null
  return run.result.stats?.[q.statKey] ?? null
}

function numericOptions(truth, r) {
  const cands = [truth + 1, truth - 1, truth + 2, truth * 2, truth - 2, Math.round(truth * 1.5), truth + 3, truth + 5].filter((x) => Number.isFinite(x) && x >= 0 && x !== truth)
  const pick = [...new Set(cands)].sort(() => r() - 0.5).slice(0, 3)
  return pick
}

/** Build a question (deterministic for the same algorithm, kind, level and seed). */
export function buildQuestion(algoId, { kind, level = 1, seed = 1 } = {}) {
  const A = getAlgorithm(algoId)
  if (!A) throw new Error(`unknown algorithm ${algoId}`)
  const r = rng(seed * 7919 + level)
  if (!isBuiltin(algoId)) kind = 'complexity'
  const input = kind === 'complexity' ? null : quizInput(algoId, level, seed)
  const run = kind === 'complexity' ? { result: {} } : counting(() => GENERATORS[algoId].run(structuredClone(input)))
  const statKeys = Object.keys(run.result.stats || {}).filter((k) => Number.isFinite(run.result.stats[k]))
  kind ||= level === 1 ? 'complexity' : run.result.metric && level === 2 ? 'result' : 'stat'
  if (kind === 'result' && !Number.isFinite(run.result.metric?.value)) kind = 'stat'
  if (kind === 'stat' && !statKeys.length) kind = 'complexity'
  const q = { id: crypto.randomUUID().slice(0, 8), algorithmId: algoId, kind, level, input: kind === 'complexity' ? null : input }
  let truth
  let ask
  if (kind === 'complexity') {
    truth = A.complexity.time
    const others = [...new Set(Object.values(ALGORITHMS).map((x) => x.complexity.time).filter((t) => t !== truth))].sort(() => r() - 0.5).slice(0, 3)
    q.options = [truth, ...others]
    ask = `What is the worst-case time complexity of ${A.name}?`
  } else {
    if (kind === 'stat') q.statKey = statKeys[Math.floor(r() * statKeys.length)]
    truth = kind === 'result' ? run.result.metric.value : run.result.stats[q.statKey]
    q.options = [truth, ...numericOptions(truth, r)]
    const what = kind === 'result' ? run.result.metric.label.toLowerCase() : `number of ${STAT_LABEL[q.statKey] || words(q.statKey)}`
    q.asked = what
    ask = `Run ${A.name} on ${describeInput(algoId, input)}. What is the ${what}${kind === 'stat' ? ' (as counted in the visualizer)' : ''}?`
  }
  // shuffle options deterministically; the key is the index of the truth
  q.options = q.options.map((o) => [o, r()]).sort((a, b) => a[1] - b[1]).map(([o]) => o)
  q.key = q.options.indexOf(truth)
  q.template = ask
  q.text = ask
  q.facts = { algorithm: A.name, input: q.input ? describeInput(algoId, q.input) : null, asked: q.asked || 'worst-case time complexity' }
  return q
}

/** Verifier: recompute the key from a fresh run; options must be distinct with exactly one correct. */
export function verifyQuestion(q) {
  const problems = []
  const truth = truthOf(q)
  if (truth == null) problems.push('No ground truth could be computed.')
  const matches = q.options.filter((o) => o === truth).length
  if (matches !== 1) problems.push(`Exactly one option must equal the recomputed answer (found ${matches}).`)
  if (q.options[q.key] !== truth) problems.push('The stored answer key does not match the recomputed answer.')
  if (new Set(q.options.map(String)).size !== q.options.length) problems.push('Options are not distinct.')
  const text = String(q.text || '')
  if (text.length < 15) problems.push('The wording is too short.')
  if (/\b(answer|correct option) is\b/i.test(text)) problems.push('The wording reveals the answer.')
  if (q.input) {
    // every number of the input must survive the rewording (the question is about THIS data)
    const need = [...new Set((describeInput(q.algorithmId, q.input).match(/-?\d+(\.\d+)?/g) || []))]
    const missing = need.filter((n) => !new RegExp(`(^|[^\\d.])${n.replace('.', '\\.')}($|[^\\d])`).test(text))
    if (missing.length) problems.push(`The wording dropped numbers from the data: ${missing.slice(0, 5).join(', ')}.`)
  } else if (!text.includes(getAlgorithm(q.algorithmId)?.name.split(' (')[0])) problems.push('Name the algorithm in the question.')
  return { ok: problems.length === 0, problems, truth }
}

/** What the student sees (no key). */
export const publicQuestion = (q) => ({ id: q.id, algorithmId: q.algorithmId, algorithmName: getAlgorithm(q.algorithmId)?.name || q.algorithmId, kind: q.kind, level: q.level, text: q.text, options: q.options.map(String) })

// ---------------------------------------------------------------- memory (feeds the Coach)

export function quizHistory(profile) {
  const per = profile?.quiz && typeof profile.quiz === 'object' ? profile.quiz : {}
  return {
    perAlgorithm: Object.fromEntries(Object.entries(per).map(([k, v]) => [k, { level: v.level, correct: v.correct, total: v.total, accuracy: v.total ? Math.round((v.correct / v.total) * 100) / 100 : null, streak: v.streak }])),
    recent: (profile?.quizHistory || []).slice(0, 10),
  }
}

/** Record an answer: accuracy, adaptive level (2 right in a row → up, wrong → down), spaced review. */
export function recordAnswer(store, studentId, q, correct, now = Date.now()) {
  return store.update(studentId, (p) => {
    p.quiz = p.quiz && typeof p.quiz === 'object' ? p.quiz : {}
    const s = Object.hasOwn(p.quiz, q.algorithmId) ? p.quiz[q.algorithmId] : (p.quiz[q.algorithmId] = { level: 1, correct: 0, total: 0, streak: 0 })
    s.total++
    if (correct) {
      s.correct++
      s.streak = Math.max(0, s.streak) + 1
      if (s.streak >= 2 && s.level < 3) {
        s.level++
        s.streak = 0
      }
    } else {
      s.streak = 0
      s.level = Math.max(1, s.level - 1)
    }
    s.last = new Date(now).toISOString()
    p.quizHistory = [{ algorithmId: q.algorithmId, kind: q.kind, level: q.level, correct, at: s.last }, ...(Array.isArray(p.quizHistory) ? p.quizHistory : [])].slice(0, 50)
    scheduleAfterQuiz(p, q.algorithmId, correct, now)
  })
}

// ---------------------------------------------------------------- the agent

/**
 * runQuiz({ algorithmId?, count? }, { llm, store, studentId, quizzes })
 * `quizzes` is a key-value store ({ get, put }) holding answer keys server-side.
 */
export async function runQuiz({ algorithmId, count = 3 } = {}, { llm, store, studentId = 'anonymous', quizzes, maxTurns = 24 } = {}) {
  count = Math.max(1, Math.min(5, Number(count) || 3))
  if (algorithmId && !hasAlgorithm(algorithmId)) throw Object.assign(new Error(`unknown algorithm "${algorithmId}"`), { status: 400, expose: true })
  const profile = store?.getProfile?.(studentId)
  const history = quizHistory(profile)
  const made = new Map()
  let seedBase = Number.parseInt(crypto.randomUUID().slice(0, 6), 16)
  let published = null
  let historyLoaded = false
  const topics = pickTopics({ algorithmId, history, profile, count })
  const checks = []
  const handlers = {
    get_quiz_history: async () => (historyLoaded = true) && ({ ...history, studied: Object.keys(profile?.studied || {}), requested: algorithmId || null }),
    make_question: async ({ algorithmId: id, kind }) => {
      if (made.size >= count * 3) return { error: 'Too many questions made; publish the verified ones.' }
      const level = history.perAlgorithm[id]?.level || 1
      const q = buildQuestion(id, { kind, level, seed: ++seedBase })
      made.set(q.id, q)
      return { questionId: q.id, algorithmId: id, kind: q.kind, level, facts: q.facts, template: q.template, options: q.options.map(String) }
    },
    write_wording: async ({ questionId, text }) => {
      const q = made.get(questionId)
      if (!q) return { error: `Unknown question "${questionId}".` }
      q.text = String(text).slice(0, 800)
      q.worded = true
      q.verified = null
      return { ok: true }
    },
    verify_question: async ({ questionId }) => {
      const q = made.get(questionId)
      if (!q) return { error: `Unknown question "${questionId}".` }
      const v = verifyQuestion(q)
      q.verified = v.ok
      const e = T.check('quiz', `Verifier: question ${questionId} ${v.ok ? 'passed' : 'failed'}`, v.ok ? 'Answer key recomputed from a fresh run; options distinct; wording keeps the data.' : v.problems.join(' '), v.ok)
      emitTrace(e)
      checks.push(e)
      return v.ok ? { ok: true } : { error: `Verifier: ${v.problems.join(' ')}` }
    },
    publish_quiz: async ({ questionIds }) => {
      const ok = questionIds.filter((qid) => made.get(qid)?.verified === true)
      if (!ok.length) return { error: 'None of these questions passed verify_question.' }
      published = ok.slice(0, count)
      return { ok: true, published: published.length }
    },
  }
  let loop = { trace: [], turns: 0 }
  try {
    if (!llm) throw new Error('no LLM')
    loop = await runToolLoop({
      llm,
      system: QUIZ_SYSTEM,
      messages: [{ role: 'user', content: `Make a quiz of ${count} question(s)${algorithmId ? ` about ${getAlgorithm(algorithmId).name} (${algorithmId})` : ''}.` }],
      tools: QUIZ_TOOL_DEFS,
      handlers,
      maxTurns,
      node: 'quiz',
      stopTool: 'publish_quiz',
      allow: QUIZ_TOOLS,
      purpose: 'quiz',
      agent: 'quiz',
      hint: () => ({ count, topics, historyLoaded, made: [...made.values()].map((q) => ({ id: q.id, algorithmId: q.algorithmId, kind: q.kind, verified: q.verified, worded: !!q.worded, template: q.template })) }),
    })
  } catch (e) {
    const t = T.error('quiz', 'LLM unavailable: building the quiz with the deterministic plan', e.message)
    emitTrace(t)
    loop.trace.push(t)
  }
  const trace = loop.trace
  let source = 'agent'
  if (!published) {
    // Fallback: deterministic questions with template wording, verified the same way.
    source = 'rules'
    const pick = pickTopics({ algorithmId, history, profile, count })
    published = []
    for (const id of pick) {
      const q = buildQuestion(id, { level: history.perAlgorithm[id]?.level || 1, seed: ++seedBase })
      if (verifyQuestion(q).ok) {
        q.verified = true
        made.set(q.id, q)
        published.push(q.id)
      }
    }
    const t = T.decision('quiz', 'Published template questions (verified)', `${published.length} question(s)`)
    emitTrace(t)
    trace.push(t)
  }
  const questions = published.map((id) => made.get(id))
  const quizId = crypto.randomUUID()
  await quizzes?.put(`quiz:${quizId}`, { quizId, studentId, createdAt: Date.now(), questions: questions.map((q) => ({ id: q.id, algorithmId: q.algorithmId, kind: q.kind, level: q.level, input: q.input, statKey: q.statKey, options: q.options, key: q.key, text: q.text, asked: q.asked })) })
  return { status: 'quiz', quizId, questions: questions.map(publicQuestion), source, verifiedCount: questions.length, history, trace: [...trace, ...checks.filter((c) => !trace.includes(c))] }
}

/** Which algorithms to quiz: the requested one, else weakest quizzed, else recently studied, else beginner topics. */
export function pickTopics({ algorithmId, history, profile, count }) {
  if (algorithmId) return Array(count).fill(algorithmId)
  const weak = Object.entries(history.perAlgorithm).sort((a, b) => (a[1].accuracy ?? 1) - (b[1].accuracy ?? 1)).map(([k]) => k)
  const studied = Object.entries(profile?.studied || {}).sort((a, b) => String(b[1].last).localeCompare(String(a[1].last))).map(([k]) => k)
  const pool = [...new Set([...weak, ...studied, 'binary_search', 'bubble_sort', 'bfs', 'dijkstra', 'merge_sort'])].filter((id) => hasAlgorithm(id))
  return pool.slice(0, count)
}

/** Check one answer against the stored key; records the result for the Coach. */
export async function answerQuiz({ quizId, questionId, choice }, { store, studentId = 'anonymous', quizzes }) {
  const quiz = await quizzes?.get(`quiz:${quizId}`)
  if (!quiz) throw Object.assign(new Error('quiz not found (it may have expired)'), { status: 404, expose: true })
  if (quiz.studentId !== studentId) throw Object.assign(new Error('this quiz belongs to another student'), { status: 403, expose: true })
  const q = quiz.questions.find((x) => x.id === questionId)
  if (!q) throw Object.assign(new Error('question not found'), { status: 404, expose: true })
  if (q.answered != null) return { correct: q.answered === q.key, correctIndex: q.key, alreadyAnswered: true, explanation: q.explanation }
  const truth = truthOf(q) // the key is recomputed again at answer time
  const correctIndex = q.options.findIndex((o) => o === truth)
  const correct = choice === correctIndex
  const A = getAlgorithm(q.algorithmId) || { name: q.algorithmId, complexity: { time: truth, space: '?' } }
  const explanation =
    q.kind === 'complexity'
      ? `${A.name} runs in ${A.complexity.time} in the worst case (space ${A.complexity.space}).`
      : `Running ${A.name} on this data gives ${q.asked} = ${truth}. Open the visualizer to watch every step: #/visualize/${q.algorithmId}`
  q.answered = choice
  q.explanation = explanation
  await quizzes.put(`quiz:${quizId}`, quiz)
  const p = studentId !== 'anonymous' && store?.update ? recordAnswer(store, studentId, q, correct) : null
  return { correct, correctIndex, explanation, level: p?.quiz?.[q.algorithmId]?.level ?? null, nextReview: p?.reviews?.[q.algorithmId]?.due ?? null }
}
