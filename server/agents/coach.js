// The Coach (learning-path) agent (v10). It builds a short "what to do next" plan for one student,
// with spaced repetition, and revises it as their results change (quiz answers, studied topics,
// tutor struggles, recurring code-review mistakes). The plan is stored in long-term memory.
//
// Tools (allowlist in allowlists.js):
//   get_profile()                              studied topics, struggles, recent recommendations, current plan
//   search_catalog(query?, category?, difficulty?)  algorithms to consider
//   get_prerequisites(algorithmId)             what should be learned first
//   get_quiz_history()                         accuracy and level per algorithm
//   schedule_review(algorithmId, days, reason) spaced-repetition review date
//   save_plan(items, goal?)                    finish; checked by a deterministic verifier
//
// Verifier (code): catalog ids only, no duplicates, 1-6 items, every "learn" item's prerequisites
// are studied or come earlier in the plan, "review" items are topics the student has met before.

import { ALGORITHMS, CATEGORIES } from '../../shared/registry.js'
import { LEARNING } from '../../shared/learning.js'
import { runToolLoop } from '../agent/toolLoop.js'
import { T } from '../agent/trace.js'
import { emitTrace } from '../agent/events.js'
import { COACH_TOOLS } from './allowlists.js'
import { DATA_RULE, delimit } from './safety.js'
import { quizHistory } from './quiz.js'
import { scheduleReview, dueReviews } from './spaced.js'

export const COACH_SYSTEM = `You are the Coach agent of AlgoMetis, an algorithms tutor. You plan what one student should do next.

1. Call get_profile and get_quiz_history to see what they studied, where they struggle and what is due for review.
2. Use search_catalog and get_prerequisites to choose new topics they are ready for.
3. Call schedule_review for weak or due topics (short intervals for weak topics, longer for strong ones).
4. Call save_plan with 3-5 items in order. Each item: algorithmId, action ("review", "learn", "practice" or "quiz") and a one-sentence reason based on the data you saw. Put due reviews and weak topics first. Never plan a topic before its prerequisites.

If save_plan returns a verifier error, fix the plan and call it again. ${DATA_RULE}`

const ids = Object.keys(ALGORITHMS)
export const COACH_TOOL_DEFS = [
  { name: 'get_profile', description: 'The student’s long-term memory: studied topics, struggles, recommendations, code-review mistakes, due reviews and the current plan.', parameters: { type: 'object', properties: {} } },
  {
    name: 'search_catalog',
    description: 'Search the algorithm catalog.',
    parameters: { type: 'object', properties: { query: { type: 'string' }, category: { type: 'string', enum: CATEGORIES.map((c) => c.id) }, difficulty: { type: 'string', enum: ['Beginner', 'Intermediate', 'Advanced'] } } },
  },
  { name: 'get_prerequisites', description: 'Algorithms to know before this one.', parameters: { type: 'object', required: ['algorithmId'], properties: { algorithmId: { type: 'string', enum: ids } } } },
  { name: 'get_quiz_history', description: 'Quiz level and accuracy per algorithm, and recent answers.', parameters: { type: 'object', properties: {} } },
  {
    name: 'schedule_review',
    description: 'Schedule a spaced-repetition review of an algorithm in N days.',
    parameters: { type: 'object', required: ['algorithmId', 'days'], properties: { algorithmId: { type: 'string', enum: ids }, days: { type: 'integer', minimum: 1, maximum: 60 }, reason: { type: 'string' } } },
  },
  {
    name: 'save_plan',
    description: 'Finish: save the ordered plan.',
    parameters: {
      type: 'object',
      required: ['items'],
      properties: {
        goal: { type: 'string' },
        items: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'object', required: ['algorithmId', 'action', 'reason'], properties: { algorithmId: { type: 'string', enum: ids }, action: { type: 'string', enum: ['review', 'learn', 'practice', 'quiz'] }, reason: { type: 'string' } } } },
      },
    },
  },
]

/** Pedagogical prerequisites (what to know first). */
export const PREREQUISITES = {
  linear_search: [],
  binary_search: ['linear_search'],
  bubble_sort: [],
  insertion_sort: ['bubble_sort'],
  merge_sort: ['insertion_sort'],
  quick_sort: ['merge_sort'],
  bfs: [],
  dfs: ['bfs'],
  dijkstra: ['bfs'],
  astar: ['dijkstra'],
  bellman_ford: ['dijkstra'],
  floyd_warshall: ['dijkstra'],
  prim: ['dijkstra'],
  kruskal: ['bfs'],
  topological_sort: ['dfs'],
  fractional_knapsack: [],
  activity_selection: [],
  greedy_coin_change: [],
  knapsack_01: ['fractional_knapsack'],
  lcs: ['knapsack_01'],
  edit_distance: ['lcs'],
  coin_change: ['greedy_coin_change'],
}
const prereqs = (id) => (Object.hasOwn(PREREQUISITES, id) ? PREREQUISITES[id] : [])

const GOAL_CATEGORY = [
  [/graph|route|path|network|bfs|dfs|dijkstra|tree/i, 'graphs'],
  [/sort/i, 'sorting'],
  [/search/i, 'searching'],
  [/dynamic|\bdp\b|knapsack|lcs|edit distance/i, 'dp'],
  [/greedy|schedul|coin/i, 'greedy'],
]

/** Everything the plan is based on, from long-term memory. */
export function learnerState(profile, now = Date.now()) {
  const history = quizHistory(profile)
  const studied = Object.keys(profile?.studied || {}).filter((k) => Object.hasOwn(ALGORITHMS, k))
  const quizzed = Object.keys(history.perAlgorithm)
  const weak = Object.entries(history.perAlgorithm)
    .filter(([, v]) => v.total >= 1 && (v.accuracy ?? 1) < 0.6)
    .map(([k]) => k)
  const strong = Object.entries(history.perAlgorithm)
    .filter(([, v]) => v.total >= 2 && (v.accuracy ?? 0) >= 0.8)
    .map(([k]) => k)
  const recurringCode = [...new Set((profile?.codeReviews || []).flatMap((r) => r.issueKinds || []))]
  return { studied, quizzed, weak, strong, struggles: profile?.struggles || [], due: dueReviews(profile, now).map((r) => r.algorithmId), recurringCode, history }
}

/** Verifier for a proposed plan. */
export function verifyPlan(items, state) {
  const problems = []
  if (!Array.isArray(items) || !items.length) return { ok: false, problems: ['The plan is empty.'] }
  if (items.length > 6) problems.push('At most 6 items.')
  const seen = new Set()
  const known = new Set([...state.studied, ...state.quizzed])
  items.forEach((it, i) => {
    if (!Object.hasOwn(ALGORITHMS, it.algorithmId)) return problems.push(`Item ${i + 1}: "${it.algorithmId}" is not in the catalog.`)
    if (seen.has(it.algorithmId)) problems.push(`Item ${i + 1}: ${it.algorithmId} appears twice.`)
    if (!String(it.reason || '').trim()) problems.push(`Item ${i + 1}: give a reason.`)
    if (it.action === 'review' && !known.has(it.algorithmId)) problems.push(`Item ${i + 1}: ${it.algorithmId} cannot be reviewed; the student has not met it yet (use "learn").`)
    if (it.action === 'learn') {
      const missing = prereqs(it.algorithmId).filter((p) => !known.has(p) && !seen.has(p))
      if (missing.length) problems.push(`Item ${i + 1}: learn ${missing.join(', ')} before ${it.algorithmId} (prerequisite).`)
    }
    seen.add(it.algorithmId)
  })
  return { ok: problems.length === 0, problems }
}

/** The deterministic plan (offline path, and the fallback if the LLM's plan fails twice). */
export function proposePlan(state, { goal } = {}) {
  const items = []
  const add = (algorithmId, action, reason) => {
    if (items.length < 5 && !items.some((x) => x.algorithmId === algorithmId) && Object.hasOwn(ALGORITHMS, algorithmId)) items.push({ algorithmId, action, reason })
  }
  for (const id of state.due) add(id, 'review', 'Its spaced-repetition review is due.')
  for (const id of state.weak) add(id, 'practice', `Quiz accuracy is ${Math.round((state.history.perAlgorithm[id]?.accuracy ?? 0) * 100)}%: practise it in the visualizer, then retake the quiz.`)
  for (const id of state.struggles) if (Object.hasOwn(ALGORITHMS, id)) add(id, 'review', 'You asked the tutor several questions about it.')
  const known = new Set([...state.studied, ...state.quizzed])
  const goalCat = goal ? GOAL_CATEGORY.find(([re]) => re.test(goal))?.[1] : null
  const order = { Beginner: 0, Intermediate: 1, Advanced: 2 }
  const ready = ids
    .filter((id) => !known.has(id) && prereqs(id).every((p) => known.has(p)))
    .sort((a, b) => (goalCat ? (ALGORITHMS[b].category === goalCat) - (ALGORITHMS[a].category === goalCat) : 0) || order[LEARNING[a].difficulty] - order[LEARNING[b].difficulty] || ids.indexOf(a) - ids.indexOf(b))
  // follow-ups suggested by what the student studied most recently come first among equals
  for (const id of ready.slice(0, 2)) add(id, 'learn', prereqs(id).length ? `You know ${prereqs(id).join(', ')}, so you are ready for it.` : `A ${LEARNING[id].difficulty.toLowerCase()} topic${goalCat && ALGORITHMS[id].category === goalCat ? ' for your goal' : ''}.`)
  const quizTarget = state.studied.find((id) => !state.quizzed.includes(id))
  if (quizTarget) add(quizTarget, 'quiz', 'You studied it but have not been quizzed on it yet.')
  if (!items.length) add('binary_search', 'learn', 'A good first topic.')
  return items
}

/**
 * runCoach({ goal? }, { llm, store, studentId })
 * @returns {{ status: 'plan', plan, changes, reviews, source, trace }}
 */
export async function runCoach({ goal } = {}, { llm, store, studentId = 'anonymous', now = () => Date.now(), maxTurns = 12 } = {}) {
  const profile = store.getProfile(studentId)
  const state = learnerState(profile, now())
  const previous = profile.plan || null
  let saved = null
  let attempts = 0
  const scheduled = []
  const checks = []
  const persist = studentId !== 'anonymous' && store.update
  const handlers = {
    get_profile: async () => ({
      studied: Object.fromEntries(Object.entries(profile.studied || {}).map(([k, v]) => [k, { count: v.count, last: v.last }])),
      struggles: state.struggles,
      recentRecommendations: (profile.recommended || []).slice(0, 5).map((r) => r.algoId),
      recurringCodeMistakes: state.recurringCode,
      dueReviews: state.due,
      currentPlan: previous ? previous.items : null,
      goal: goal || null,
    }),
    search_catalog: async ({ query, category, difficulty }) => {
      const q = String(query || '').toLowerCase()
      const hits = ids.filter((id) => (!category || ALGORITHMS[id].category === category) && (!difficulty || LEARNING[id].difficulty === difficulty) && (!q || `${id} ${ALGORITHMS[id].name} ${ALGORITHMS[id].whenToUse}`.toLowerCase().includes(q)))
      return { results: hits.slice(0, 12).map((id) => ({ id, name: ALGORITHMS[id].name, category: ALGORITHMS[id].category, difficulty: LEARNING[id].difficulty, studied: state.studied.includes(id) })) }
    },
    get_prerequisites: async ({ algorithmId }) => ({ algorithmId, prerequisites: prereqs(algorithmId), missing: prereqs(algorithmId).filter((p) => !state.studied.includes(p) && !state.quizzed.includes(p)) }),
    get_quiz_history: async () => state.history,
    schedule_review: async ({ algorithmId, days, reason }) => {
      const at = now()
      const entry = persist ? store.update(studentId, (p) => scheduleReview(p, algorithmId, days, at, reason)).reviews[algorithmId] : scheduleReview({}, algorithmId, days, at, reason)
      scheduled.push({ algorithmId, due: entry.due, days: entry.interval })
      return { ok: true, algorithmId, due: entry.due }
    },
    save_plan: async ({ items, goal: g }) => {
      attempts++
      const v = verifyPlan(items, state)
      const e = T.check('coach', v.ok ? 'Verifier: plan accepted' : 'Verifier: plan rejected', v.ok ? 'Catalog ids, no duplicates, prerequisites first, reviews only of known topics.' : v.problems.join(' '), v.ok)
      emitTrace(e)
      checks.push(e)
      if (!v.ok) return { error: `Verifier: ${v.problems.join(' ')}` }
      saved = { items: items.map((it) => ({ algorithmId: it.algorithmId, action: it.action, reason: String(it.reason).slice(0, 300) })), goal: g || goal || null }
      return { ok: true }
    },
  }
  let loop = { trace: [], turns: 0 }
  try {
    if (!llm) throw new Error('no LLM')
    loop = await runToolLoop({
      llm,
      system: COACH_SYSTEM,
      messages: [{ role: 'user', content: goal ? `Plan my next steps. My goal:\n${delimit('student_goal', goal)}` : 'Plan my next steps.' }],
      tools: COACH_TOOL_DEFS,
      handlers,
      maxTurns,
      node: 'coach',
      stopTool: 'save_plan',
      allow: COACH_TOOLS,
      purpose: 'coach',
      agent: 'coach',
      hint: () => ({ proposal: proposePlan(state, { goal }), weak: state.weak, scheduled, attempts }),
    })
  } catch (e) {
    loop.trace.push(T.error('coach', 'LLM unavailable: using the deterministic plan', e.message))
  }
  const trace = loop.trace
  let source = 'agent'
  if (!saved) {
    source = 'rules'
    saved = { items: proposePlan(state, { goal }), goal: goal || null }
    const e = T.decision('coach', 'Using the rule-based plan', attempts ? 'The agent’s plan did not pass the verifier.' : 'The agent did not save a plan.')
    emitTrace(e)
    trace.push(e)
  }
  const plan = { ...saved, createdAt: new Date(now()).toISOString(), revision: (previous?.revision || 0) + 1, basedOn: { studied: state.studied.length, quizAnswers: Object.values(state.history.perAlgorithm).reduce((a, v) => a + v.total, 0), weak: state.weak } }
  const before = new Set((previous?.items || []).map((x) => x.algorithmId))
  const after = new Set(plan.items.map((x) => x.algorithmId))
  const changes = previous ? { added: [...after].filter((x) => !before.has(x)), removed: [...before].filter((x) => !after.has(x)) } : null
  if (persist) {
    store.update(studentId, (p) => {
      p.plan = plan
    })
    const e = T.memory('coach', `Saved plan revision ${plan.revision} to long-term memory`, changes || 'first plan')
    emitTrace(e)
    trace.push(e)
  }
  return { status: 'plan', plan, changes, reviews: scheduled, source, learner: { weak: state.weak, strong: state.strong, due: state.due }, trace: [...trace, ...checks.filter((c) => !trace.includes(c))] }
}
