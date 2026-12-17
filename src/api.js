// Browser-side API helpers + a persistent anonymous student id (long-term memory key).

function safeGet(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function safeSet(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage unavailable: keep working without it */
  }
}

const TEST_ID = 'algometis.testStudentId'
function testId() {
  try { return sessionStorage.getItem(TEST_ID) } catch { return null }
}

export function switchTestProfile(enabled) {
  try {
    if (enabled) sessionStorage.setItem(TEST_ID, `s_${crypto.randomUUID()}`)
    else sessionStorage.removeItem(TEST_ID)
    window.location.reload()
  } catch {
    window.alert('Allow session storage to switch profiles in this tab.')
  }
}

export const testingProfile = () => !!testId()

function studentError(status, message) {
  if (status === 403 && message === 'invalid student id signature') {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('algometis:invalid-student'))
    return 'This server cannot verify your saved student ID. Your original profile has been kept.'
  }
  return message
}

export function getStudentId() {
  const temporary = testId()
  if (temporary) return temporary
  let id = safeGet('algometis.studentId')
  if (!id) {
    id = `s_${Math.random().toString(36).slice(2, 10)}`
    safeSet('algometis.studentId', id)
  }
  return id
}
/** v11: the student's own calendar day (local time), sent with calendar requests. */
export function localToday(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** v11: the code language the student prefers (set from their Coach profile); the visualizer starts with it. */
const LANG_KEY = 'algometis.codeLang'
export function preferredCodeLang() {
  try {
    return localStorage.getItem(LANG_KEY) === 'python' ? 'python' : 'javascript'
  } catch {
    return 'javascript'
  }
}
export function setPreferredCodeLang(language) {
  try {
    if (language === 'python') localStorage.setItem(LANG_KEY, 'python')
    else localStorage.removeItem(LANG_KEY)
  } catch {
    /* storage unavailable */
  }
}

// Where the API lives. Empty when the server also serves this page; set at build time (API_URL)
// when the frontend is hosted separately, e.g. on Vercel with the API on Render.
/* global __API_BASE__ */
export const API_BASE = typeof __API_BASE__ === 'string' ? __API_BASE__ : ''

let memId = null
export const studentId = () => (memId ||= getStudentId())

function keepSignedId(res) {
  // v10: the server upgrades an unsigned student id to a signed one (X-Student-Id); keep it from now on
  const signed = res.headers.get('x-student-id')
  if (signed && /^[A-Za-z0-9_-]{1,64}$/.test(signed) && signed !== memId) {
    memId = signed
    if (testingProfile()) {
      try { sessionStorage.setItem(TEST_ID, signed) } catch { /* use the in-memory ID */ }
    } else safeSet('algometis.studentId', signed)
  }
}

async function request(method, url, body, extraHeaders) {
  const headers = { ...(body ? { 'content-type': 'application/json' } : {}), ...(extraHeaders || {}) }
  const res = await fetch(API_BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined })
  keepSignedId(res)
  let json
  try {
    json = await res.json()
  } catch {
    json = { error: `HTTP ${res.status}` }
  }
  if (!res.ok) {
    const err = new Error(studentError(res.status, json.error || `HTTP ${res.status}`))
    err.status = res.status
    throw err
  }
  return json
}

/**
 * v10: POST /api/agent/stream (Server-Sent Events over fetch, since EventSource cannot POST).
 * Calls onEvent for every event and resolves with the final response of the `done` event.
 */
export async function streamAgent(body, onEvent, { signal } = {}) {
  const res = await fetch(`${API_BASE}/api/agent/stream`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body), signal })
  keepSignedId(res)
  if (!res.ok || !res.body || !/event-stream/.test(res.headers.get('content-type') || '')) {
    let msg = `HTTP ${res.status}`
    try {
      msg = (await res.json()).error || msg
    } catch {
      /* not JSON */
    }
    const err = new Error(studentError(res.status, msg))
    err.status = res.status
    throw err
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let done = null
  let failure = null
  const handle = (block) => {
    let type = 'message'
    const data = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) type = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (!data.length) return // comment / keep-alive
    let ev
    try {
      ev = JSON.parse(data.join('\n'))
    } catch {
      return
    }
    ev.type ||= type
    if (ev.type === 'done') done = ev.response
    if (ev.type === 'error') failure = ev.error
    onEvent?.(ev)
  }
  for (;;) {
    const { value, done: end } = await reader.read()
    if (end) break
    buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      handle(buf.slice(0, i))
      buf = buf.slice(i + 2)
    }
  }
  if (buf.trim()) handle(buf)
  if (failure && !done) throw new Error(failure)
  if (!done) throw new Error('The live stream ended before the agent finished.')
  return done
}

export const api = {
  health: () => request('GET', '/api/health'),
  catalog: () => request('GET', '/api/catalog'),
  solve: (threadId, message) => request('POST', '/api/agent/solve', { threadId, message, studentId: studentId() }),
  analyzeCode: (question, code, language) => request('POST', '/api/agent/analyze-code', { question, code, studentId: studentId(), ...(language ? { language } : {}) }),
  rescore: (body) => request('POST', '/api/rescore', body),
  tutor: (body) => request('POST', '/api/agent/tutor', { ...body, studentId: studentId() }),
  profile: () => request('GET', `/api/profile/${studentId()}?today=${localToday()}`),
  studied: (algoId) => request('POST', `/api/profile/${studentId()}/studied`, { algoId }).catch(() => null),
  // v10 agents
  stream: (threadId, message, onEvent, opts) => streamAgent({ threadId: threadId || undefined, message, studentId: studentId() }, onEvent, opts),
  agents: () => request('GET', '/api/agents'),
  coach: (goal) => request('POST', '/api/agent/coach', { goal: goal || undefined, studentId: studentId(), today: localToday() }),
  // v11: the student's own calendar, profile preferences and "Ask your Coach"
  calendar: (month) => request('GET', `/api/coach/calendar/${studentId()}?today=${localToday()}${month ? `&month=${month}` : ''}`),
  savePrefs: (prefs) => request('POST', `/api/profile/${studentId()}/prefs`, { ...prefs, today: localToday() }),
  saveEvent: (event, eventId) => request('POST', `/api/coach/events/${studentId()}`, { action: eventId ? 'update' : 'add', event, eventId, today: localToday() }),
  removeEvent: (eventId) => request('POST', `/api/coach/events/${studentId()}`, { action: 'remove', eventId, today: localToday() }),
  reviewAction: (algorithmId, action) => request('POST', `/api/coach/reviews/${studentId()}`, { algorithmId, action, today: localToday() }),
  sessionDone: (sessionId, done) => request('POST', `/api/coach/sessions/${studentId()}`, { sessionId, done, today: localToday() }),
  icsUrl: () => `${API_BASE}/api/coach/ics/${studentId()}?today=${localToday()}`,
  askCoach: (message, threadId) => request('POST', '/api/agent/supervisor', { message, threadId: threadId || undefined, studentId: studentId(), today: localToday(), context: { page: 'coach' } }),
  coachPlan: () => request('GET', `/api/coach/plan/${studentId()}`),
  quiz: (algorithmId, count) => request('POST', '/api/agent/quiz', { algorithmId: algorithmId || undefined, count, studentId: studentId() }),
  // v13: the Algorithm Builder and the generated catalog
  buildAlgorithm: (text, name) => request('POST', '/api/agent/build-algorithm', { request: text, name: name || undefined, studentId: studentId() }),
  generatedList: () => request('GET', `/api/algorithms?studentId=${encodeURIComponent(studentId())}`),
  generatedOne: (id) => request('GET', `/api/algorithms/${encodeURIComponent(id)}?studentId=${encodeURIComponent(studentId())}`),
  generatedRun: (id, input) => request('POST', `/api/algorithms/${encodeURIComponent(id)}/run`, { input, studentId: studentId() }),
  adminGenerated: (token) => request('GET', '/api/admin/generated', null, token ? { authorization: `Bearer ${token}` } : undefined),
  adminReview: (token, id, action, note) => request('POST', `/api/admin/generated/${encodeURIComponent(id)}/${action}`, { note: note || '' }, token ? { authorization: `Bearer ${token}` } : undefined),
  quizAnswer: (quizId, questionId, choice) => request('POST', '/api/quiz/answer', { quizId, questionId, choice, studentId: studentId() }),
}

// Hand-off between pages (e.g. Solve → Visualize with the student's data). In-memory only.
const handoff = new Map()
export const setHandoff = (key, value) => handoff.set(key, value)
export const takeHandoff = (key) => handoff.get(key)
