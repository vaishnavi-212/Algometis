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

export function getStudentId() {
  let id = safeGet('algometis.studentId')
  if (!id) {
    id = `s_${Math.random().toString(36).slice(2, 10)}`
    safeSet('algometis.studentId', id)
  }
  return id
}
let memId = null
export const studentId = () => (memId ||= getStudentId())

// v10: the teacher/admin token lives only in this tab's sessionStorage (never localStorage, never in the bundle)
export function getAdminToken() {
  try {
    return sessionStorage.getItem('algometis.adminToken') || ''
  } catch {
    return ''
  }
}
export function setAdminToken(token) {
  try {
    if (token) sessionStorage.setItem('algometis.adminToken', token)
    else sessionStorage.removeItem('algometis.adminToken')
  } catch {
    /* storage unavailable */
  }
  window.dispatchEvent(new Event('algometis:admin'))
}

function keepSignedId(res) {
  // v10: the server upgrades an unsigned student id to a signed one (X-Student-Id); keep it from now on
  const signed = res.headers.get('x-student-id')
  if (signed && /^[A-Za-z0-9_-]{1,64}$/.test(signed) && signed !== memId) {
    memId = signed
    safeSet('algometis.studentId', signed)
  }
}

async function request(method, url, body, extraHeaders) {
  const headers = { ...(body ? { 'content-type': 'application/json' } : {}), ...(extraHeaders || {}) }
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined })
  keepSignedId(res)
  let json
  try {
    json = await res.json()
  } catch {
    json = { error: `HTTP ${res.status}` }
  }
  if (!res.ok) {
    const err = new Error(json.error || `HTTP ${res.status}`)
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
  const res = await fetch('/api/agent/stream', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body), signal })
  keepSignedId(res)
  if (!res.ok || !res.body || !/event-stream/.test(res.headers.get('content-type') || '')) {
    let msg = `HTTP ${res.status}`
    try {
      msg = (await res.json()).error || msg
    } catch {
      /* not JSON */
    }
    const err = new Error(msg)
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

const admin = () => {
  const t = getAdminToken()
  return t ? { authorization: `Bearer ${t}` } : {}
}

export const api = {
  health: () => request('GET', '/api/health'),
  catalog: () => request('GET', '/api/catalog'),
  solve: (threadId, message) => request('POST', '/api/agent/solve', { threadId, message, studentId: studentId() }),
  analyzeCode: (question, code) => request('POST', '/api/agent/analyze-code', { question, code, studentId: studentId() }),
  rescore: (body) => request('POST', '/api/rescore', body),
  tutor: (body) => request('POST', '/api/agent/tutor', { ...body, studentId: studentId() }),
  profile: () => request('GET', `/api/profile/${studentId()}`),
  studied: (algoId) => request('POST', `/api/profile/${studentId()}/studied`, { algoId }).catch(() => null),
  // v10 agents
  stream: (threadId, message, onEvent, opts) => streamAgent({ threadId: threadId || undefined, message, studentId: studentId() }, onEvent, opts),
  agents: () => request('GET', '/api/agents'),
  coach: (goal) => request('POST', '/api/agent/coach', { goal: goal || undefined, studentId: studentId() }),
  coachPlan: () => request('GET', `/api/coach/plan/${studentId()}`),
  quiz: (algorithmId, count) => request('POST', '/api/agent/quiz', { algorithmId: algorithmId || undefined, count, studentId: studentId() }),
  quizAnswer: (quizId, questionId, choice) => request('POST', '/api/quiz/answer', { quizId, questionId, choice, studentId: studentId() }),
  teacher: (question) => request('POST', '/api/agent/teacher', { question }, admin()),
  teacherOverview: () => request('GET', '/api/teacher/overview', undefined, admin()),
}

// Hand-off between pages (e.g. Solve → Visualize with the student's data). In-memory only.
const handoff = new Map()
export const setHandoff = (key, value) => handoff.set(key, value)
export const takeHandoff = (key) => handoff.get(key)
