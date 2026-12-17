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
//
// v11: the plan is personal. The Coach reads the student's preferences (goal, level, focus areas,
// study days and hours) and their important dates; topics of an exam in the next 21 days come
// first, and the plan is spread over their study days as dated sessions (shared/calendar.js).
// A second mode answers the student's own questions ("what should I do today?", "add my exam on
// 20 Dec", "which reviews are pending?") with calendar tools: see runCoachAsk below.

import { studyIntent } from './coachLanguage.js'
import { ALGORITHMS, CATEGORIES } from '../../shared/registry.js'
import { LEARNING } from '../../shared/learning.js'
// v13: the catalog interface (approved generated algorithms can be searched and planned like built-ins)
import { getAlgorithm, algorithmIds, hasAlgorithm, learningFor } from '../algorithms/catalog.js'
import { runToolLoop } from '../agent/toolLoop.js'
import { T } from '../agent/trace.js'
import { emitTrace } from '../agent/events.js'
import { COACH_TOOLS, COACH_ASK_TOOLS } from './allowlists.js'
import { DATA_RULE, delimit } from './safety.js'
import { quizHistory } from './quiz.js'
import { scheduleReview, scheduleAfterQuiz, dueReviews } from './spaced.js'
import { normalizePrefs, normalizeEvent, buildSchedule, calendarView, parseDay, guessEvent, formatDay, addDays, daysBetween, isDay, utcToday, progressSummary, eventAlgorithms, WEEKDAYS, EVENT_TYPES, MAX_EVENTS } from '../../shared/calendar.js'

export const COACH_SYSTEM = `You are the Coach agent of AlgoMetis, an algorithms tutor. You plan what one student should do next.

1. Call get_profile and get_quiz_history to see what they studied, where they struggle and what is due for review. get_profile also has their preferences (goal, level, focus areas) and upcoming important dates.
2. Use search_catalog and get_prerequisites to choose new topics they are ready for, at their level and in their focus areas. If an exam or interview is coming up (get_calendar), its topics come first.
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
  { name: 'get_calendar', description: 'The student’s calendar from today: important dates (exams, deadlines), due and upcoming reviews, planned study sessions, and their study days.', parameters: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 60 } } } },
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

/**
 * v11: topics the student's level lets us assume. Advanced students are not sent back to beginner
 * topics; intermediate students skip a beginner topic once they know one topic of its category.
 */
export function levelAssumed(level, known) {
  const out = new Set()
  if (level !== 'advanced' && level !== 'intermediate') return out
  for (const id of ids) {
    if (known.has(id) || LEARNING[id].difficulty !== 'Beginner') continue
    if (level === 'advanced' || [...known].some((k) => ALGORITHMS[k]?.category === ALGORITHMS[id].category)) out.add(id)
  }
  return out
}

/** Everything the plan is based on, from long-term memory. */
export function learnerState(profile, now = Date.now()) {
  const history = quizHistory(profile)
  const studied = Object.keys(profile?.studied || {}).filter((k) => hasAlgorithm(k))
  const quizzed = Object.keys(history.perAlgorithm)
  const weak = Object.entries(history.perAlgorithm)
    .filter(([, v]) => v.total >= 1 && (v.accuracy ?? 1) < 0.6)
    .map(([k]) => k)
  const strong = Object.entries(history.perAlgorithm)
    .filter(([, v]) => v.total >= 2 && (v.accuracy ?? 0) >= 0.8)
    .map(([k]) => k)
  const recurringCode = [...new Set((profile?.codeReviews || []).flatMap((r) => r.issueKinds || []))]
  const prefs = normalizePrefs(profile?.prefs)
  const today = typeof now === 'string' ? now : utcToday(now)
  const exams = (profile?.events || [])
    .map(normalizeEvent)
    .filter((e) => e && ['exam', 'interview', 'contest'].includes(e.type) && e.date >= today && daysBetween(today, e.date) <= 21 && e.topics.length)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => ({ title: e.title, date: e.date, inDays: daysBetween(today, e.date), algorithms: eventAlgorithms(e), named: e.topics.filter((t) => Object.hasOwn(ALGORITHMS, t)) }))
  const assumed = [...levelAssumed(prefs.level, new Set([...studied, ...quizzed]))]
  return { assumed, studied, quizzed, weak, strong, struggles: profile?.struggles || [], due: dueReviews(profile, typeof now === 'string' ? Date.parse(`${now}T12:00:00Z`) : now).map((r) => r.algorithmId), recurringCode, history, prefs, exams }
}

/** Verifier for a proposed plan. */
export function verifyPlan(items, state) {
  const problems = []
  if (!Array.isArray(items) || !items.length) return { ok: false, problems: ['The plan is empty.'] }
  if (items.length > 6) problems.push('At most 6 items.')
  const seen = new Set()
  const known = new Set([...state.studied, ...state.quizzed, ...(state.assumed || [])])
  items.forEach((it, i) => {
    if (!hasAlgorithm(it.algorithmId)) return problems.push(`Item ${i + 1}: "${it.algorithmId}" is not in the catalog.`)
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
  const known0 = new Set([...state.studied, ...state.quizzed, ...(state.assumed || [])])
  // v11: topics of an exam in the next 21 days come next (named algorithms first). A topic the
  // student does not know yet brings its missing prerequisites in first (all of it as "learn").
  const inPlan = (id) => items.some((x) => x.algorithmId === id)
  const ok = (id) => known0.has(id) || inPlan(id)
  const learnChain = (id, ex, when) => {
    const missing = prereqs(id).filter((p) => !ok(p))
    for (const m of missing) if (prereqs(m).every(ok)) add(m, 'learn', `Needed before ${ALGORITHMS[id].name}, which is on your ${ex.title} (${when}).`)
    if (prereqs(id).every(ok)) add(id, 'learn', `On your ${ex.title}, ${when}.`)
  }
  for (const ex of state.exams || []) {
    const when = ex.inDays === 0 ? 'today' : ex.inDays === 1 ? 'tomorrow' : `in ${ex.inDays} days`
    const order = [...ex.named, ...ex.algorithms.filter((a) => !ex.named.includes(a) && known0.has(a))]
    if (!order.length) order.push(...ex.algorithms.slice(0, 1))
    const before = items.length
    for (const id of order) {
      if (items.length - before >= 3) break
      if (known0.has(id)) add(id, 'review', `${ex.title} is ${when}: revise it.`)
      else learnChain(id, ex, when)
    }
  }
  for (const id of state.weak) add(id, 'practice', `Quiz accuracy is ${Math.round((state.history.perAlgorithm[id]?.accuracy ?? 0) * 100)}%: practise it in the visualizer, then retake the quiz.`)
  for (const id of state.struggles) if (Object.hasOwn(ALGORITHMS, id)) add(id, 'review', 'You asked the tutor several questions about it.')
  const known = new Set([...state.studied, ...state.quizzed])
  const prefs = state.prefs || normalizePrefs()
  goal ||= prefs.goal || null
  const goalCat = (goal ? GOAL_CATEGORY.find(([re]) => re.test(goal))?.[1] : null) || prefs.focus[0] || null
  const order = { Beginner: 0, Intermediate: 1, Advanced: 2 }
  const assumedSet = new Set(state.assumed || [])
  const assumed = (id) => assumedSet.has(id)
  const ready = ids
    .filter((id) => !known.has(id) && !assumed(id) && prereqs(id).every((p) => known.has(p) || assumed(p) || items.some((x) => x.algorithmId === p)))
    .sort((a, b) => (goalCat ? (ALGORITHMS[b].category === goalCat) - (ALGORITHMS[a].category === goalCat) : 0) || order[LEARNING[a].difficulty] - order[LEARNING[b].difficulty] || ids.indexOf(a) - ids.indexOf(b))
  // follow-ups suggested by what the student studied most recently come first among equals
  const why = (id) => {
    const names = (ps) => ps.map((p) => ALGORITHMS[p]?.name || p).join(', ')
    const inPlanPre = prereqs(id).filter((p) => !known.has(p) && items.some((x) => x.algorithmId === p))
    if (inPlanPre.length) return `It builds on ${names(inPlanPre)}, earlier in this plan.`
    if (prereqs(id).length) return `You know ${names(prereqs(id))}, so you are ready for it.`
    return `A ${LEARNING[id].difficulty.toLowerCase()} topic${goalCat && ALGORITHMS[id].category === goalCat ? ' in your focus area' : ''}.`
  }
  for (const id of ready.slice(0, 2)) add(id, 'learn', why(id))
  const quizTarget = state.studied.find((id) => !state.quizzed.includes(id))
  if (quizTarget) add(quizTarget, 'quiz', 'You studied it but have not been quizzed on it yet.')
  if (!items.length) add('binary_search', 'learn', 'A good first topic.')
  return items
}

/** v11: the calendar as the agents see it: the next `days` days, compact. */
export function calendarForAgent(profile, today, days = 14) {
  const view = calendarView(profile, { today })
  const end = addDays(today, days)
  const nm = (id) => getAlgorithm(id)?.name || id
  return {
    today,
    weekday: WEEKDAYS[new Date(`${today}T00:00:00Z`).getUTCDay()],
    studyDays: view.prefs.studyDays.map((d) => WEEKDAYS[d]),
    importantDates: view.events.filter((e) => e.date >= addDays(today, -7) && e.date <= addDays(today, 365)).map((e) => ({ id: e.id, title: e.title, date: e.date, type: e.type, inDays: daysBetween(today, e.date), topics: e.topics.map(nm) })),
    reviewsDue: [...view.pending.overdue, ...view.pending.today].map((r) => ({ algorithmId: r.algorithmId, name: nm(r.algorithmId), due: r.day, overdueDays: daysBetween(r.day, today) })),
    upcomingReviews: view.reviews.filter((r) => r.day > today && r.day <= end).map((r) => ({ algorithmId: r.algorithmId, name: nm(r.algorithmId), due: r.day })),
    sessions: view.sessions.filter((x) => x.day <= end).map((x) => ({ id: x.id, day: x.day, action: x.action, algorithmId: x.algorithmId, name: nm(x.algorithmId), minutes: x.minutes, done: x.done, reason: x.reason })),
  }
}

/**
 * runCoach({ goal?, today? }, { llm, store, studentId })
 * @returns {{ status: 'plan', plan, changes, reviews, schedule, source, trace }}
 */
export async function runCoach({ goal, today: todayIn } = {}, { llm, store, studentId = 'anonymous', now = () => Date.now(), maxTurns = 12 } = {}) {
  const profile = store.getProfile(studentId)
  const today = isDay(todayIn) ? todayIn : utcToday(now())
  const state = learnerState(profile, now())
  // the student's own day decides which exams are "coming up"
  if (isDay(todayIn)) Object.assign(state, { exams: learnerState(profile, todayIn).exams })
  goal ||= state.prefs.goal || undefined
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
      name: profile.name || null,
      preferences: state.prefs,
      upcomingExams: state.exams.map((e) => ({ title: e.title, date: e.date, inDays: e.inDays, topics: e.algorithms.slice(0, 8) })),
    }),
    search_catalog: async ({ query, category, difficulty }) => {
      const q = String(query || '').toLowerCase()
      const hits = algorithmIds().filter((id) => {
        const A = getAlgorithm(id)
        return (!category || A.category === category) && (!difficulty || learningFor(id).difficulty === difficulty) && (!q || `${id} ${A.name} ${A.whenToUse}`.toLowerCase().includes(q))
      })
      return { results: hits.slice(0, 12).map((id) => ({ id, name: getAlgorithm(id).name, category: getAlgorithm(id).category, difficulty: learningFor(id).difficulty, studied: state.studied.includes(id), ...(getAlgorithm(id).generated ? { generated: getAlgorithm(id).generated.label } : {}) })) }
    },
    get_prerequisites: async ({ algorithmId }) => ({ algorithmId, prerequisites: prereqs(algorithmId), missing: prereqs(algorithmId).filter((p) => !state.studied.includes(p) && !state.quizzed.includes(p)) }),
    get_quiz_history: async () => state.history,
    get_calendar: async ({ days } = {}) => calendarForAgent(profile, today, days || 21),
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
      messages: [{ role: 'user', content: `Today is ${today}. ${goal ? `Plan my next steps. My goal:\n${delimit('student_goal', goal)}` : 'Plan my next steps.'}` }],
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
  const after2 = persist ? store.getProfile(studentId) : { ...profile, plan }
  const known = [...Object.keys(after2.studied || {}), ...Object.keys(after2.quiz || {})]
  const schedule = buildSchedule({ plan, prefs: state.prefs, events: (after2.events || []).map(normalizeEvent).filter(Boolean), today, known })
  return { status: 'plan', plan, changes, reviews: scheduled, schedule, source, learner: { weak: state.weak, strong: state.strong, due: state.due, exams: state.exams, level: state.prefs.level }, trace: [...trace, ...checks.filter((c) => !trace.includes(c))] }
}

// ====================================================================== v11: ask your Coach
//
// The student asks about their own study: today's sessions, pending reviews, upcoming exams and
// deadlines, progress; or asks the Coach to add or remove an important date, or to mark a review
// done. The agent answers with tools over their calendar and long-term memory:
//   get_profile · get_calendar · add_important_date · remove_important_date · mark_review_done ·
//   answer_student (finish)
// Verifier (code), on answer_student: every date the answer mentions must appear in a tool result
// (or be today/tomorrow), and the answer may only say something was added, removed or marked if a
// tool really did it. One more try, then an answer composed by code from the tool results.

/** Requests that ask for a learning plan (plan mode) rather than a question about the calendar. */
export const PLAN_REQUEST = /what (should|do|can) i (study|learn|revise) next|(make|build|create|give me|revise|update|redo) (me )?(a |my )?(study |learning )?plan|study plan|learning (path|plan)|what to (study|learn|revise) next|plan my (study|learning|week|next)/i

export const COACH_ASK_SYSTEM = `You are the Coach agent of AlgoMetis, an algorithms tutor. The student asks you about their own study: what to do today or this week, pending reviews, upcoming exams and deadlines, their progress. They may also ask you to add or remove an important date (exam, assignment, interview, contest) or to mark a review as done.

1. Call get_calendar (and get_profile when you need their progress or preferences).
2. Treat a clear announcement like "I have exams on 4th Jan" as a request to add an exam. Use the next occurrence if no year is given. For missing dates ask which day, and for multiple dates ask for one at a time. Questions, hypotheticals and negations must not change the calendar. For a direct topic reply use set_exam_topics. To add a date, call add_important_date with the date as YYYY-MM-DD (work it out from today's date, given in the message), a short title, the type, and the topics if they named any. To remove one, call remove_important_date with its id from get_calendar. To mark a review done, call mark_review_done.
3. Finish with answer_student: a short, friendly, specific answer based only on the tool results. Use their name if you know it. Write dates as they appear in the tool results.

If answer_student returns a verifier error, fix the answer and call it again. ${DATA_RULE}`

export const COACH_ASK_TOOL_DEFS = [
  COACH_TOOL_DEFS.find((t) => t.name === 'get_profile'),
  COACH_TOOL_DEFS.find((t) => t.name === 'get_calendar'),
  {
    name: 'add_important_date',
    description: 'Add an important date to the student’s calendar.',
    parameters: {
      type: 'object',
      required: ['title', 'date'],
      properties: {
        title: { type: 'string', description: 'Short title, e.g. "DSA mid-sem exam".' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        type: { type: 'string', enum: EVENT_TYPES },
        topics: { type: 'array', items: { type: 'string', enum: [...ids, ...CATEGORIES.map((c) => c.id)] }, maxItems: 8 },
        note: { type: 'string' },
      },
    },
  },
  { name: 'set_exam_topics', description: 'Use the topics in the student’s direct reply to the last exam question. The server selects the exam and validates the topics.', parameters: { type: 'object', properties: {} } },
  { name: 'remove_important_date', description: 'Remove an important date by its id (from get_calendar).', parameters: { type: 'object', required: ['eventId'], properties: { eventId: { type: 'string' } } } },
  { name: 'mark_review_done', description: 'Mark a due spaced-repetition review as done; the next review moves further out.', parameters: { type: 'object', required: ['algorithmId'], properties: { algorithmId: { type: 'string', enum: ids } } } },
  { name: 'answer_student', description: 'Finish: the answer shown to the student.', parameters: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } } },
]
export { COACH_ASK_TOOLS }

const nm = (id) => getAlgorithm(id)?.name || CATEGORIES.find((c) => c.id === id)?.label || id
const when = (today, day) => {
  const d = daysBetween(today, day)
  return d === 0 ? 'today' : d === 1 ? 'tomorrow' : d === -1 ? 'yesterday' : d < 0 ? `${-d} days ago` : `in ${d} days`
}

// Match topic lists, not unrelated commands that happen to contain an algorithm name.
function isTopicReply(text, topics) {
  let rest = text.replace(/^(?:it covers|the topics are|topics|my syllabus is|i need to revise)\b/, '')
  const names = topics.flatMap(id => [id.replace(/_/g, ' '), nm(id).toLowerCase().replace(/\s*\(.*\)$/, '')])
  for (const name of names.sort((a, b) => b.length - a.length)) rest = rest.replaceAll(name, ' ')
  return !rest.replace(/\b(and|plus|also|please|graph|sort|search)\b|[.,:&+\s]/g, '')
}

/** What the student wants, from their words (the offline path; also a hint for the LLM path). */
export function coachIntent(question, today, pending = null) {
  const q = String(question || '')
  const t = q.toLowerCase().trim().replace(/’/g, "'")
  const date = parseDay(q, today)
  const algorithmId = (() => {
    const names = Object.entries(ALGORITHMS).flatMap(([id, a]) => [[id, id.replace(/_/g, ' ')], [id, a.name.toLowerCase().replace(/\s*\(.*\)$/, '')]]).sort((a, b) => b[1].length - a[1].length)
    for (const [id, n] of names) if (n.length > 2 && t.includes(n)) return id
    if (/\bbfs\b/.test(t)) return 'bfs'
    if (/\bdfs\b/.test(t)) return 'dfs'
    return null
  })()
  const g = guessEvent(t)
  const event = ['exam', 'assignment', 'interview', 'contest'].includes(g.type)
  const command = /^(?:(?:can|could|would) you )?(?:please |pls |kindly )?(?:add|remind|put|note|save|mark|schedule)\b/.test(t)
  const negative = /\b(no|not|never|don'?t|won'?t|isn'?t|aren'?t|cancelled|canceled|if|suppose|maybe|might)\b/.test(t)
  const query = /^(?:when|what|how|which|where|is|are|do|does|did|will|should|have i|can i)\b/.test(t) || (t.includes('?') && !command)
  if (event && negative) return { intent: 'no_change' }
  if (/\b(test me|unit tests?|test cases?|test my code)\b/.test(t)) return { intent: 'clarify_study' }
  if (event && /\b(for example|hypothetically|might|possibly|tentative|postponed|rescheduled)\b/.test(t)) return { intent: 'no_change' }
  const semantic = studyIntent(t)
  if (!command && semantic?.intent === 'study_support' && !/\b(remove|delete|cancel|drop|mark|finished|reviewed)\b/.test(t)) {
    return { ...semantic, topic: algorithmId || g.topics[0] }
  }
  if (event && !date && !command && /\b(next|upcoming)\s+(?:exams?|tests?|interviews?|deadlines?)\b/.test(t)) return { intent: 'next_event', type: g.type }
  if (event && query) return { intent: date ? 'check_date' : 'next_event', date, type: g.type }
  if (/\b(remove|delete|cancel|drop)\b/.test(t) && event) return { intent: 'remove_event', date, words: t }
  if (/\b(reviewed|revised|done with|finished|completed|mark(ed)?)\b/.test(t) && /\breview|revis/.test(t) && algorithmId) return { intent: 'review_done', algorithmId }
  const multiple = (t.match(DATE_MENTION) || []).length > 1 ||
    (t.match(/\b(?:tomorrow|today|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\b/g) || []).length > 1 ||
    /\b\d{1,2}(?:st|nd|rd|th)?\s*(?:and|to|,|-)\s*\d{1,2}(?:st|nd|rd|th)?\s+[a-z]/.test(t) ||
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?\s*(?:and|to|,|-)\s*\d{1,2}\b/.test(t)
  if (multiple && (event || pending?.field === 'date')) return { intent: 'multiple_dates' }
  // Only a short, direct answer can fill the previous turn's missing field.
  if (pending && !negative && !query && !event && t.length <= 120) {
    if (pending.field === 'date' && date && /^(?:(?:it'?s|it is|on|the)\s+)*(?:\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|tomorrow|today|day after|in |next |this )/.test(t)) {
      return { ...pending.draft, intent: 'add_event', date }
    }
    if (pending.field === 'topics' && !date && g.topics.length && isTopicReply(t, g.topics)) {
      return { intent: 'exam_topics', eventId: pending.eventId, topics: g.topics }
    }
  }
  const announcement = /\b(i have|i'?ve got|i got|we have|my|our|there is|there are|due|starts?|scheduled)\b/.test(t)
  if (!negative && !query && ((event && (announcement || date || command)) || (command && date))) {
    const draft = { type: g.type, topics: g.topics, title: eventTitle(q, g.type) }
    if (!date) return { intent: 'need_date', draft }
    return { intent: 'add_event', date, ...draft }
  }
  if (/\b(progress|how am i doing|streak|stats|how far)\b/.test(t)) return { intent: 'progress' }
  if (/\b(pending|due|overdue)\b/.test(t) || /\breviews?\b/.test(t)) return { intent: 'reviews' }
  if (/\b(next|upcoming|when is|when's)\b/.test(t) && event) return { intent: 'next_event' }
  if (/\b(this week|next week|week|schedule|calendar|upcoming|plan for)\b/.test(t)) return { intent: 'week' }
  if (/\b(today|tonight|now|today's tasks)\b/.test(t)) return { intent: 'today' }
  if (semantic) return { ...semantic, topic: algorithmId || g.topics[0] }
  return { intent: 'clarify_study' }
}

/** A short title for an event, from the sentence ("my DSA mid-sem exam on 20 Dec" → "DSA mid-sem exam"). */
export function eventTitle(text, type) {
  let t = String(text || '')
    .replace(/\b(please|can you|could you|pls|kindly)\b/gi, ' ')
    .replace(/\b(add|remind me( of| about)?|put|note|save|mark)\b/gi, ' ')
    .replace(/\b(on|for|due|by|at)?\s*(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}(st|nd|rd|th)?(\s+of)?\s+[A-Za-z]{3,9}\.?(,?\s+\d{4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[A-Za-z]*\.?\s+\d{1,2}(st|nd|rd|th)?(,?\s+\d{4})?|tomorrow|today|day after tomorrow|in\s+\d+\s+(days?|weeks?)|(next|this|on|coming)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/gi, ' ')
    .replace(/\b(to|in|into|on)\s+(my\s+)?calendar\b/gi, ' ')
    .replace(/\b(my|our|an|a|the|i have|i['’]?ve got|i got|we have|there is|there are|is|are|starting|starts?|scheduled|from)\b/gi, ' ')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (t.length < 3) t = type === 'other' ? 'Important date' : `${type[0].toUpperCase()}${type.slice(1)}`
  return t[0].toUpperCase() + t.slice(1, 80)
}

const DATE_MENTION = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:\s+\d{4})?\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b/gi
/** Verifier for answer_student. */
export function verifyCoachAnswer(answer, { today, allowedDays, wrote }) {
  const problems = []
  const a = String(answer || '').trim()
  if (!a) problems.push('The answer is empty.')
  if (a.length > 2000) problems.push('Keep the answer under 2000 characters.')
  for (const m of a.match(DATE_MENTION) || []) {
    const d = parseDay(m, today)
    if (d && !allowedDays.has(d) && d !== today && d !== addDays(today, 1)) problems.push(`The date "${m}" does not appear in any tool result.`)
  }
  if (/\b(i('ve| have)?\s+)?(added|saved|scheduled|removed|deleted|marked)\b/i.test(a) && !wrote.length) problems.push('The answer says something was added, removed or marked, but no tool did that.')
  return { ok: problems.length === 0, problems }
}

/** The answer composed by code from the tool results (offline path and fallback). */
export function composeCoachAnswer(intent, results, { today, name }) {
  const hi = name ? `${name}, ` : ''
  const cal = results.get_calendar
  const lines = []
  const sessionLine = (x) => `${x.done ? '✓ ' : ''}${x.action[0].toUpperCase()}${x.action.slice(1)} ${x.name} (${x.minutes} min)`
  if (intent.intent === 'clarify_study') return 'I’m not sure what you need yet. Would you like to add a date, check your schedule, or work on an algorithm?'
  if (intent.intent === 'no_change') return 'I left your calendar unchanged.'
  if (intent.intent === 'multiple_dates') return 'I see more than one date. Please send one exam and date at a time so I can record each one correctly.'
  if (intent.intent === 'need_date') return 'What date should I put on your calendar for "' + intent.draft.title + '"? You can reply with a day and month.'
  if (intent.intent === 'check_date') {
    const matches = cal?.importantDates.filter(e => e.date === intent.date && e.type === intent.type) || []
    return matches.length ? 'On your calendar for ' + formatDay(intent.date) + ': ' + matches.map(e => e.title).join(', ') + '.' : 'I don’t see that on your calendar for ' + formatDay(intent.date) + '.'
  }
  if (intent.intent === 'exam_topics' || intent.intent === 'add_event') {
    const r = results.set_exam_topics || results.add_important_date
    if (r?.ok) {
      const date = formatDay(r.event.date)
      const title = r.event.title
      if (r.duplicate) lines.push('"' + title + '" is already on your calendar for ' + date + '.')
      else if (intent.intent === 'exam_topics') lines.push('Updated the topics for "' + title + '" on ' + date + '.')
      else if (/^exams?$/i.test(title)) lines.push('I’ve added your ' + title.toLowerCase() + ' to the calendar for ' + date + ' (' + when(today, r.event.date) + ').')
      else lines.push('Added "' + title + '" on ' + date + ' (' + when(today, r.event.date) + ') to your calendar.')
      if (r.event.topics.length) {
        lines.push('Topics: ' + r.event.topics.map(nm).join(', ') + '.')
        if (r.revision?.length) lines.push('Your first revision session is ' + nm(r.revision[0].algorithmId) + ' on ' + formatDay(r.revision[0].day) + '.')
      } else if (r.event.type === 'exam') lines.push('Which topics should we revise? You can say “graphs and DP” or name an algorithm.')
    } else lines.push(`I could not add that date: ${r?.error || 'I did not understand the date'}. Try "add my DSA exam on 20 Dec".`)
    return lines.join(' ')
  }
  if (intent.intent === 'remove_event') {
    const r = results.remove_important_date
    return r?.ok ? `Removed "${r.removed.title}" (${formatDay(r.removed.date)}) from your calendar.` : `I could not find that date in your calendar${cal?.importantDates?.length ? `. Your dates: ${cal.importantDates.map((e) => `${e.title} (${formatDay(e.date, { weekday: false })})`).join(', ')}` : ''}.`
  }
  if (intent.intent === 'review_done') {
    const r = results.mark_review_done
    return r?.ok ? `Nice work${name ? `, ${name}` : ''}! ${nm(r.algorithmId)} is marked as reviewed; the next review is on ${formatDay(r.next)} (${when(today, r.next)}).` : `${r?.error || 'I could not mark that review.'}`
  }
  if (intent.intent === 'progress') {
    const p = results.get_profile?.progress
    if (p) {
      if (intent.method === 'GloVe' && !p.quizAnswers) return 'I don’t have a quiz score for you yet. Try a short quiz on a topic you’ve studied, and we can use that as your starting point.'
      lines.push(`${hi}you have studied ${p.studied} of ${p.catalog} algorithms${p.quizAnswers ? ` and answered ${p.quizAnswers} quiz questions (${p.quizAccuracy}% correct)` : ''}.`)
      lines.push(p.streak ? `Your streak is ${p.streak} day${p.streak === 1 ? '' : 's'}: keep it going today.` : 'Study something today to start a streak.')
    }
    if (cal?.reviewsDue?.length) lines.push(`${cal.reviewsDue.length} review${cal.reviewsDue.length === 1 ? ' is' : 's are'} waiting: ${cal.reviewsDue.map((r) => r.name).join(', ')}.`)
    return lines.join(' ') || 'I could not read your progress.'
  }
  if (!cal) return 'I could not read your calendar.'
  const exams = cal.importantDates.filter((e) => e.date >= today)
  if (intent.intent === 'study_support' || intent.intent === 'revision_tip') {
    const next = cal.sessions.find(s => !s.done && s.day >= today)
    const id = intent.topic || cal.reviewsDue[0]?.algorithmId || next?.algorithmId
    const topic = id ? nm(id) : exams[0]?.topics[0]
    const start = intent.intent === 'study_support' ? 'Let’s make this manageable.' : 'Try one short practice round.'
    if (!topic) return start + ' Pick one topic and try a tiny example for five minutes. Which topic feels hardest right now?'
    const steps = LEARNING[id]?.keySteps
    if (steps?.length >= 2) return `${start} For ${topic}, try just these two steps.

1. ${steps[0]}
2. ${steps[1]}

What do you expect to happen next?`
    return start + ' Start with ' + topic + '. Predict the first two steps on a small example, then check them in the visualizer. Where does your prediction differ?'
  }
  if (intent.intent === 'next_event') {
    if (!exams.length) return `${hi}you have no upcoming important dates. Add one, for example "add my DSA exam on 20 Dec".`
    const e = exams[0]
    return `${hi}your next important date is ${e.title} on ${formatDay(e.date)} (${when(today, e.date)})${e.topics.length ? `, covering ${e.topics.join(', ')}` : ''}.${exams.length > 1 ? ` After that: ${exams.slice(1, 4).map((x) => `${x.title} (${formatDay(x.date, { weekday: false })})`).join(', ')}.` : ''}`
  }
  if (intent.intent === 'reviews') {
    if (!cal.reviewsDue.length) lines.push(`${hi}no reviews are pending right now.`)
    else lines.push(`${hi}${cal.reviewsDue.length} review${cal.reviewsDue.length === 1 ? ' is' : 's are'} pending: ${cal.reviewsDue.map((r) => `${r.name}${r.overdueDays > 0 ? ` (${r.overdueDays} day${r.overdueDays === 1 ? '' : 's'} overdue)` : ' (due today)'}`).join(', ')}.`)
    if (cal.upcomingReviews.length) lines.push(`Coming up: ${cal.upcomingReviews.slice(0, 4).map((r) => `${r.name} on ${formatDay(r.due, { weekday: false })}`).join(', ')}.`)
    return lines.join(' ')
  }
  if (intent.intent === 'week') {
    const end = addDays(today, 6)
    const ses = cal.sessions.filter((x) => x.day <= end)
    lines.push(ses.length ? `${hi}here is your week:` : `${hi}nothing is planned this week yet. Press "Build my plan" and I will fill your study days.`)
    const byDay = new Map()
    for (const x of ses) byDay.set(x.day, [...(byDay.get(x.day) || []), x])
    for (const [day, xs] of byDay) lines.push(`• ${formatDay(day)}: ${xs.map(sessionLine).join('; ')}`)
    const soon = exams.filter((e) => e.date <= addDays(today, 13))
    if (soon.length) lines.push(`Important: ${soon.map((e) => `${e.title} on ${formatDay(e.date)} (${when(today, e.date)})`).join('; ')}.`)
    if (cal.reviewsDue.length) lines.push(`Pending reviews: ${cal.reviewsDue.map((r) => r.name).join(', ')}.`)
    return lines.join('\n')
  }
  // today
  const ses = cal.sessions.filter((x) => x.day === today)
  const todo = [...cal.reviewsDue.map((r) => `Review ${r.name}${r.overdueDays > 0 ? ' (overdue)' : ''}`), ...ses.map(sessionLine)]
  if (todo.length) lines.push(`${hi}today (${formatDay(today)}): ${todo.join('; ')}.`)
  else {
    const nextS = cal.sessions.find((x) => x.day > today && !x.done)
    lines.push(`${hi}nothing is due today${cal.studyDays.includes(cal.weekday) ? '' : ` (${cal.weekday} is not one of your study days)`}.${nextS ? ` Your next session is ${sessionLine(nextS)} on ${formatDay(nextS.day)}.` : ' Press "Build my plan" to fill your calendar.'}`)
  }
  const soon = exams.find((e) => e.date <= addDays(today, 7))
  if (soon) lines.push(`Remember: ${soon.title} is ${when(today, soon.date)} (${formatDay(soon.date)}).`)
  return lines.join(' ')
}

/** Mark a review done: the next review moves to the next spaced-repetition interval. */
export function markReviewDone(profile, algorithmId, today, nowMs) {
  const r = profile?.reviews && Object.hasOwn(profile.reviews, algorithmId) ? profile.reviews[algorithmId] : null
  if (!r) return { error: `There is no review of ${nm(algorithmId)} in your calendar.` }
  const at = Date.parse(`${today}T12:00:00Z`) || nowMs
  const next = scheduleAfterQuiz(profile, algorithmId, true, at)
  profile.reviews[algorithmId].source = 'review'
  profile.activity = [...new Set([...(Array.isArray(profile.activity) ? profile.activity : []), today])].slice(-180)
  return { ok: true, algorithmId, next: next.due.slice(0, 10), interval: next.interval }
}

/** Add an important date (validated). */
export function addEvent(profile, raw, today, nowMs = Date.now()) {
  const ev = normalizeEvent({ ...raw, id: undefined })
  if (!ev) return { error: 'An important date needs a title and a real date (YYYY-MM-DD).' }
  if (ev.date < addDays(today, -1)) return { error: `${formatDay(ev.date)} is in the past.` }
  if (ev.date > addDays(today, 730)) return { error: 'That date is more than two years away.' }
  profile.events = Array.isArray(profile.events) ? profile.events : []
  if (profile.events.length >= MAX_EVENTS) return { error: `You can keep up to ${MAX_EVENTS} important dates.` }
  const dup = profile.events.find((e) => e.date === ev.date && e.title.toLowerCase() === ev.title.toLowerCase())
  if (dup) return { ok: true, event: normalizeEvent(dup), duplicate: true }
  ev.id = `ev_${nowMs.toString(36)}${Math.random().toString(36).slice(2, 6)}`
  ev.createdAt = new Date(nowMs).toISOString()
  profile.events.push(ev)
  return { ok: true, event: ev }
}

export function removeEvent(profile, eventId) {
  const list = Array.isArray(profile.events) ? profile.events : []
  const i = list.findIndex((e) => e.id === eventId)
  if (i < 0) return { error: 'No important date with that id.' }
  const [removed] = list.splice(i, 1)
  profile.events = list
  return { ok: true, removed: normalizeEvent(removed) || removed }
}

/**
 * runCoachAsk({ question, today? }, { llm, store, studentId })
 * @returns {{ status: 'answer', answer, intent, wrote, source, trace }}
 */
export async function runCoachAsk({ question, today: todayIn, pending } = {}, { llm, store, studentId = 'anonymous', now = () => Date.now(), maxTurns = 8 } = {}) {
  const today = isDay(todayIn) ? todayIn : utcToday(now())
  const persist = studentId !== 'anonymous' && !!store.update
  const intent = coachIntent(question, today, pending)
  const results = {}
  const wrote = []
  const allowedDays = new Set([today, addDays(today, 1)])
  if (intent.intent === 'check_date') allowedDays.add(intent.date)
  const collectDays = (v) => JSON.stringify(v).replace(/\d{4}-\d{2}-\d{2}/g, (d) => (allowedDays.add(d), d))
  const read = () => store.getProfile(studentId)
  const write = (fn) => (persist ? store.update(studentId, fn) : (fn(read()), read()))
  let answer = null
  let attempts = 0
  const checks = []
  if (intent.method === 'GloVe') {
    const decision = T.decision('coach', 'Matched study language with GloVe', { intent: intent.intent, similarity: intent.similarity })
    checks.push(decision)
    emitTrace(decision)
  }
  function recordEventResult(tool, r) {
    if (r.ok) {
      if (!r.duplicate) wrote.push(tool)
      r.revision = calendarView(read(), { today }).sessions.filter(s => s.forEvent === r.event.id)
      collectDays(r)
    }
    results[tool] = r
    return r
  }
  const handlers = {
    get_profile: async () => {
      const p = read()
      const r = { name: p.name || null, preferences: normalizePrefs(p.prefs), progress: progressSummary(p, today), studied: Object.keys(p.studied || {}).map(nm), struggles: (p.struggles || []).map(nm), plan: (p.plan?.items || []).map((i) => `${i.action} ${nm(i.algorithmId)}`) }
      collectDays(r)
      return (results.get_profile = r)
    },
    get_calendar: async ({ days } = {}) => {
      const r = calendarForAgent(read(), today, days || 14)
      collectDays(r)
      return (results.get_calendar = r)
    },
    add_important_date: async ({ date }) => {
      if (intent.intent !== 'add_event' || date !== intent.date) return { error: 'Ask for a clear event and date before adding it.' }
      if (results.add_important_date) return results.add_important_date
      if (!persist) return (results.add_important_date = { error: 'Your profile is anonymous here, so nothing can be saved.' })
      let r
      write(p => { r = addEvent(p, intent, today, now()) })
      return recordEventResult('add_important_date', r)
    },
    set_exam_topics: async () => {
      if (intent.intent !== 'exam_topics' || !persist) return { error: 'No exam is awaiting topics.' }
      if (results.set_exam_topics) return results.set_exam_topics
      let r = { error: 'That exam changed. Please check your calendar.' }
      write(p => {
        const event = p.events?.find(e => e.id === intent.eventId && e.type === 'exam' && !e.topics?.length)
        if (event) {
          event.topics = intent.topics
          r = { ok: true, event: normalizeEvent(event) }
        }
      })
      return recordEventResult('set_exam_topics', r)
    },
    remove_important_date: async ({ eventId }) => {
      if (intent.intent !== 'remove_event') return { error: 'No removal requested.' }
      if (!persist) return (results.remove_important_date = { error: 'Your profile is anonymous here, so nothing can be changed.' })
      let r
      write((p) => (r = removeEvent(p, eventId)))
      if (r.ok) {
        wrote.push('remove_important_date')
        collectDays(r)
      }
      return (results.remove_important_date = r)
    },
    mark_review_done: async ({ algorithmId }) => {
      if (intent.intent !== 'review_done' || algorithmId !== intent.algorithmId) return { error: 'No matching review requested.' }
      if (!persist) return (results.mark_review_done = { error: 'Your profile is anonymous here, so nothing can be changed.' })
      let r
      write((p) => (r = markReviewDone(p, algorithmId, today, now())))
      if (r.ok) {
        wrote.push('mark_review_done')
        collectDays(r)
      }
      return (results.mark_review_done = r)
    },
    answer_student: async ({ answer: a }) => {
      attempts++
      const v = verifyCoachAnswer(a, { today, allowedDays, wrote })
      if ((intent.intent === 'add_event' && !results.add_important_date) || (intent.intent === 'exam_topics' && !results.set_exam_topics)) {
        return { error: 'Use the matching calendar tool before answering.' }
      }
      const e = T.check('coach', v.ok ? 'Verifier: answer accepted' : 'Verifier: answer rejected', v.ok ? 'Every date comes from your calendar; nothing is claimed that a tool did not do.' : v.problems.join(' '), v.ok)
      emitTrace(e)
      checks.push(e)
      if (!v.ok) return { error: `Verifier: ${v.problems.join(' ')}` }
      answer = String(a).trim()
      return { ok: true }
    },
  }
  // the event to remove, for the offline path: the one whose title shares the most words with the question
  const removeTarget = () => {
    const cal = results.get_calendar
    if (!cal?.importantDates?.length) return null
    const words = new Set(String(question).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2))
    const scored = cal.importantDates.map((e) => ({ e, s: e.title.toLowerCase().split(/[^a-z0-9]+/).filter((w) => words.has(w)).length + (intent.date && e.date === intent.date ? 2 : 0) + (words.has(e.type) ? 1 : 0) })).sort((a, b) => b.s - a.s)
    return scored[0].s > 0 ? scored[0].e.id : null
  }
  let loop = { trace: [] }
  try {
    if (!llm) throw new Error('no LLM')
    loop = await runToolLoop({
      llm,
      system: COACH_ASK_SYSTEM + '\nFor study_support or revision_tip give one manageable practice step using the calendar or the topic mentioned. Never change dates for these intents.\nCalendar intent: ' + intent.intent + (intent.date ? ' (' + intent.date + ')' : ''),
      messages: [{ role: 'user', content: `Today is ${today} (${WEEKDAYS[new Date(`${today}T00:00:00Z`).getUTCDay()]}).\n${delimit('student_question', question)}` }],
      tools: COACH_ASK_TOOL_DEFS,
      handlers,
      maxTurns,
      node: 'coach',
      stopTool: 'answer_student',
      allow: COACH_ASK_TOOLS,
      purpose: 'coach',
      agent: 'coach',
      hint: () => ({ ask: true, intent, results: { ...results }, removeId: removeTarget(), composed: composeCoachAnswer(intent, results, { today, name: read().name }), attempts }),
    })
  } catch (e) {
    loop.trace.push(T.error('coach', 'LLM unavailable: answering from the calendar with rules', e.message))
  }
  const trace = loop.trace
  let source = 'agent'
  if (!answer) {
    if (intent.intent === 'progress' && !results.get_profile) await handlers.get_profile()
    source = 'rules'
    if (!results.get_calendar) await handlers.get_calendar({})
    const tool = intent.intent === 'add_event' ? 'add_important_date' : intent.intent === 'exam_topics' ? 'set_exam_topics' : null
    if (tool && !results[tool]) {
      const args = tool === 'add_important_date' ? { date: intent.date, title: intent.title, type: intent.type, topics: intent.topics } : {}
      trace.push(T.call('coach', tool, args))
      const result = await handlers[tool](args)
      trace.push(T.result('coach', tool, result, !!result.ok))
    }
    answer = composeCoachAnswer(intent, results, { today, name: read().name })
    const e = T.decision('coach', 'Answer composed from the calendar by code', attempts ? 'The agent’s answer did not pass the verifier.' : 'The agent did not answer.')
    emitTrace(e)
    trace.push(e)
  }
  if (wrote.length) {
    const e = T.memory('coach', `Saved to your calendar: ${wrote.join(', ')}`, wrote)
    emitTrace(e)
    trace.push(e)
  }
  const event = (results.set_exam_topics || results.add_important_date)?.event
  let followUp = null
  if (intent.intent === 'need_date') followUp = { field: 'date', draft: intent.draft }
  if (event?.type === 'exam' && !event.topics.length) followUp = { field: 'topics', eventId: event.id }
  return { status: 'answer', answer, followUp, eventDate: event?.date, intent: intent.intent, wrote, source, today, trace: [...trace, ...checks.filter((c) => !trace.includes(c))] }
}
