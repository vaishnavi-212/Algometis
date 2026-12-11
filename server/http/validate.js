// Request validation per endpoint. Each validator takes the parsed JSON body and returns a clean
// object, or throws HttpError(400). One error format everywhere: { error, requestId }.

import { badRequest } from './errors.js'
import { FAMILIES } from '../../shared/scoring.js'
import { isValidId } from '../memory/store.js'
import { isDay, utcToday, addDays, EVENT_TYPES, LEVELS, LANGUAGES, isTopic } from '../../shared/calendar.js'
import { CATEGORIES } from '../../shared/registry.js'

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

export function requireObject(body) {
  if (!isObj(body)) throw badRequest('JSON body must be an object')
  return body
}

/** Optional string: undefined/null → def; non-string → 400; longer than max → truncated. */
function optString(body, key, max, def = '') {
  const v = body[key]
  if (v === undefined || v === null) return def
  if (typeof v !== 'string') throw badRequest(`${key} must be a string`)
  return v.slice(0, max)
}

export function studentIdOf(body) {
  const v = body.studentId
  if (v === undefined || v === null || v === '') return 'anonymous'
  if (typeof v !== 'string' || !isValidId(v)) throw badRequest('studentId must match [A-Za-z0-9_-]{1,64}')
  return v
}

export const THREAD_RE = /^[A-Za-z0-9_.:-]{1,80}$/

export function validateSolve(body) {
  requireObject(body)
  const message = optString(body, 'message', 2000).trim()
  if (!message) throw badRequest('message is required')
  let threadId = null
  if (body.threadId !== undefined && body.threadId !== null && body.threadId !== '') {
    if (typeof body.threadId !== 'string' || !THREAD_RE.test(body.threadId)) throw badRequest('threadId must match [A-Za-z0-9_.:-]{1,80}')
    threadId = body.threadId
  }
  return { message, threadId, studentId: studentIdOf(body) }
}

/** Keep only the family's known constraint keys, with the right types. */
export function filterConstraints(family, constraints) {
  if (constraints === undefined || constraints === null) return {}
  if (!isObj(constraints)) throw badRequest('constraints must be an object')
  const out = {}
  for (const f of FAMILIES[family].fields) {
    const v = constraints[f.key]
    if (v === undefined || v === null) continue
    if (f.type === 'bool') {
      if (typeof v !== 'boolean') throw badRequest(`constraints.${f.key} must be a boolean`)
      out[f.key] = v
    } else {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw badRequest(`constraints.${f.key} must be a finite number`)
      out[f.key] = v
    }
  }
  return out
}

export function validateRescore(body) {
  requireObject(body)
  const family = typeof body.problemType === 'string' ? body.problemType.slice(0, 40) : ''
  if (!Object.hasOwn(FAMILIES, family)) throw badRequest('unknown problemType')
  if (body.input !== undefined && body.input !== null && !isObj(body.input)) throw badRequest('input must be an object')
  return { problemType: family, constraints: filterConstraints(family, body.constraints), input: body.input ?? null, whatIf: !!body.whatIf }
}

// Limits are the same as v8: question ≤ 12,000 characters and code ≤ 50,000, truncated rather than refused.
export function validateAnalyzeCode(body) {
  requireObject(body)
  const question = optString(body, 'question', 12000).trim()
  const code = optString(body, 'code', 50000).trim()
  if (!question || !code) throw badRequest('Both assignment question and C code are required.')
  // v13: optional language ("auto" or a language name/alias); absent means the v8 behaviour (C unless
  // the code is confidently another language)
  let language
  if (body.language !== undefined && body.language !== null) {
    if (typeof body.language !== 'string' || body.language.length > 40) throw badRequest('language must be a short string')
    language = body.language.trim().toLowerCase() || 'auto'
  }
  return { question, code, studentId: studentIdOf(body), ...(language !== undefined ? { language } : {}) }
}

export function validateTutor(body) {
  requireObject(body)
  const algoId = optString(body, 'algoId', 40)
  if (body.input !== undefined && body.input !== null && !isObj(body.input)) throw badRequest('input must be an object')
  let stepIndex = 0
  if (body.stepIndex !== undefined && body.stepIndex !== null) {
    if (typeof body.stepIndex !== 'number' || !Number.isFinite(body.stepIndex)) throw badRequest('stepIndex must be a number')
    stepIndex = Math.floor(body.stepIndex)
  }
  let history = []
  if (body.history !== undefined && body.history !== null) {
    if (!Array.isArray(body.history)) throw badRequest('history must be an array')
    if (body.history.length > 50) throw badRequest('history may have at most 50 items')
    history = body.history.map((h, i) => {
      if (!isObj(h)) throw badRequest(`history[${i}] must be an object with role and text`)
      if (typeof h.role !== 'string' || typeof h.text !== 'string') throw badRequest(`history[${i}].role and .text must be strings`)
      return { role: h.role.slice(0, 20), text: h.text.slice(0, 2000) }
    })
  }
  return { algoId, input: body.input, stepIndex, question: optString(body, 'question', 1000), history, studentId: studentIdOf(body) }
}

export function validateProfileId(id) {
  if (!isValidId(id)) throw badRequest('invalid student id')
  return id
}

export function validateStudied(body) {
  requireObject(body)
  if (typeof body.algoId !== 'string') throw badRequest('unknown algoId')
  return { algoId: body.algoId.slice(0, 40) }
}

export function validateName(body) {
  requireObject(body)
  const v = body.name
  if (v !== undefined && v !== null && typeof v !== 'string') throw badRequest('name must be a string')
  return { name: typeof v === 'string' ? v : null }
}

/**
 * v10 Supervisor / stream: { message, studentId?, threadId?, code?, question?, context?: { algoId, input, stepIndex } }.
 * The message may be up to 50,000 characters when it carries C code (same limit as Code Review).
 */
export function validateSupervisor(body) {
  requireObject(body)
  const code = optString(body, 'code', 50000).trim()
  const message = optString(body, 'message', code ? 12000 : 52000).trim()
  if (!message && !code) throw badRequest('message is required')
  let threadId = null
  if (body.threadId !== undefined && body.threadId !== null && body.threadId !== '') {
    if (typeof body.threadId !== 'string' || !THREAD_RE.test(body.threadId)) throw badRequest('threadId must match [A-Za-z0-9_.:-]{1,80}')
    threadId = body.threadId
  }
  const attachments = {}
  if (code) Object.assign(attachments, { code, question: optString(body, 'question', 12000).trim() || message })
  if (body.context !== undefined && body.context !== null) {
    if (!isObj(body.context)) throw badRequest('context must be an object')
    const c = body.context
    if (c.algoId !== undefined && typeof c.algoId !== 'string') throw badRequest('context.algoId must be a string')
    if (c.input !== undefined && c.input !== null && !isObj(c.input)) throw badRequest('context.input must be an object')
    if (c.stepIndex !== undefined && (typeof c.stepIndex !== 'number' || !Number.isFinite(c.stepIndex))) throw badRequest('context.stepIndex must be a number')
    if (c.algoId) Object.assign(attachments, { algoId: c.algoId.slice(0, 40), input: c.input ?? null, stepIndex: Math.max(0, Math.floor(c.stepIndex || 0)) })
  }
  // v11: which page the student is on (the Coach page sends "coach"), and their own calendar day
  if (isObj(body.context) && typeof body.context.page === 'string' && /^[a-z-]{1,20}$/.test(body.context.page)) attachments.page = body.context.page
  return { message: message || 'Review this C program.', threadId, attachments, studentId: studentIdOf(body), today: todayOf(body.today) }
}

// ---------- v10 branch 4: Coach and Quiz ----------
const ALGO_RE = /^[a-z0-9_]{1,40}$/

export function validateCoach(body) {
  requireObject(body)
  // v11: a question switches the Coach to ask mode (calendar, reviews, dates, progress)
  return { goal: optString(body, 'goal', 500).trim() || null, question: optString(body, 'question', 2000).trim() || null, studentId: studentIdOf(body), today: todayOf(body.today) }
}

export function validateQuiz(body) {
  requireObject(body)
  const algorithmId = optString(body, 'algorithmId', 40).trim() || null
  if (algorithmId && !ALGO_RE.test(algorithmId)) throw badRequest('algorithmId must be a catalog id')
  let count = 3
  if (body.count !== undefined && body.count !== null) {
    if (typeof body.count !== 'number' || !Number.isInteger(body.count) || body.count < 1 || body.count > 5) throw badRequest('count must be an integer from 1 to 5')
    count = body.count
  }
  return { algorithmId, count, studentId: studentIdOf(body) }
}

export function validateQuizAnswer(body) {
  requireObject(body)
  const quizId = optString(body, 'quizId', 80)
  const questionId = optString(body, 'questionId', 40)
  if (!/^[A-Za-z0-9-]{8,80}$/.test(quizId)) throw badRequest('quizId is required')
  if (!/^[A-Za-z0-9-]{1,40}$/.test(questionId)) throw badRequest('questionId is required')
  if (typeof body.choice !== 'number' || !Number.isInteger(body.choice) || body.choice < 0 || body.choice > 9) throw badRequest('choice must be the index of an option')
  return { quizId, questionId, choice: body.choice, studentId: studentIdOf(body) }
}

// ---------- v11: the student's profile, calendar and Coach ----------

/** The student's own calendar day (sent by the browser). Must be within ±2 days of the server's UTC day. */
export function todayOf(v, now = Date.now()) {
  const server = utcToday(now)
  if (v === undefined || v === null || v === '') return server
  if (!isDay(v)) throw badRequest('today must be a date written YYYY-MM-DD')
  if (v < addDays(server, -2) || v > addDays(server, 2)) throw badRequest('today is too far from the current date')
  return v
}

export function validateMonth(v) {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || !/^\d{4}-\d{2}$/.test(v) || !isDay(`${v}-01`)) throw badRequest('month must be written YYYY-MM')
  return v
}

const CATEGORY_IDS = CATEGORIES.map((c) => c.id)
/** Profile preferences: every field optional; only the fields sent are changed. */
export function validatePrefs(body) {
  requireObject(body)
  const out = {}
  if (body.name !== undefined) out.name = optString(body, 'name', 40).trim()
  if (body.goal !== undefined) out.goal = optString(body, 'goal', 200).trim()
  if (body.level !== undefined) {
    if (!LEVELS.includes(body.level)) throw badRequest(`level must be one of ${LEVELS.join(', ')}`)
    out.level = body.level
  }
  if (body.language !== undefined) {
    if (!LANGUAGES.includes(body.language)) throw badRequest(`language must be one of ${LANGUAGES.join(', ')}`)
    out.language = body.language
  }
  if (body.weeklyHours !== undefined) {
    if (typeof body.weeklyHours !== 'number' || !Number.isFinite(body.weeklyHours) || body.weeklyHours < 1 || body.weeklyHours > 40) throw badRequest('weeklyHours must be a number from 1 to 40')
    out.weeklyHours = Math.round(body.weeklyHours)
  }
  if (body.sessionMinutes !== undefined) {
    if (![25, 30, 45, 60, 90].includes(body.sessionMinutes)) throw badRequest('sessionMinutes must be 25, 30, 45, 60 or 90')
    out.sessionMinutes = body.sessionMinutes
  }
  if (body.studyDays !== undefined) {
    if (!Array.isArray(body.studyDays) || !body.studyDays.length || body.studyDays.length > 7 || body.studyDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw badRequest('studyDays must be 1-7 weekday numbers (0 = Sunday … 6 = Saturday)')
    out.studyDays = [...new Set(body.studyDays)].sort()
  }
  if (body.focus !== undefined) {
    if (!Array.isArray(body.focus) || body.focus.some((c) => !CATEGORY_IDS.includes(c))) throw badRequest(`focus must list categories: ${CATEGORY_IDS.join(', ')}`)
    out.focus = [...new Set(body.focus)]
  }
  return { prefs: out, today: todayOf(body.today) }
}

/** { action: 'add' | 'update' | 'remove', event?, eventId?, today? } */
export function validateEventAction(body) {
  requireObject(body)
  const action = body.action ?? 'add'
  if (!['add', 'update', 'remove'].includes(action)) throw badRequest('action must be add, update or remove')
  const today = todayOf(body.today)
  if (action === 'remove') {
    if (typeof body.eventId !== 'string' || !/^[A-Za-z0-9_-]{4,40}$/.test(body.eventId)) throw badRequest('eventId is required')
    return { action, eventId: body.eventId, today }
  }
  const e = body.event
  if (!isObj(e)) throw badRequest('event must be an object')
  if (typeof e.title !== 'string' || !e.title.trim()) throw badRequest('event.title is required')
  if (!isDay(e.date)) throw badRequest('event.date must be a date written YYYY-MM-DD')
  if (e.type !== undefined && !EVENT_TYPES.includes(e.type)) throw badRequest(`event.type must be one of ${EVENT_TYPES.join(', ')}`)
  if (e.topics !== undefined && (!Array.isArray(e.topics) || e.topics.length > 8 || e.topics.some((t) => !isTopic(t)))) throw badRequest('event.topics must list up to 8 algorithm or category ids')
  if (e.note !== undefined && typeof e.note !== 'string') throw badRequest('event.note must be a string')
  const event = { title: e.title.slice(0, 80), date: e.date, type: e.type || 'other', topics: e.topics || [], note: (e.note || '').slice(0, 300) }
  if (action === 'update') {
    if (typeof body.eventId !== 'string' || !/^[A-Za-z0-9_-]{4,40}$/.test(body.eventId)) throw badRequest('eventId is required')
    return { action, eventId: body.eventId, event, today }
  }
  return { action, event, today }
}

/** { algorithmId, action: 'done' | 'snooze', today? } */
export function validateReviewAction(body) {
  requireObject(body)
  const algorithmId = optString(body, 'algorithmId', 40)
  if (!ALGO_RE.test(algorithmId)) throw badRequest('algorithmId is required')
  const action = body.action ?? 'done'
  if (!['done', 'snooze'].includes(action)) throw badRequest('action must be done or snooze')
  return { algorithmId, action, today: todayOf(body.today) }
}

/** { sessionId, done: boolean, today? } */
export function validateSessionDone(body) {
  requireObject(body)
  const sessionId = optString(body, 'sessionId', 80)
  if (!/^\d{4}-\d{2}-\d{2}:[a-z0-9_]{1,40}:(learn|practice|review|quiz|revise)$/.test(sessionId)) throw badRequest('sessionId is required')
  if (typeof body.done !== 'boolean') throw badRequest('done must be true or false')
  return { sessionId, done: body.done, today: todayOf(body.today) }
}

// ---------- v13: the Algorithm Builder and the generated catalog ----------
const GEN_ID_RE = /^[a-z][a-z0-9_]{1,47}$/
export function validateBuild(body) {
  requireObject(body)
  const request = optString(body, 'request', 2000).trim()
  const name = optString(body, 'name', 120).trim() || null
  if (!request && !name) throw badRequest('Describe the algorithm you need (request or name).')
  return { request: request || name, name, studentId: studentIdOf(body) }
}
export function validateAlgorithmId(id) {
  if (typeof id !== 'string' || !GEN_ID_RE.test(id)) throw badRequest('invalid algorithm id')
  return id
}
export function validateAlgorithmRun(body) {
  requireObject(body)
  if (!body.input || typeof body.input !== 'object' || Array.isArray(body.input)) throw badRequest('input must be an object')
  if (JSON.stringify(body.input).length > 20000) throw badRequest('input is too large')
  return { input: body.input, studentId: studentIdOf(body) }
}
export function validateReview(body) {
  if (body === undefined || body === null) return { note: '' }
  requireObject(body)
  return { note: optString(body, 'note', 500).trim() }
}
