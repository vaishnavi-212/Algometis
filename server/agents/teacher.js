// The Teacher agent (v10). Answers class-level questions ("which topic is the class weakest in?")
// over aggregate, anonymous data. It only has query tools; no tool returns a student id or a single
// student's record, and any group smaller than MIN_GROUP students is suppressed.
//
// Tools (allowlist in allowlists.js):
//   class_overview()            class size, activity, quiz accuracy; the previous answer's snapshot
//   topic_stats(algorithmId?)   per-topic counts and quiz accuracy
//   weakest_topics(limit?)      topics ranked by quiz accuracy, then by tutor struggles
//   common_code_issues()        how many students repeat each kind of C mistake
//   answer_teacher(answer)      finish; verifier: every number must come from a tool result, no ids
//
// Admin only (ADMIN_TOKEN, or a local request when no token is set): see server/http/routes.js.

import { ALGORITHMS } from '../../shared/registry.js'
import { runToolLoop } from '../agent/toolLoop.js'
import { T } from '../agent/trace.js'
import { emitTrace } from '../agent/events.js'
import { TEACHER_TOOLS } from './allowlists.js'
import { DATA_RULE, delimit } from './safety.js'

export const MIN_GROUP = 3

export const TEACHER_SYSTEM = `You are the Teacher agent of AlgoMetis. A teacher asks about their class. You can only see aggregate, anonymous statistics through tools.

Call the tools you need (class_overview first), then call answer_teacher with a short answer (3-6 sentences) that cites the numbers from the tool results, and one concrete teaching suggestion. Never guess numbers; if the data is too small (suppressed), say so. ${DATA_RULE}`

const ids = Object.keys(ALGORITHMS)
export const TEACHER_TOOL_DEFS = [
  { name: 'class_overview', description: 'Class size, activity and overall quiz accuracy.', parameters: { type: 'object', properties: {} } },
  { name: 'topic_stats', description: 'Aggregate statistics per topic (or one topic).', parameters: { type: 'object', properties: { algorithmId: { type: 'string', enum: ids } } } },
  { name: 'weakest_topics', description: 'Topics ranked from weakest: by quiz accuracy, then tutor struggles.', parameters: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 10 } } } },
  { name: 'common_code_issues', description: 'How many students repeat each kind of C code-review mistake.', parameters: { type: 'object', properties: {} } },
  { name: 'answer_teacher', description: 'Finish with the answer for the teacher.', parameters: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } } },
]

const pct = (x) => (x == null ? null : Math.round(x * 100))

/** Aggregate statistics from profile views. Pure function: easy to test, never exposes ids. */
export function aggregate(profiles) {
  const topics = {}
  const t = (id) => (topics[id] ||= { students: new Set(), quizStudents: new Set(), answers: 0, correct: 0, tutorQuestions: 0, struggling: new Set() })
  const issues = {}
  let active = 0
  let answers = 0
  let correct = 0
  let reviews = 0
  profiles.forEach((p, i) => {
    const anon = i // index only: the id never enters the aggregate
    let any = false
    for (const id of Object.keys(p.studied || {})) if (Object.hasOwn(ALGORITHMS, id)) (t(id).students.add(anon), (any = true))
    for (const [id, n] of Object.entries(p.tutorQuestions || {})) {
      if (!Object.hasOwn(ALGORITHMS, id)) continue
      t(id).tutorQuestions += n
      if (n >= 3) t(id).struggling.add(anon)
      any = true
    }
    for (const [id, q] of Object.entries(p.quiz && typeof p.quiz === 'object' ? p.quiz : {})) {
      if (!Object.hasOwn(ALGORITHMS, id) || !Number.isFinite(q?.total)) continue
      const x = t(id)
      x.quizStudents.add(anon)
      x.answers += q.total
      x.correct += q.correct || 0
      answers += q.total
      correct += q.correct || 0
      any = true
    }
    const kinds = new Set((Array.isArray(p.codeReviews) ? p.codeReviews : []).flatMap((r) => r.issueKinds || []))
    if (Array.isArray(p.codeReviews) && p.codeReviews.length) (reviews += p.codeReviews.length), (any = true)
    for (const k of kinds) (issues[k] ||= new Set()).add(anon)
    if (any) active++
  })
  const topicRows = Object.entries(topics).map(([id, x]) => ({
    algorithmId: id,
    name: ALGORITHMS[id].name,
    students: x.students.size,
    quizStudents: x.quizStudents.size,
    quizAnswers: x.answers,
    accuracy: x.answers ? Math.round((x.correct / x.answers) * 100) / 100 : null,
    tutorQuestions: x.tutorQuestions,
    struggling: x.struggling.size,
  }))
  return {
    students: profiles.length,
    active,
    quizAnswers: answers,
    accuracy: answers ? Math.round((correct / answers) * 100) / 100 : null,
    codeReviews: reviews,
    topics: topicRows,
    codeIssues: Object.entries(issues).map(([kind, s]) => ({ kind, students: s.size })),
  }
}

/** k-anonymity: hide rows that describe fewer than MIN_GROUP students. */
export function suppress(agg) {
  const big = (n) => n >= MIN_GROUP
  const topics = agg.topics.filter((r) => big(Math.max(r.students, r.quizStudents)))
  const topicsOut = topics.map((r) => (big(r.quizStudents) ? r : { ...r, quizAnswers: null, accuracy: null, note: `quiz data from fewer than ${MIN_GROUP} students is hidden` }))
  return {
    students: agg.students,
    active: big(agg.active) ? agg.active : null,
    quizAnswers: big(agg.active) ? agg.quizAnswers : null,
    accuracy: big(agg.active) ? agg.accuracy : null,
    codeReviews: big(agg.active) ? agg.codeReviews : null,
    topics: topicsOut,
    suppressedTopics: agg.topics.length - topics.length,
    codeIssues: agg.codeIssues.filter((r) => big(r.students)),
    minGroup: MIN_GROUP,
    note: big(agg.active) ? undefined : `Fewer than ${MIN_GROUP} active students: details are hidden to keep them anonymous.`,
  }
}

export function weakest(data, limit = 3) {
  const withQuiz = data.topics.filter((r) => r.accuracy != null).sort((a, b) => a.accuracy - b.accuracy || b.quizAnswers - a.quizAnswers)
  const byStruggle = data.topics.filter((r) => r.accuracy == null && r.struggling > 0).sort((a, b) => b.struggling / b.students - a.struggling / a.students)
  return [...withQuiz, ...byStruggle].slice(0, limit).map((r) => ({ algorithmId: r.algorithmId, name: r.name, accuracy: r.accuracy, accuracyPercent: pct(r.accuracy), quizAnswers: r.quizAnswers, struggling: r.struggling, students: r.students }))
}

/** Verifier: numbers must come from tool results; no student ids; no single-student claims. */
export function verifyTeacherAnswer(text, results, forbiddenIds = []) {
  const problems = []
  const s = String(text || '')
  if (s.trim().length < 20) problems.push('The answer is too short.')
  const allowed = new Set()
  const walk = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      allowed.add(String(v))
      if (v > 0 && v <= 1) allowed.add(String(Math.round(v * 100))) // 0.42 → 42%
    } else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(results)
  for (const n of s.match(/\d+(?:\.\d+)?/g) || []) if (!allowed.has(n) && !allowed.has(String(Number(n)))) problems.push(`The number ${n} does not appear in any tool result.`)
  for (const id of forbiddenIds) if (id.length >= 3 && s.includes(id)) problems.push('The answer mentions a student id; only aggregate data may be shared.')
  return { ok: problems.length === 0, problems: [...new Set(problems)] }
}

export function composeTeacherAnswer(r) {
  const o = r.class_overview
  if (!o) return 'No class data is available yet.'
  if (o.note && !o.topics?.length) return `There are ${o.students} student profile(s). ${o.note}`
  const parts = [`${o.active ?? 'Some'} of ${o.students} students are active${o.accuracy != null ? `, with ${pct(o.accuracy)}% correct quiz answers overall (${o.quizAnswers} answers)` : ''}.`]
  const w = r.weakest_topics?.topics || []
  if (w.length) {
    const top = w[0]
    parts.push(top.accuracy != null ? `The weakest topic is ${top.name}: ${top.accuracyPercent}% correct over ${top.quizAnswers} quiz answers.` : `The topic with the most struggling students is ${top.name} (${top.struggling} of ${top.students} students asked the tutor 3 or more questions).`)
    if (w[1]) parts.push(`Next: ${w[1].name}${w[1].accuracyPercent != null ? ` (${w[1].accuracyPercent}%)` : ''}.`)
    parts.push(`Suggestion: revisit ${top.name} in class with the step-by-step visualizer, then set a short quiz on it.`)
  } else parts.push('No topic has enough quiz data yet (each group needs at least 3 students).')
  const ci = r.common_code_issues?.issues || []
  if (ci.length) parts.push(`Most repeated C mistake: ${ci[0].kind} (${ci[0].students} students).`)
  if (o.suppressedTopics) parts.push(`${o.suppressedTopics} topic(s) with fewer than ${MIN_GROUP} students are hidden.`)
  return parts.join(' ')
}

/**
 * runTeacher({ question }, { llm, store, history })
 * `history` ({ get, put }) keeps the previous answer's snapshot so changes can be reported.
 */
export async function runTeacher({ question }, { llm, store, history, maxTurns = 8, now = () => Date.now() } = {}) {
  const profiles = store.listProfiles()
  const data = suppress(aggregate(profiles))
  const previous = (await history?.get('teacher:last')) || null
  const results = {}
  let accepted = null
  let attempts = 0
  const checks = []
  const handlers = {
    class_overview: async () => (results.class_overview = { students: data.students, active: data.active, quizAnswers: data.quizAnswers, accuracy: data.accuracy, codeReviews: data.codeReviews, suppressedTopics: data.suppressedTopics, minGroup: MIN_GROUP, note: data.note, topics: data.topics.length, previous: previous ? { at: previous.at, weakest: previous.weakest } : null }),
    topic_stats: async ({ algorithmId }) => (results[`topic_stats${algorithmId ? `:${algorithmId}` : ''}`] = { topics: algorithmId ? data.topics.filter((r) => r.algorithmId === algorithmId) : data.topics, note: algorithmId && !data.topics.some((r) => r.algorithmId === algorithmId) ? `No data, or fewer than ${MIN_GROUP} students.` : undefined }),
    weakest_topics: async ({ limit = 3 }) => (results.weakest_topics = { topics: weakest(data, limit) }),
    common_code_issues: async () => (results.common_code_issues = { issues: [...data.codeIssues].sort((a, b) => b.students - a.students) }),
    answer_teacher: async ({ answer }) => {
      attempts++
      const v = verifyTeacherAnswer(answer, results, profiles.map((p) => p.id))
      const e = T.check('teacher', v.ok ? 'Verifier: every number comes from the tools' : 'Verifier: answer rejected', v.ok ? 'No student ids; numbers match tool results.' : v.problems.join(' '), v.ok)
      emitTrace(e)
      checks.push(e)
      if (!v.ok) return { error: `Verifier: ${v.problems.join(' ')}` }
      accepted = answer
      return { ok: true }
    },
  }
  let loop = { trace: [], turns: 0 }
  try {
    if (!llm) throw new Error('no LLM')
    loop = await runToolLoop({
      llm,
      system: TEACHER_SYSTEM,
      messages: [{ role: 'user', content: delimit('teacher_question', String(question || 'Which topic is the class weakest in?')) }],
      tools: TEACHER_TOOL_DEFS,
      handlers,
      maxTurns,
      node: 'teacher',
      stopTool: 'answer_teacher',
      allow: TEACHER_TOOLS,
      purpose: 'teacher',
      agent: 'teacher',
      hint: () => ({ results, composed: composeTeacherAnswer(results) }),
    })
  } catch (e) {
    loop.trace.push(T.error('teacher', 'LLM unavailable: deterministic answer', e.message))
  }
  const trace = loop.trace
  let source = 'agent'
  if (!accepted) {
    for (const name of ['class_overview', 'weakest_topics', 'common_code_issues']) if (!results[name]) await handlers[name]({})
    accepted = composeTeacherAnswer(results)
    source = 'rules'
    const e = T.decision('teacher', 'Using the rule-based answer', attempts ? 'The agent’s answer did not pass the verifier.' : 'The agent did not answer.')
    emitTrace(e)
    trace.push(e)
  }
  const weak = weakest(data, 3).map((r) => r.algorithmId)
  await history?.put('teacher:last', { at: new Date(now()).toISOString(), weakest: weak })
  return { status: 'answer', answer: accepted, source, data: { overview: { students: data.students, active: data.active, accuracy: data.accuracy, quizAnswers: data.quizAnswers }, weakest: weakest(data, 5), codeIssues: data.codeIssues, suppressedTopics: data.suppressedTopics, minGroup: MIN_GROUP }, trace: [...trace, ...checks.filter((c) => !trace.includes(c))] }
}
