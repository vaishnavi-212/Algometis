// Conversation memory for the Mentor and the Coach (v13). Instead of keeping every message, each
// student has a rolling summary (profile.chatSummary, at most ~900 characters) and a short log of
// recent sessions (profile.runLog, at most 12 entries). Both are written by code, extractively:
// no LLM call is spent on memory, so it stays within the agents' budgets and works offline.

const MAX_SUMMARY = 900
const MAX_LOG = 12
const clip = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s ?? ''))

/** One line for this turn: what the student asked and what came out of it. */
export function turnLine({ message, handoffs = [], results = {} }) {
  const parts = []
  const solve = results.solve
  if (solve?.status === 'done' && solve.recommendation) parts.push(`solved with ${solve.recommendation.name}`)
  else if (solve?.status === 'needs_algorithm' && solve.buildSuggestion) parts.push(`needed ${solve.buildSuggestion.name}`)
  if (results.code_review && !results.code_review.error) parts.push(`code review (${results.code_review.agentReview?.language?.name || 'C'})`)
  if (results.quiz?.questions) parts.push(`took a ${results.quiz.questions.length}-question quiz`)
  if (results.coach?.plan) parts.push('updated the study plan')
  else if (results.coach?.answer) parts.push('asked the Coach')
  if (results.tutor?.answer) parts.push('step-by-step explanation')
  const agents = [...new Set(handoffs.map((h) => h.agent))]
  return `asked "${clip(String(message).replace(/\s+/g, ' ').trim(), 90)}"${parts.length ? ` → ${parts.join(', ')}` : agents.length ? ` → ${agents.join(', ')}` : ''}`
}

/** The new rolling summary: newest lines first, older ones dropped once it is full. */
export function rollSummary(previous, line, max = MAX_SUMMARY) {
  const lines = [line, ...String(previous || '').split('\n').filter(Boolean)]
  const out = []
  let len = 0
  for (const l of lines) {
    if (len + l.length + 1 > max) break
    out.push(l)
    len += l.length + 1
  }
  return out.join('\n')
}

/** Record a finished turn in long-term memory (best-effort: a full store never fails a reply). */
export function rememberTurn(store, studentId, turn, { now = Date.now() } = {}) {
  if (!store?.update || !studentId || studentId === 'anonymous') return
  const line = turnLine(turn)
  try {
    store.update(studentId, (p) => {
      p.chatSummary = rollSummary(p.chatSummary, `${new Date(now).toISOString().slice(0, 10)}: ${line}`)
      p.runLog = [{ at: new Date(now).toISOString(), summary: line }, ...(Array.isArray(p.runLog) ? p.runLog : [])].slice(0, MAX_LOG)
    })
  } catch {
    /* memory is best-effort (e.g. PROFILE_LIMIT reached) */
  }
}
