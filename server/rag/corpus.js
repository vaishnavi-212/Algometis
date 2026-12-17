// What the Mentor and the Coach may retrieve from (v13):
//   algorithm     the registry and its explanations (22 built-ins + approved generated algorithms)
//   profile       the student's name, goal, level, preferred code language, focus areas, exams
//   history       struggles, quiz results, recent code-review mistakes, recent runs (a compact log)
//   conversation  the rolling summary and the last turns of this conversation
// Every document records where it came from, so an answer can cite the items it used. Documents
// that hold the student's own words are marked `studentText`: they are data, never instructions.

import { ALGORITHMS, CATEGORIES } from '../../shared/registry.js'
import { FAMILIES } from '../../shared/scoring.js'
import { LEARNING } from '../../shared/learning.js'
import { normalizePrefs, normalizeEvent, daysBetween, utcToday } from '../../shared/calendar.js'
import { algorithmIds, getAlgorithm, isBuiltin } from '../algorithms/catalog.js'

const CAT = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.label]))
const nameOf = (id) => getAlgorithm(id)?.name || id
const clip = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n)}…` : String(s ?? ''))

let builtinDocs = null
/** One document per algorithm (built-ins are cached; approved generated ones are added live). */
export function algorithmDocs() {
  builtinDocs ||= Object.entries(ALGORITHMS).map(([id, a]) => {
    const L = LEARNING[id] || {}
    return {
      id: `algo:${id}`,
      kind: 'algorithm',
      algorithmId: id,
      title: a.name,
      text: [`${a.name} (${CAT[a.category] || a.category}, ${L.difficulty || ''}).`, (a.families || []).length ? `Problem types: ${a.families.map((f) => FAMILIES[f]?.label || f).join('; ')}.` : '', `Time ${a.complexity.time}, space ${a.complexity.space}.`, L.complexity ? `Best ${L.complexity.best}, average ${L.complexity.average}, worst ${L.complexity.worst}.` : '', L.intuition || '', `When to use: ${a.whenToUse}`, `Pitfalls: ${a.pitfalls}`, L.keySteps ? `Key steps: ${L.keySteps.join('; ')}.` : '', L.realWorld ? `Real world: ${L.realWorld.join('; ')}.` : ''].filter(Boolean).join(' '),
    }
  })
  const generated = algorithmIds()
    .filter((id) => !isBuiltin(id))
    .map((id) => {
      const a = getAlgorithm(id)
      return { id: `algo:${id}`, kind: 'algorithm', algorithmId: id, title: a.name, text: `${a.name} (${a.generated.label}). Time ${a.complexity.time}, space ${a.complexity.space}. ${a.description} When to use: ${a.whenToUse} Pitfalls: ${a.pitfalls || ''}` }
    })
  return [...builtinDocs, ...generated]
}

/** The student, as the style guide and the offline templates see them. */
export function personaOf(profile) {
  const p = profile || {}
  const hasPrefs = !!(p.prefs && typeof p.prefs === 'object')
  const prefs = normalizePrefs(p.prefs)
  return {
    name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().split(/\s+/)[0].slice(0, 30) : null,
    level: hasPrefs ? prefs.level : null,
    language: hasPrefs ? prefs.language : null,
    goal: prefs.goal || null,
    focus: prefs.focus.map((c) => CAT[c] || c),
    struggles: (Array.isArray(p.struggles) ? p.struggles : []).filter((id) => getAlgorithm(id)).slice(0, 5),
  }
}

/** Documents about one student (profile and history). */
export function studentDocs(profile, { today = utcToday() } = {}) {
  const p = profile || {}
  const persona = personaOf(p)
  const docs = []
  const add = (id, kind, title, text, extra = {}) => text && docs.push({ id, kind, title, text, ...extra })
  add('profile:about', 'profile', 'About you', [persona.name ? `Name: ${persona.name}.` : '', persona.level ? `Level: ${persona.level}.` : '', persona.language ? `Preferred code language: ${persona.language}.` : '', persona.focus.length ? `Focus areas: ${persona.focus.join(', ')}.` : ''].filter(Boolean).join(' '), { studentText: true })
  if (persona.goal) add('profile:goal', 'profile', 'Your goal', `Goal: ${persona.goal}`, { studentText: true })
  for (const e of (p.events || []).map(normalizeEvent).filter(Boolean)) {
    const d = daysBetween(today, e.date)
    if (d < -7 || d > 120) continue
    add(`profile:event:${e.id || e.date}`, 'profile', e.title, `${e.type} "${e.title}" on ${e.date} (${d === 0 ? 'today' : d > 0 ? `in ${d} days` : `${-d} days ago`}). Topics: ${e.topics.map(nameOf).join(', ') || 'not set'}.`, { studentText: true, date: e.date })
  }
  if (persona.struggles.length) add('history:struggles', 'history', 'Topics you found tricky', `You asked the tutor many questions about: ${persona.struggles.map(nameOf).join(', ')}.`)
  const quiz = p.quiz && typeof p.quiz === 'object' ? Object.entries(p.quiz) : []
  if (quiz.length) add('history:quiz', 'history', 'Your quiz results', quiz.slice(0, 12).map(([id, v]) => `${nameOf(id)}: ${v.correct}/${v.total} correct (level ${v.level})`).join('; ') + '.')
  const reviews = Array.isArray(p.codeReviews) ? p.codeReviews.slice(0, 5) : []
  if (reviews.length) add('history:code', 'history', 'Your recent code reviews', reviews.map((r) => `${String(r.at || '').slice(0, 10)}: ${r.language || 'C'} code${r.detected ? ` (${nameOf(r.detected)})` : ''}; recurring issues: ${(r.issueKinds || []).join(', ') || 'none'}`).join('. ') + '.')
  const recent = Array.isArray(p.recommended) ? p.recommended.slice(0, 6) : []
  if (recent.length) add('history:solved', 'history', 'Problems you solved here', recent.map((r) => `${String(r.at || '').slice(0, 10)}: "${clip(r.problem, 120)}" → ${nameOf(r.algoId)}`).join('; ') + '.', { studentText: true })
  const log = Array.isArray(p.runLog) ? p.runLog.slice(0, 8) : []
  if (log.length) add('history:runs', 'history', 'Your recent sessions', log.map((r) => `${String(r.at || '').slice(0, 10)}: ${r.summary}`).join('; ') + '.', { studentText: true })
  if (p.chatSummary) add('conversation:summary', 'conversation', 'What we talked about before', clip(p.chatSummary, 1200), { studentText: true })
  return docs
}

/** The current conversation's recent turns as documents. */
export function conversationDocs(turns = []) {
  return turns.slice(-6).map((t, i) => ({ id: `conversation:turn:${i}`, kind: 'conversation', title: t.role === 'student' ? 'You said' : 'I said', text: clip(t.text, 600), studentText: true }))
}
